import { expect, it } from '@effect/vitest';
import * as Arr from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Function from 'effect/Function';
import * as Option from 'effect/Option';
import * as Str from 'effect/String';
import { Network, type Reply } from './net.ts';
import { createReader } from './wikidata.ts';
import { getBit } from './bits.ts';
import { where, type ItemFact, type YearFact } from './facts.ts';

const entity = (id: string) => ({ type: 'uri', value: `http://www.wikidata.org/entity/${id}` });
/** The query a SPARQL request asks; a request with no form is a GET, which asks none. */
const queryOf = (init: Readonly<{ body?: unknown }>) => (init.body instanceof URLSearchParams ? init.body.get('query') ?? '' : '');

it.effect('includes the last second of the final year in both membership paths and exports', () => {
	const fact: YearFact = { kind: 'year', p: 'P575', lo: 1609, hi: 1610 };
	const dates = ['1608-12-31T23:59:59Z', '1609-01-01T00:00:00Z', '1610-12-31T23:59:59Z', '1611-01-01T00:00:00Z', '1610-01-01T00:00:00Z'];
	const ids = Function.pipe(dates, Arr.map((_, at) => `Q${at + 1}`));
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
		const network = yield* Network;
		const reader = createReader(network);
		const tested = yield* reader.test([fact], ids, at);
		const fromThings = yield* reader.testFromThings([fact], ids, at);
		for (const result of [tested, fromThings]) {
			const members = Option.fromUndefinedOr(result.bits.get(fact)).pipe(Option.map((bits) => Function.pipe(ids, Arr.map((_, index) => getBit(bits, index)))));
			expect(members).toEqual(Option.some([0, 1, 1, 0, 0]));
		}
		for (const subject of ['?x', '?item']) {
			expect(where([fact], subject)).toBe(`${subject} wdt:P575 ?dP575 . FILTER(YEAR(?dP575) >= 1609 && YEAR(?dP575) <= 1610)`);
		}
	}).pipe(Effect.provide(Network.layerTest(reply)));
});

it.effect('keeps the intermediate holder on a two-hop relation', () => {
	const asked: Array<string> = [];
	const reply: Reply = (_url, init) => Effect.sync(() => {
		asked.push(queryOf(init));
		return Response.json({ results: { bindings: [{ x: entity('Q103569'), m: entity('Q56005'), v: entity('Q279000') }] } });
	});
	return Effect.gen(function*() {
		const network = yield* Network;
		const values = yield* createReader(network).fill(Arr.of('Q103569'), { shape: 'out2', key: ['P57', 'P19'] });
		expect(asked).toHaveLength(1);
		expect(asked[0]).toContain('?x wdt:P57 ?m');
		expect(asked[0]).toContain('?m wdt:P19 ?v');
		expect(values.get('Q103569')).toEqual([{ value: 'Q279000', holder: 'Q56005', property: 'P19', item: true }]);
	}).pipe(Effect.provide(Network.layerTest(reply)));
});

it.effect('does not invent a two-hop holder or turn a literal into an item link', () => {
	const x = entity('Q1');
	const v = { type: 'literal', value: 'Q5' };
	const reply: Reply = () => Effect.succeed(Response.json({ results: { bindings: [{ x, v }] } }));
	return Effect.gen(function*() {
		const network = yield* Network;
		const reader = createReader(network);
		const unbound = yield* Effect.flip(reader.fill(Arr.of('Q1'), { shape: 'out2', key: ['P57', 'P19'] }));
		expect(unbound._tag).toBe('InvalidAnswer');
		expect(unbound.message).toMatch(/\?m\b/u);
		const literal = yield* reader.fill(Arr.of('Q1'), { shape: 'out', key: ['P1448'] });
		expect(literal.get('Q1')).toEqual([{ value: 'Q5', item: false, holder: 'Q1', property: 'P1448' }]);
	}).pipe(Effect.provide(Network.layerTest(reply)));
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
		const network = yield* Network;
		const reader = createReader(network);
		const items = yield* reader.looks(['Q1']);
		expect(Arr.fromIterable(items.got.keys())).toEqual(['Q1']);
		expect(items.gaps).toEqual([]);
		const refused = yield* reader.looks(['Q2']);
		expect(refused.gaps).toEqual([{ what: 'looks', of: ['Q2'] }]);
		const property = yield* reader.looks(['P31']);
		expect(property).toEqual({ got: new Map(), gaps: [{ what: 'looks', of: ['P31'] }] });
	}).pipe(Effect.provide(Network.layerTest(reply)));
});

