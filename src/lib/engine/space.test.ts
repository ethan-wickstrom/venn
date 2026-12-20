import * as Effect from 'effect/Effect';
import { expect, it } from '@effect/vitest';
import type { Fact } from './facts.ts';
import { assembleSpace, buildSpace, membershipOf, planReads } from './space.ts';
import { createReader, type Gap } from './wikidata.ts';
import { Network, Transport, type Reply } from './net.ts';
import { selectResults, type Row } from './responses.ts';
import { decide } from './decide.ts';
import { fold } from './fold.ts';
import { present } from './view.ts';
import { coverage } from '../words.ts';

it.effect.each([500, 501])('checks question membership across the enumeration budget (third class: %i)', (size) => {
	// Three synthetic classes cost 1,500 or 1,501 slots. Q3 also comes from the first class;
	// Q999 is only in the third. Neither the decision nor the question's membership is stubbed.
	const folded = fold([{ _tag: 'name', id: 'Q1' }, { _tag: 'name', id: 'Q2' }]);
	const ids = (first: number, n: number) => Array.from({ length: n }, (_, i) => `Q${first + i}`);
	const groups = new Map([
		['Q10001', [...folded.named, ...ids(3, 498)]],
		['Q10002', [...folded.named, ...ids(501, 498)]],
		['Q10003', [...folded.named, ...ids(3, 200), ...ids(501, 200), ...ids(999, size - 402)]]
	]);
	const limited = size === 501;
	const third = 'P31/P279*=Q10003';
	const checked = new Set<string>();
	const targeted: string[] = [];
	// WDQS, answering which of the asked things are in which class.
	const wdqs: Reply = async (_, init) => {
		const query = init.body instanceof URLSearchParams ? init.body.get('query') : '';
		const items = query?.match(/VALUES \?x \{ ([^}]+) \}/)?.[1].match(/Q\d+/g) ?? [];
		const path = query?.includes('?x wdt:P31/wdt:P279* ?a');
		const entity = (id: string): NonNullable<Row['x']> => ({ type: 'uri', value: `http://www.wikidata.org/entity/${id}` });
		const bindings = items.flatMap((id): Row[] => {
			if (path) targeted.push(id);
			else if (query?.includes('VALUES ?p { wdt:P31 }')) checked.add(id);
			return [...groups].filter(([, members]) => members.includes(id)).map(([v]) => path
				? { x: entity(id), a: entity(v) }
				: { x: entity(id), p: { type: 'uri', value: 'http://www.wikidata.org/prop/direct/P31' }, v: entity(v) });
		});
		return Response.json({ results: { bindings } } satisfies typeof selectResults.Encoded);
	};
	const members = (f: Fact) => {
		if (f.kind !== 'item') throw Error('Expected class');
		return groups.get(f.v)!;
	};
	return Effect.gen(function*() {
		const reader = createReader(yield* Network);
		const space = yield* buildSpace({
			...reader,
			looks: () => Effect.succeed({ got: new Map(folded.named.map((id) => [id, { title: id, label: id, named: true, description: '', fame: 500 }])), gaps: [] }),
			ancestorsAll: () => Effect.succeed({ got: new Map(), gaps: [] }),
			sharedCategories: () => Effect.succeed({ got: [], gaps: [] }),
			keptLists: () => Effect.succeed({ got: [], gaps: [] }),
			cappedCounts: (facts) => Effect.succeed({ got: new Map(facts.map((f) => [f, members(f).length])), gaps: [] }),
			membersMany: (sets) => Effect.succeed({ got: {
				members: sets.map(([f]) => members(f)),
				fame: new Map([['Q3', 200], ['Q450', 501], ['Q950', 501]])
			}, gaps: [] }),
			fameOf: () => Effect.succeed({ got: new Map(), gaps: [] })
		}, folded.named);
		expect(space.gaps).toEqual([]);
		expect(checked.has('Q3')).toBe(true);
		expect(checked.has('Q999')).toBe(!limited);
		expect(space.at.has('Q999')).toBe(!limited);
		const asked = new Set<string>();
		// Follow actual questions with “unsure” so question order can differ across the boundary.
		while (!asked.has('Q3') || !asked.has('Q950')) {
			const decision = decide(space, folded, new Map());
			if (!decision.phase) throw Error('Expected a full decision');
			const view = present.view(space, folded, decision, null, undefined,
				{ looks: new Map(), cells: new Map(), typed: new Map(), offered: new Map() }, { titleOf: null, theData: null }, '');
			expect(view.guess).toBe(third);
			expect(view.status.partial).toBeUndefined();
			expect(coverage(view.status)).toBe(limited ? 'I could check only 402 of 501 matches.' : '');
			const q = view.question;
			if (q?._tag !== 'thing') throw Error('Expected a membership question');
			const id = q.thing.id;
			expect(asked.has(id)).toBe(false);
			asked.add(id);
			expect(checked.has(id)).toBe(true);
			expect(q.on?.includes(third)).toBe(groups.get('Q10003')!.includes(id));
			if (id === 'Q3') expect(q.why).toContain('Q3 is on “Q10003s”');
			if (id === 'Q950') expect(q.why).toContain('but not on “Q10003s”');
			folded.evidence.answers.set(id, { value: 'unsure', how: 'answer' });
		}
		expect(targeted).toEqual([]);
		if (limited) {
			const outside = yield* membershipOf(reader, space, 'Q999');
			expect(targeted).toEqual(['Q999']);
			expect(outside.get(third)).toBe(true);
			expect(outside.get('P31/P279*=Q10001')).toBe(false);
		}
	}).pipe(Effect.provide(Network.layerTest(wdqs)));
});

