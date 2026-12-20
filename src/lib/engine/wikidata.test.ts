import { expect, expectTypeOf, it } from '@effect/vitest';
import * as Arr from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Function from 'effect/Function';
import * as Option from 'effect/Option';
import * as Str from 'effect/String';
import type { ItemId } from '../contract.ts';
import * as errors from './errors.ts';
import * as engineIndex from './index.ts';
import * as net from './net.ts';
import { pathProperties, Wikidata, type Path } from './wikidata.ts';
import { getBit } from './bits.ts';
import { groupsOf, where, type Fact, type FactGroup, type ItemFact, type YearFact } from './facts.ts';

type Reply = net.Reply;

const entity = (id: string) => ({ type: 'uri', value: `http://www.wikidata.org/entity/${id}` });
/** The query a SPARQL request asks; a request with no form is a GET, which asks none. */
const queryOf = (init: Readonly<{ body?: unknown }>) => (init.body instanceof URLSearchParams ? init.body.get('query') ?? '' : '');

it.effect('includes the last second of the final year in both membership paths and exports', () => {
	const fact: YearFact = { _tag: 'year', p: 'P575', lo: 1609, hi: 1610 };
	const dates = ['1608-12-31T23:59:59Z', '1609-01-01T00:00:00Z', '1610-12-31T23:59:59Z', '1611-01-01T00:00:00Z', '1610-01-01T00:00:00Z'];
	const ids = Function.pipe(dates, Arr.map((_, at): ItemId => `Q${at + 1}`));
	const at = new Map(Function.pipe(ids, Arr.map((id, index) => [id, index] as const)));
	const reply: Reply = (_url, init) => Effect.sync(() => {
		const bindings = Function.pipe(dates, Arr.map((value, index) => {
			const x = entity(`Q${index + 1}`);
			const d = { type: 'literal', value, datatype: `http://www.w3.org/2001/XMLSchema#${index === 4 ? 'string' : 'dateTime'}` };
			return Str.includes(queryOf(init), 'SELECT ?x ?d') ? { x, d } : { x, p: { type: 'uri', value: 'http://www.wikidata.org/prop/direct/P575' }, v: d };
		}));
		return Response.json({ results: { bindings } });
	});
	return Effect.gen(function*() {
		const reader = yield* Wikidata;
		const tested = yield* reader.test([fact], ids, at);
		const fromThings = yield* reader.testFromThings([fact], ids, at);
		for (const result of [tested, fromThings]) {
			const members = Option.fromUndefinedOr(result.bits.get(fact)).pipe(Option.map((bits) => Function.pipe(ids, Arr.map((_, index) => getBit(bits, index)))));
			expect(members).toEqual(Option.some([0, 1, 1, 0, 0]));
		}
		for (const subject of ['?x', '?item']) {
			expect(where([fact], subject)).toBe(`${subject} wdt:P575 ?dP575 . FILTER(YEAR(?dP575) >= 1609 && YEAR(?dP575) <= 1610)`);
		}
	}).pipe(Effect.provide(Wikidata.layerTest(reply)));
});

it.effect('keeps the intermediate holder on a two-hop relation', () => {
	const asked: Array<string> = [];
	const reply: Reply = (_url, init) => Effect.sync(() => {
		asked.push(queryOf(init));
		return Response.json({ results: { bindings: [{ x: entity('Q103569'), m: entity('Q56005'), v: entity('Q279000') }] } });
	});
	return Effect.gen(function*() {
		const reader = yield* Wikidata;
		const values = yield* reader.fill(Arr.of('Q103569'), { _tag: 'out2', p: 'P57', q: 'P19' });
		expect(asked).toHaveLength(1);
		expect(asked[0]).toContain('?x wdt:P57 ?m');
		expect(asked[0]).toContain('?m wdt:P19 ?v');
		expect(values.get('Q103569')).toEqual([{ value: 'Q279000', holder: 'Q56005', property: 'P19', item: true }]);
	}).pipe(Effect.provide(Wikidata.layerTest(reply)));
});

