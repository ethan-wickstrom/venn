import * as Arr from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Function from 'effect/Function';
import * as Option from 'effect/Option';
import * as Str from 'effect/String';
import { expect, it } from '@effect/vitest';
import type { Command, ItemId } from '../contract.ts';
import type { Fact } from './facts.ts';
import { assembleSpace, buildSpace, membershipOf, planReads } from './space.ts';
import { Wikidata, type Gap, type WikidataReader } from './wikidata.ts';
import { TooSlow, Transport, type Reply } from './net.ts';
import type { selectResults, Row } from './responses.ts';
import { decide } from './decide.ts';
import { fold } from './fold.ts';
import { present } from './view.ts';
import { coverage } from '../words.ts';

/** `n` item IDs in a row, from `Q{first}`. */
const ids = (first: number, n: number): Array<ItemId> => Arr.makeBy(n, (at): ItemId => `Q${first + at}`);
const entity = (id: string): NonNullable<Row['x']> => ({ type: 'uri', value: `http://www.wikidata.org/entity/${id}` });
const THIRD = 'P31/P279*=Q10003';

/** Three synthetic classes that cost 1,500 or 1,501 slots. Q3 also comes from the first class; Q999 is only in the third. */
const classesOf = (named: ReadonlyArray<ItemId>, size: number) => {
	const third: Array<ItemId> = [...named, ...ids(3, 200), ...ids(501, 200), ...ids(999, size - 402)];
	const groups = new Map<ItemId, Array<ItemId>>([['Q10001', [...named, ...ids(3, 498)]], ['Q10002', [...named, ...ids(501, 498)]], ['Q10003', third]]);
	/** The members of a class fact's class. */
	const members = (fact: Readonly<Fact> | undefined): Array<ItemId> => {
		const group = fact?._tag === 'item' ? Arr.findFirst(groups, ([key]) => key === fact.v).pipe(Option.map(([, list]) => list), Option.getOrUndefined) : undefined;
		if (group === undefined) throw new Error('Expected one of the three classes');
		return group;
	};
	return { groups, third, members };
};

/** The reads the budget test answers itself: everything but which things are in which class. */
const classReads = (
	named: ReadonlyArray<ItemId>,
	members: (fact: Readonly<Fact> | undefined) => Array<ItemId>
): Pick<WikidataReader, 'looks' | 'ancestorsAll' | 'sharedCategories' | 'keptLists' | 'cappedCounts' | 'membersMany' | 'fameOf'> => ({
	looks: () => Effect.succeed({ got: new Map(Function.pipe(named, Arr.map((id) => [id, { title: id, label: id, named: true, description: '', fame: 500 }] as const))), gaps: [] }),
	ancestorsAll: () => Effect.succeed({ got: new Map(), gaps: [] }),
	sharedCategories: () => Effect.succeed({ got: [], gaps: [] }),
	keptLists: () => Effect.succeed({ got: [], gaps: [] }),
	cappedCounts: (facts) => Effect.succeed({ got: new Map(Function.pipe(facts, Arr.map((fact) => [fact, members(fact).length] as const))), gaps: [] }),
	membersMany: (sets) => Effect.succeed({ got: {
		members: Function.pipe(sets, Arr.map(([fact]) => members(fact))),
		fame: new Map([['Q3', 200], ['Q450', 501], ['Q950', 501]])
	}, gaps: [] }),
	fameOf: () => Effect.succeed({ got: new Map(), gaps: [] })
});

/** WDQS, answering which of the asked things are in which class, and keeping which things it was asked about how. */
const classAnswers = (groups: ReadonlyMap<string, ReadonlyArray<string>>) => {
	const checked = new Set<string>();
	const targeted: Array<string> = [];
	const reply: Reply = (_url, init) => Effect.sync(() => {
		const query = init.body instanceof URLSearchParams ? init.body.get('query') ?? '' : '';
		const items = Str.match(query, /VALUES \?x \{ ([^}]+) \}/u).pipe(
			Option.flatMap((found) => Arr.get(found, 1)),
			Option.flatMap((listed) => Str.match(listed, /Q\d+/gu)),
			Option.getOrElse(() => [])
		);
		const path = Str.includes(query, '?x wdt:P31/wdt:P279* ?a');
		const bindings = Function.pipe(items, Arr.flatMap((id): Array<Row> => {
			if (path) targeted.push(id);
			else if (Str.includes(query, 'VALUES ?p { wdt:P31 }')) checked.add(id);
			return Function.pipe(
				Arr.fromIterable(groups),
				Arr.filter(([, members]) => Arr.contains(members, id)),
				Arr.map(([v]) => (path
					? { x: entity(id), a: entity(v) }
					: { x: entity(id), p: { type: 'uri', value: 'http://www.wikidata.org/prop/direct/P31' }, v: entity(v) }))
			);
		}));
		return Response.json({ results: { bindings } } satisfies typeof selectResults.Encoded);
	});
	return { reply, checked, targeted };
};