it.effect('still considers categories and reports their failures when statements have no overlap', () => Effect.gen(function*() {
	const ids = ['Q1', 'Q2'];
	const reader = createReader(yield* Network);
	const members = [...ids, 'Q3', 'Q4'];
	const looks = () => Effect.succeed({ got: new Map(ids.map((id) => [id, { title: id, named: true, label: id, description: '', fame: 1 }])), gaps: [] });
	const category = { title: 'Category:Test cases', url: '', members };
	const space = yield* buildSpace({ ...reader, looks, sharedCategories: () => Effect.succeed({ got: [category], gaps: [] }) }, ids);
	expect(space.shared).toEqual([]);
	expect(space.lists.map((list) => list.memberIds)).toEqual([new Set(members)]);
	const gaps: Gap[] = [{ what: 'categories', of: ids }];
	const refused = yield* buildSpace({ ...reader, looks, sharedCategories: () => Effect.succeed({ got: [], gaps }) }, ids);
	expect(refused).toMatchObject({ lists: [], gaps });
	const unavailable = { ...reader, looks, things: () => Effect.fail(new Transport({ message: 'No statements' })) };
	const partial = yield* buildSpace({ ...unavailable, sharedCategories: () => Effect.succeed({ got: [category], gaps: [] }) }, ids);
	expect(partial.lists.map((list) => list.memberIds)).toEqual([new Set(members)]);
	expect(partial.gaps).toEqual([{ what: 'facts', of: ids }]);
	expect(yield* Effect.flip(buildSpace({ ...unavailable, sharedCategories: () => Effect.succeed({ got: [], gaps: [] }) }, ids))).toBeInstanceOf(Transport);
}).pipe(Effect.provide(Network.layerTest(async () => Response.json({ results: { bindings: [] } } satisfies typeof selectResults.Encoded)))));

it.each([3, 9])('keeps all ten category members when only %i have the examples’ shared class', (count) => {
	const kind: Fact = { kind: 'item', p: 'P31', t: 'P279', v: 'Q200250' };
	const index = Array.from({ length: 10 }, (_, i) => `Q${i + 1}`);
	const named = index.slice(0, 2);
	const facts = { shared: [kind], single: new Map([[kind, count]]), outright: () => true };
	const space = assembleSpace({
		...facts, named, index, at: new Map(index.map((id, i) => [id, i])), fame: new Map(), gaps: [], anc: new Map(), rules: [],
		known: new Map(named.map((id) => [id, { id, items: new Map([[kind.p, new Set([kind.v])]]), years: new Map() }])),
		tested: { bits: new Map([[kind, Uint32Array.of((1 << count) - 1)]]), span: new Map(), failed: new Set() },
		shelves: [{ title: 'Category:Capitals', url: '', members: index }]
	}, planReads(facts));
	const category = space.lists.find((list) => list.memberIds);
	expect(category?.memberIds).toEqual(new Set(index));
	expect(category?.size).toBe(index.length);
	expect(space.lists.find((list) => list.size === count)?.kept).toBeNull();
});

it.effect('uses known exclusions and explicit members without turning unread conditions into exclusions', () => Effect.gen(function*() {
	const yes: Fact = { kind: 'item', p: 'P31', t: 'P279', v: 'Q11424' };
	const no: Fact = { ...yes, v: 'Q5' };
	const unknown: Fact = { ...yes, p: 'P57', v: 'Q56005' };
	const usable = [yes, no, unknown];
	const lists = [
		{ key: 'films', facts: [yes] }, { key: 'directed films', facts: [yes, unknown] },
		{ key: 'excluded', facts: [unknown, no] }, { key: 'category', facts: [], memberIds: new Set(['Q1']) }
	];
	const bits = new Map(usable.map((fact) => [fact, Uint32Array.of(Number(fact === yes))]));
	const test = () => Effect.succeed({ bits, failed: new Set([unknown]), span: new Map() });
	expect(yield* membershipOf({ test }, { usable, lists }, 'Q1')).toEqual(new Map([
		['films', true], ['excluded', false], ['category', true]
	]));
}));