it.effect('does not invent a two-hop holder or turn a literal into an item link', () => {
	const x = entity('Q1');
	const v = { type: 'literal', value: 'Q5' };
	const reply: Reply = () => Effect.succeed(Response.json({ results: { bindings: [{ x, v }] } }));
	return Effect.gen(function*() {
		const reader = yield* Wikidata;
		const unbound = yield* Effect.flip(reader.fill(Arr.of('Q1'), { _tag: 'out2', p: 'P57', q: 'P19' }));
		expect(unbound._tag).toBe('InvalidAnswer');
		expect(unbound.message).toMatch(/\?m\b/u);
		const literal = yield* reader.fill(Arr.of('Q1'), { _tag: 'out', p: 'P1448' });
		expect(literal.get('Q1')).toEqual([{ value: 'Q5', item: false, holder: 'Q1', property: 'P1448' }]);
	}).pipe(Effect.provide(Wikidata.layerTest(reply)));
});

it.effect('names the things whose looks it could not read as gaps, not as nameless things', () => {
	const x = entity('Q1');
	const reply: Reply = (url, init) => Effect.sync(() => {
		if (url.hostname === 'www.wikidata.org') return new Response(null, { status: 500 });
		return Str.includes(queryOf(init), 'wd:Q2')
			? new Response(null, { status: 500 })
			: Response.json({ results: { bindings: [{ x, english: { type: 'literal', value: 'One' } }] } });
	});
	return Effect.gen(function*() {
		const reader = yield* Wikidata;
		const items = yield* reader.looks(['Q1']);
		expect(Arr.fromIterable(items.got.keys())).toEqual(['Q1']);
		expect(items.gaps).toEqual([]);
		const refused = yield* reader.looks(['Q2']);
		expect(refused.gaps).toMatchObject([{ what: 'looks', of: ['Q2'], reason: { _tag: 'Transport' } }]);
		const property = yield* reader.looks(['P31']);
		expect(property.got).toEqual(new Map());
		expect(property.gaps).toMatchObject([{ what: 'looks', of: ['P31'], reason: { _tag: 'Transport' } }]);
	}).pipe(Effect.provide(Wikidata.layerTest(reply)));
});

it.effect('fails a column fill when a part cannot be read, instead of showing blank cells', () => {
	const x = entity('Q1');
	const v = { type: 'literal', value: '1969' };
	const reply: Reply = (_url, init) => Effect.succeed(Str.includes(queryOf(init), 'wd:Q2')
		? new Response(null, { status: 502 })
		: Response.json({ results: { bindings: [{ x, v }] } }));
	return Effect.gen(function*() {
		const reader = yield* Wikidata;
		const filled = yield* reader.fill(Arr.of('Q1'), { _tag: 'out', p: 'P577' });
		expect(filled.get('Q1')).toEqual([{ value: '1969', item: false, holder: 'Q1', property: 'P577' }]);
		const failure = yield* Effect.flip(reader.fill(Arr.of('Q2'), { _tag: 'out', p: 'P577' }));
		expect(failure._tag).toBe('Transport');
	}).pipe(Effect.provide(Wikidata.layerTest(reply)));
});

it.effect.each(['prefixsearch', 'wbsearchentities', 'search'])('fails a name search when the %s read fails, instead of offering fewer names', (broken) => {
	const io = { index: 1, title: 'Io', pageprops: { wikibase_item: 'Q1', disambiguation: '' } };
	const reply: Reply = (url) => Effect.sync(() => {
		const asked = url.searchParams.get('generator') ?? url.searchParams.get('action');
		if (asked === broken) return new Response(null, { status: 500 });
		if (asked === 'wbsearchentities') return Response.json({ search: [{ id: 'Q3123', label: 'Io' }] });
		return Response.json({ query: { pages: asked === 'prefixsearch' ? [io] : [{ index: 1, title: 'Io (moon)', pageprops: { wikibase_item: 'Q3123' } }] } });
	});
	return Effect.gen(function*() {
		const reader = yield* Wikidata;
		const failure = yield* Effect.flip(reader.searchNames('Io'));
		expect(failure._tag).toBe('Transport');
		expect(failure.message).toMatch(/answered 500/u);
	}).pipe(Effect.provide(Wikidata.layerTest(reply)));
});