it.effect.each([500, 501])('checks question membership across the enumeration budget (third class: %i)', (size) => {
	// Neither the decision nor the question's membership is stubbed.
	const commands: Array<Command> = [{ _tag: 'name', id: 'Q1' }, { _tag: 'name', id: 'Q2' }];
	let folded = fold(commands);
	const { groups, third, members } = classesOf(folded.named, size);
	const { reply, checked, targeted } = classAnswers(groups);
	const limited = size === 501;
	return Effect.gen(function*() {
		const reader = yield* Wikidata;
		const space = yield* buildSpace(Arr.copy(folded.named)).pipe(
			Effect.provideService(Wikidata, { ...reader, ...classReads(folded.named, members) })
		);
		expect(space.gaps).toEqual([]);
		expect(checked.has('Q3')).toBe(true);
		expect(checked.has('Q999')).toBe(!limited);
		expect(space.at.has('Q999')).toBe(!limited);
		const asked = new Set<string>();
		// Follow actual questions with “unsure” so question order can differ across the boundary.
		while (!asked.has('Q3') || !asked.has('Q950')) {
			const decision = decide(space, folded, new Map());
			const view = present.view(space, folded, decision, null, undefined,
				{ looks: new Map(), cells: new Map(), typed: new Map(), offered: new Map() }, { titleOf: null, theData: null }, '');
			expect(view.guess).toBe(THIRD);
			expect(view.status.partial).toBeUndefined();
			expect(coverage(view.status)).toBe(limited ? 'I could check only 402 of 501 matches.' : '');
			const q = yield* (view.question?._tag === 'thing' ? Effect.succeed(view.question) : Effect.die(new Error('Expected a membership question')));
			const id = q.thing.id;
			expect(asked.has(id)).toBe(false);
			asked.add(id);
			expect(checked.has(id)).toBe(true);
			expect(q.on?.includes(THIRD)).toBe(Arr.contains(third, id));
			if (id === 'Q3') expect(q.why).toContain('Q3 is on “Q10003s”');
			if (id === 'Q950') expect(q.why).toContain('but not on “Q10003s”');
			commands.push({ _tag: 'answer', thing: id, value: 'unsure' });
			folded = fold(commands);
		}
		expect(targeted).toEqual([]);
		if (limited) {
			const outside = yield* membershipOf(space, 'Q999');
			expect(targeted).toEqual(['Q999']);
			expect(outside.get(THIRD)).toBe(true);
			expect(outside.get('P31/P279*=Q10001')).toBe(false);
		}
	}).pipe(Effect.provide(Wikidata.layerTest(reply)));
});

const noRows: Reply = () => Effect.succeed(Response.json({ results: { bindings: [] } } satisfies typeof selectResults.Encoded));

it.effect('still considers categories and reports their failures when statements have no overlap', () => Effect.gen(function*() {
	const named: ReadonlyArray<ItemId> = ['Q1', 'Q2'];
	const reader = yield* Wikidata;
	const members: ReadonlyArray<ItemId> = [...named, 'Q3', 'Q4'];
	const looks = () => Effect.succeed({ got: new Map(Function.pipe(named, Arr.map((id) => [id, { title: id, named: true, label: id, description: '', fame: 1 }] as const))), gaps: [] });
	const category = { title: 'Category:Test cases', url: '', members };
	const space = yield* buildSpace(named).pipe(
		Effect.provideService(Wikidata, { ...reader, looks, sharedCategories: () => Effect.succeed({ got: [category], gaps: [] }) })
	);
	expect(space.shared).toEqual([]);
	expect(Function.pipe(space.lists, Arr.map((list) => list.memberIds))).toEqual([new Set(members)]);
	const gaps: Array<Gap> = [{ what: 'categories', of: named, reason: Transport.make({ message: 'No categories' }) }];
	const refused = yield* buildSpace(named).pipe(
		Effect.provideService(Wikidata, { ...reader, looks, sharedCategories: () => Effect.succeed({ got: [], gaps }) })
	);
	expect(refused).toMatchObject({ lists: [], gaps });
	const unavailable = { ...reader, looks, things: () => Effect.fail(Transport.make({ message: 'No statements' })) };
	const partial = yield* buildSpace(named).pipe(
		Effect.provideService(Wikidata, { ...unavailable, sharedCategories: () => Effect.succeed({ got: [category], gaps: [] }) })
	);
	expect(Function.pipe(partial.lists, Arr.map((list) => list.memberIds))).toEqual([new Set(members)]);
	expect(partial.gaps).toMatchObject([{ what: 'facts', of: named, reason: { _tag: 'Transport', message: 'No statements' } }]);
	const failure = yield* Effect.flip(buildSpace(named).pipe(
		Effect.provideService(Wikidata, { ...unavailable, sharedCategories: () => Effect.succeed({ got: [], gaps: [] }) })
	));
	expect(failure).toBeInstanceOf(Transport);
}).pipe(Effect.provide(Wikidata.layerTest(noRows))));