it.effect('fails a column fill when a part cannot be read, instead of showing blank cells', () => {
	const x = entity('Q1');
	const v = { type: 'literal', value: '1969' };
	const reply: Reply = (_url, init) => Effect.succeed(Str.includes(queryOf(init), 'wd:Q2')
		? new Response(null, { status: 502 })
		: Response.json({ results: { bindings: [{ x, v }] } }));
	return Effect.gen(function*() {
		const network = yield* Network;
		const reader = createReader(network);
		const filled = yield* reader.fill(Arr.of('Q1'), { shape: 'out', key: ['P577'] });
		expect(filled.get('Q1')).toEqual([{ value: '1969', item: false, holder: 'Q1', property: 'P577' }]);
		const failure = yield* Effect.flip(reader.fill(Arr.of('Q2'), { shape: 'out', key: ['P577'] }));
		expect(failure._tag).toBe('Transport');
	}).pipe(Effect.provide(Network.layerTest(reply)));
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
		const network = yield* Network;
		const failure = yield* Effect.flip(createReader(network).searchNames('Io'));
		expect(failure._tag).toBe('Transport');
		expect(failure.message).toMatch(/answered 500/u);
	}).pipe(Effect.provide(Network.layerTest(reply)));
});

it.effect.each([
	{ status: 504, asked: ['SELECT DISTINCT ?x ?a', 'SELECT ?x ?m', 'SELECT ?m ?a'], bits: Option.some([1, 0]), failed: [] },
	{ status: 500, asked: ['SELECT DISTINCT ?x ?a'], bits: Option.none(), failed: ['P31/P279*=Q5'] }
])('asks step by step only when the one-step membership query runs out of time ($status)', ({ status, asked, bits, failed }) => {
	const fact: ItemFact = { kind: 'item', p: 'P31', t: 'P279', v: 'Q5' };
	const selects: Array<string> = [];
	const reply: Reply = (_url, init) => Effect.sync(() => {
		const select = Option.getOrElse(Str.match(queryOf(init), /SELECT.*?(?= WHERE)/su).pipe(Option.flatMap((found) => Arr.head(found))), () => '');
		selects.push(select);
		if (select === 'SELECT DISTINCT ?x ?a') return new Response(null, { status });
		if (select === 'SELECT ?x ?m') return Response.json({ results: { bindings: [{ x: entity('Q1'), m: entity('Q5') }] } });
		return Response.json({ results: { bindings: [{ m: entity('Q5'), a: entity('Q5') }] } });
	});
	return Effect.gen(function*() {
		const network = yield* Network;
		const result = yield* createReader(network).test([fact], ['Q1', 'Q2'], new Map([['Q1', 0], ['Q2', 1]]));
		expect(selects).toEqual(asked);
		const read = Option.fromUndefinedOr(result.bits.get(fact)).pipe(Option.map((members) => [getBit(members, 0), getBit(members, 1)]));
		expect(read).toEqual(bits);
		expect(Function.pipe(Arr.fromIterable(result.failed), Arr.map((unread) => `${unread.p}/${unread.kind === 'item' ? unread.t : ''}*=${unread.kind === 'item' ? unread.v : ''}`))).toEqual(failed);
	}).pipe(Effect.provide(Network.layerTest(reply)));
});