it.effect.each([
	{ status: 504, asked: ['SELECT DISTINCT ?x ?a', 'SELECT ?x ?m', 'SELECT ?m ?a'], bits: Option.some([1, 0]), failed: [] },
	{ status: 500, asked: ['SELECT DISTINCT ?x ?a'], bits: Option.none(), failed: ['P31/P279*=Q5'] }
])('asks step by step only when the one-step membership query runs out of time ($status)', ({ status, asked, bits, failed }) => {
	const fact: ItemFact = { _tag: 'item', p: 'P31', t: 'P279', v: 'Q5' };
	const selects: Array<string> = [];
	const reply: Reply = (_url, init) => Effect.sync(() => {
		const select = Option.getOrElse(Str.match(queryOf(init), /SELECT.*?(?= WHERE)/su).pipe(Option.flatMap((found) => Arr.head(found))), () => '');
		selects.push(select);
		if (select === 'SELECT DISTINCT ?x ?a') return new Response(null, { status });
		if (select === 'SELECT ?x ?m') return Response.json({ results: { bindings: [{ x: entity('Q1'), m: entity('Q5') }] } });
		return Response.json({ results: { bindings: [{ m: entity('Q5'), a: entity('Q5') }] } });
	});
	return Effect.gen(function*() {
		const reader = yield* Wikidata;
		const result = yield* reader.test([fact], ['Q1', 'Q2'], new Map<ItemId, number>([['Q1', 0], ['Q2', 1]]));
		expect(selects).toEqual(asked);
		const read = Option.fromUndefinedOr(result.bits.get(fact)).pipe(Option.map((members) => [getBit(members, 0), getBit(members, 1)]));
		expect(read).toEqual(bits);
		expect(Function.pipe(Arr.fromIterable(result.failed.keys()), Arr.map((unread) => `${unread.p}/${unread._tag === 'item' ? unread.t : ''}*=${unread._tag === 'item' ? unread.v : ''}`))).toEqual(failed);
		if (status === 500) expect(result.failed.get(fact)?._tag).toBe('Transport');
	}).pipe(Effect.provide(Wikidata.layerTest(reply)));
});

it('groups item facts by property and hierarchy while keeping year facts separate', () => {
	const film: ItemFact = { _tag: 'item', p: 'P31', t: 'P279', v: 'Q11424' };
	const work: ItemFact = { _tag: 'item', p: 'P31', t: 'P279', v: 'Q386724' };
	const released: YearFact = { _tag: 'year', p: 'P577', lo: 1979, hi: 1982 };
	const director: ItemFact = { _tag: 'item', p: 'P57', t: 'P279', v: 'Q56005' };
	const facts: ReadonlyArray<Fact> = [film, released, work, director, released];
	expect(groupsOf(facts)).toEqual([
		{ _tag: 'items', p: 'P31', t: 'P279', facts: [film, work] },
		{ _tag: 'year', fact: released },
		{ _tag: 'items', p: 'P57', t: 'P279', facts: [director] }
	]);
});

it('returns property tuples for every path variant and keeps error classes identical across re-exports', () => {
	const paths: ReadonlyArray<Path> = [
		{ _tag: 'out', p: 'P57' },
		{ _tag: 'in', p: 'P361' },
		{ _tag: 'out2', p: 'P57', q: 'P19' },
		{ _tag: 'year', p: 'P577' }
	];
	expect(Function.pipe(paths, Arr.map((path) => pathProperties(path)))).toEqual([['P57'], ['P361'], ['P57', 'P19'], ['P577']]);
	expect([net.Transport, net.TooSlow, net.InvalidAnswer, net.Paused]).toEqual([errors.Transport, errors.TooSlow, errors.InvalidAnswer, errors.Paused]);
	expect([engineIndex.Transport, engineIndex.TooSlow, engineIndex.InvalidAnswer, engineIndex.Paused]).toEqual([errors.Transport, errors.TooSlow, errors.InvalidAnswer, errors.Paused]);
});