it.each([3, 9])('keeps all ten category members when only %i have the examples’ shared class', (count) => {
	const kind: Fact = { _tag: 'item', p: 'P31', t: 'P279', v: 'Q200250' };
	const index = ids(1, 10);
	const named = Arr.take(index, 2);
	const facts = { shared: [kind], single: new Map([[kind, count]]), outright: () => true };
	const space = assembleSpace({
		...facts, named, index, at: new Map(Function.pipe(index, Arr.map((id, at) => [id, at] as const))), fame: new Map(), gaps: [], anc: new Map(), rules: [],
		known: new Map(Function.pipe(named, Arr.map((id) => [id, { id, items: new Map([[kind.p, new Set([kind.v])]]), years: new Map() }] as const))),
		tested: { bits: new Map([[kind, Uint32Array.of((1 << count) - 1)]]), span: new Map(), failed: new Map() },
		shelves: [{ title: 'Category:Capitals', url: '', members: index }]
	}, planReads(facts));
	const category = Option.getOrUndefined(Arr.findFirst(space.lists, (list) => list.memberIds !== undefined));
	expect(category?.memberIds).toEqual(new Set(index));
	expect(category?.size).toBe(index.length);
	const kept = Option.getOrUndefined(Arr.findFirst(space.lists, (list) => list.size === count));
	expect(kept?.kept).toBeNull();
});

it.effect('uses known exclusions and explicit members without turning unread conditions into exclusions', () => Effect.gen(function*() {
	const reader = yield* Wikidata;
	const yes: Fact = { _tag: 'item', p: 'P31', t: 'P279', v: 'Q11424' };
	const no: Fact = { ...yes, v: 'Q5' };
	const unknown: Fact = { ...yes, p: 'P57', v: 'Q56005' };
	const usable = [yes, no, unknown];
	const lists = [
		{ key: 'films', facts: [yes] }, { key: 'directed films', facts: [yes, unknown] },
		{ key: 'excluded', facts: [unknown, no] }, { key: 'category', facts: [], memberIds: new Set<ItemId>(['Q1']) }
	];
	const bits = new Map(Function.pipe(usable, Arr.map((fact) => [fact, Uint32Array.of(Number(fact === yes))] as const)));
	const test = () => Effect.succeed({ bits, failed: new Map([[unknown, Transport.make({ message: 'Unread condition' })]]), span: new Map() });
	const membership = yield* membershipOf({ usable, lists }, 'Q1').pipe(
		Effect.provideService(Wikidata, { ...reader, test })
	);
	expect(membership).toEqual(new Map([
		['films', true], ['excluded', false], ['category', true]
	]));
}).pipe(Effect.provide(Wikidata.layerTest(noRows))));

it.effect('preserves exact TooSlow reason from tested.failed and reports InvalidAnswer for unlooked named items', () => Effect.gen(function*() {
	const reader = yield* Wikidata;
	const named: ReadonlyArray<ItemId> = ['Q1', 'Q2'];
	const sharedFact: Fact = { _tag: 'item', p: 'P31', t: 'P279', v: 'Q5' };
	const slow = TooSlow.make({ message: 'fact test timed out' });
	const space = yield* buildSpace(named, {
		looks: () => Effect.succeed({ got: new Map(), gaps: [] })
	}).pipe(
		Effect.provideService(Wikidata, {
			...reader,
			things: () => Effect.succeed(new Map(Arr.map(named, (id) => [id, { id, items: new Map([['P31', new Set(['Q5'])]]), years: new Map() }]))),
			testFromThings: () => Effect.succeed({ bits: new Map(), span: new Map(), failed: new Map([[sharedFact, slow]]) })
		})
	);
	expect(space.gaps).toMatchObject([
		{ what: 'looks', of: named, reason: { _tag: 'InvalidAnswer', message: 'Missing entity look' } },
		{ what: 'facts', of: ['P31/P279*=Q5'], reason: { _tag: 'TooSlow', message: 'fact test timed out' } }
	]);
}).pipe(Effect.provide(Wikidata.layerTest(noRows))));