it('enforces compile-time contracts for FactGroup, Path, Fact tags, and pathProperties', () => {
	type ItemsGroup = Extract<FactGroup, { readonly _tag: 'items' }>;
	type Out2Path = Extract<Path, { readonly _tag: 'out2' }>;
	type SingleHopPath = Extract<Path, { readonly _tag: 'out' | 'in' | 'year' }>;

	expectTypeOf<ItemsGroup['facts']>().toEqualTypeOf<Arr.NonEmptyReadonlyArray<ItemFact>>();
	expectTypeOf<Out2Path>().toEqualTypeOf<{ readonly _tag: 'out2'; readonly p: string; readonly q: string }>();
	expectTypeOf<Out2Path['p']>().toEqualTypeOf<string>();
	expectTypeOf<Out2Path['q']>().toEqualTypeOf<string>();
	expectTypeOf<{ readonly _tag: 'out2'; readonly p: string }>().not.toExtend<Out2Path>();
	expectTypeOf<{ readonly _tag: 'out2'; readonly q: string }>().not.toExtend<Out2Path>();
	expectTypeOf<SingleHopPath>().not.toHaveProperty('q');
	expectTypeOf<'q'>().not.toExtend<keyof SingleHopPath>();
	expectTypeOf<ItemFact['_tag']>().toEqualTypeOf<'item'>();
	expectTypeOf<YearFact['_tag']>().toEqualTypeOf<'year'>();
	expectTypeOf(pathProperties).returns.toEqualTypeOf<Arr.NonEmptyReadonlyArray<string>>();

	const itemFact: ItemFact = { _tag: 'item', p: 'P31', t: 'P279', v: 'Q5' };
	const yearFact: YearFact = { _tag: 'year', p: 'P577', lo: 1979, hi: 1982 };
	expect(groupsOf([itemFact, yearFact])).toEqual([
		{ _tag: 'items', p: 'P31', t: 'P279', facts: [itemFact] },
		{ _tag: 'year', fact: yearFact }
	]);
	expect(pathProperties({ _tag: 'out2', p: 'P57', q: 'P19' })).toEqual(['P57', 'P19']);
});

it.effect('rejects Q0 and non-item entity IDs at Wikidata parse boundaries', () => {
	const fact: ItemFact = { _tag: 'item', p: 'P31', t: 'P279', v: 'Q5' };
	const reply: Reply = (url, init) => Effect.sync(() => {
		const query = queryOf(init);
		if (Str.includes(query, 'SELECT ?f ?x ?n')) {
			return Response.json({
				results: {
					bindings: [
						{ f: { type: 'literal', value: '0' }, x: entity('Q0') },
						{ f: { type: 'literal', value: '0' }, x: entity('L1') },
						{ f: { type: 'literal', value: '0' }, x: entity('Q42') }
					]
				}
			});
		}
		if (Str.includes(query, 'ps:P4224')) {
			return Response.json({
				results: {
					bindings: [
						{ item: entity('Q10'), st: entity('S1'), kind: entity('Q0'), q: entity('P57'), w: entity('Q56005') },
						{ item: entity('Q11'), st: entity('S2'), kind: entity('Q11424'), q: entity('P57'), w: entity('Q0') },
						{ item: entity('Q12'), st: entity('S3'), kind: entity('Q11424'), q: entity('P57'), w: entity('Q56005') }
					]
				}
			});
		}
		if (Str.includes(query, 'SELECT ?x ?v')) {
			return Response.json({ results: { bindings: [{ x: entity('Q1'), v: entity('Q0') }] } });
		}
		const action = url.searchParams.get('generator') ?? url.searchParams.get('prop');
		if (action === 'categories') {
			return Response.json({
				query: {
					pages: [
						{ title: 'Io', categories: [{ title: 'Category:Moons' }] },
						{ title: 'Europa', categories: [{ title: 'Category:Moons' }] }
					]
				}
			});
		}
		return Response.json({
			query: {
				pages: [
					{ title: 'Io', pageprops: { wikibase_item: 'Q1' } },
					{ title: 'Europa', pageprops: { wikibase_item: 'Q2' } },
					{ title: 'Zero', pageprops: { wikibase_item: 'Q0' } }
				]
			}
		});
	});
	return Effect.gen(function*() {
		const reader = yield* Wikidata;
		const members = yield* reader.membersMany([[fact]], 10);
		expect(members.got.members).toEqual([['Q42']]);
		const rules = yield* reader.keptLists([{ p: 'P57', v: 'Q56005' }]);
		expect(Function.pipe(rules.got, Arr.map((rule) => ({ item: rule.item, kind: rule.kind, conditions: rule.conditions })))).toEqual([
			{ item: 'Q12', kind: 'Q11424', conditions: [{ p: 'P57', v: 'Q56005' }] }
		]);
		const filled = yield* reader.fill(Arr.of('Q1'), { _tag: 'out', p: 'P31' });
		expect(filled.get('Q1')).toEqual([{ value: 'http://www.wikidata.org/entity/Q0', item: false, holder: 'Q1', property: 'P31' }]);
		const cats = yield* reader.sharedCategories(['Q1', 'Q2'], 100, new Map([['Q1', 'Io'], ['Q2', 'Europa']]));
		expect(cats.got).toMatchObject([{ members: ['Q1', 'Q2'], unmatched: 1 }]);
	}).pipe(Effect.provide(Wikidata.layerTest(reply)));
});

it.effect('does not fall back when Paused in ancestorsAll, ancestorsOf, or membersMany and preserves Paused reason', () => {
	const pausedReply = () => new Response(null, { status: 429, headers: { 'retry-after': '60' } });
	const runCase = (
		reply: Reply,
		run: (reader: Readonly<Wikidata['Service']>) => Effect.Effect<{ readonly gaps: ReadonlyArray<{ readonly what: string; readonly of: ReadonlyArray<string>; readonly reason: errors.FailureReason }> }>
	) => Effect.flatMap(Wikidata, run).pipe(Effect.provide(Wikidata.layerTest(reply)));
	return Effect.gen(function*() {
		const allAsked: Array<string> = [];
		const allResult = yield* runCase(
			(_url, init) => Effect.sync(() => {
				allAsked.push(queryOf(init));
				return pausedReply();
			}),
			(reader) => reader.ancestorsAll(['Q1'])
		);
		expect(allAsked).toHaveLength(1);
		expect(allResult.gaps).toMatchObject([{ what: 'ancestors', of: ['Q1'], reason: { _tag: 'Paused' } }]);

		const ofAsked: Array<string> = [];
		const ofResult = yield* runCase(
			(_url, init) => Effect.sync(() => {
				const query = queryOf(init);
				ofAsked.push(query);
				return Str.includes(query, 'UNION') ? new Response(null, { status: 504 }) : pausedReply();
			}),
			(reader) => reader.ancestorsAll(['Q1'])
		);
		expect(ofAsked).toHaveLength(2);
		expect(ofAsked[1]).toContain('SELECT DISTINCT ?t');
		expect(ofResult.gaps).toMatchObject([{ what: 'ancestors', of: ['Q1'], reason: { _tag: 'Paused' } }]);

		const membersAsked: Array<string> = [];
		const fact1: ItemFact = { _tag: 'item', p: 'P361', t: 'P279', v: 'Q1' };
		const fact2: ItemFact = { _tag: 'item', p: 'P361', t: 'P279', v: 'Q2' };
		const membersResult = yield* runCase(
			(_url, init) => Effect.sync(() => {
				membersAsked.push(queryOf(init));
				return pausedReply();
			}),
			(reader) => reader.membersMany([[fact1], [fact2]], 10)
		);
		expect(membersAsked).toHaveLength(1);
		expect(membersResult.gaps).toMatchObject([
			{ what: 'members', of: ['P361/P279*=Q1'], reason: { _tag: 'Paused' } },
			{ what: 'members', of: ['P361/P279*=Q2'], reason: { _tag: 'Paused' } }
		]);

		const invalidReply = () => Response.json({ results: { bindings: [{}] } });
		const invalidAllAsked: Array<string> = [];
		const invalidAll = yield* runCase(
			(_url, init) => Effect.sync(() => {
				invalidAllAsked.push(queryOf(init));
				return invalidReply();
			}),
			(reader) => reader.ancestorsAll(['Q1'])
		);
		expect(invalidAllAsked).toHaveLength(1);
		expect(invalidAll.gaps).toMatchObject([{ what: 'ancestors', of: ['Q1'], reason: { _tag: 'InvalidAnswer' } }]);

		const invalidMembersAsked: Array<string> = [];
		const invalidMembers = yield* runCase(
			(_url, init) => Effect.sync(() => {
				invalidMembersAsked.push(queryOf(init));
				return invalidReply();
			}),
			(reader) => reader.membersMany([[fact1], [fact2]], 10)
		);
		expect(invalidMembersAsked).toHaveLength(1);
		expect(invalidMembers.gaps).toMatchObject([
			{ what: 'members', of: ['P361/P279*=Q1'], reason: { _tag: 'InvalidAnswer' } },
			{ what: 'members', of: ['P361/P279*=Q2'], reason: { _tag: 'InvalidAnswer' } }
		]);
	});
});
