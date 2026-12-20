import * as Arr from 'effect/Array';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Function from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Match from 'effect/Match';
import * as Num from 'effect/Number';
import * as Option from 'effect/Option';
import * as Rec from 'effect/Record';
import * as Result from 'effect/Result';
import * as Str from 'effect/String';
import { type GapKind, isItem, type ItemId } from '../contract.ts';
import { type Bits, builder, type BitWriter } from './bits.ts';
import { type Ancestry, chunk, type Fact, groupsOf, idOf, type ItemFact, type Known, keyOf, order, wd, where, yearOf } from './facts.ts';
import type { Failure, FailureReason } from './errors.ts';
import { API, Network, type Bound, type Reply } from './net.ts';
import * as decode from './responses.ts';
import { HIERARCHY, RECORD_PROPS } from './static.ts';
import { Pacer } from './wdqs.ts';
import { STATIC_WEIGHTS } from './weights.ts';

const DIRECT = 'http://www.wikidata.org/prop/direct/';
const WIKIPEDIA_API = 'https://en.wikipedia.org/w/api.php';
const RECORD = new Set(RECORD_PROPS);

/** How a column's value is reached from a row: one or two property steps, the first one first. */
export type Path =
	| { readonly _tag: 'out'; readonly p: string }
	| { readonly _tag: 'in'; readonly p: string }
	| { readonly _tag: 'out2'; readonly p: string; readonly q: string }
	| { readonly _tag: 'year'; readonly p: string };

export const pathProperties = (path: Path): Arr.NonEmptyReadonlyArray<string> => Match.value(path).pipe(
	Match.withReturnType<Arr.NonEmptyReadonlyArray<string>>(),
	Match.tagsExhaustive({
		out: ({ p }) => [p],
		in: ({ p }) => [p],
		out2: ({ p, q }) => [p, q],
		year: ({ p }) => [p]
	})
);

export type Candidate = Path & { readonly bits: number };
interface Shape {
	readonly find: (es: string, vs: string) => string;
	readonly steps: number;
	readonly back: number;
}

// Neither a P18 file URL nor a search thumbnail establishes reuse terms or authorship.
export interface Look { readonly label: string; readonly description: string }
export interface FoundLook extends Look { readonly named: boolean; readonly title: string | null; readonly fame: number }
export interface Hit extends Look { readonly id: ItemId }

export type Ancestors = ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>>;
type Value = string | number;
type Term = Bound<'v'>['v'];
const ENTITY = /^http:\/\/www\.wikidata\.org\/entity\/(Q[1-9]\d*)$/u;
const itemId = (term: Term): ItemId | undefined => {
	if (term.type !== 'uri') return undefined;
	const matched = ENTITY.exec(term.value)?.[1];
	return isItem(matched) ? matched : undefined;
};
function factValue(term: Term): Value | null {
	if (term.type === 'uri') return itemId(term) ?? null;
	if (term.datatype !== 'http://www.w3.org/2001/XMLSchema#dateTime') return null;
	return /^-?\d{4,}-\d\d-\d\dT/u.test(term.value) ? yearOf(term.value) : null;
}
/** The text after the last `mark`, or all of it when there is none. */
const afterLast = (text: string, mark: string): string => Option.match(Str.lastIndexOf(text, mark), {
	onNone: () => text,
	onSome: (at) => Str.slice(text, at + 1)
});

export interface Members { readonly members: ReadonlyArray<ReadonlyArray<ItemId>>; readonly fame: ReadonlyMap<string, number> }

/**
 * A part of what a read was asked for that no service answered, though asking again might bring it: `what` it is, the
 * things, values, facts or titles it is `of`, and the `reason` the read failed.
 */
export interface Gap { readonly what: GapKind; readonly of: ReadonlyArray<string>; readonly reason: FailureReason }
/** What a read brought, and what it could not bring. */
export interface Brought<T> { readonly got: T; readonly gaps: ReadonlyArray<Gap> }
export interface Tested { readonly bits: ReadonlyMap<Fact, Bits>; readonly span: ReadonlyMap<Fact, readonly [number, number]>; readonly failed: ReadonlyMap<Fact, FailureReason> }

export interface Condition { readonly p: string; readonly v: string }
export interface KeptList { readonly item: string; readonly label: string; readonly url: string | null; readonly kind: string; readonly conditions: ReadonlyArray<Condition> }
export interface Category { readonly title: string; readonly url: string; readonly members: ReadonlyArray<ItemId>; readonly unmatched?: number }

export interface ItemCell { readonly _tag: 'item'; readonly id: ItemId }
export interface YearCell { readonly _tag: 'year'; readonly year: number }
export type TypedCell = ItemCell | YearCell;
export interface TypedRow { readonly id: ItemId; readonly cells: ReadonlyArray<TypedCell | null> }
export interface Column { readonly kind: 'item' | 'year' | null; readonly candidates: ReadonlyArray<Candidate>; readonly constant: string | null }
export interface Filled { readonly value: string; readonly item: boolean; readonly holder: string; readonly property: string }
/** The kinds of detail a column can hold, by the name Wikibase gives each kind of property. */
const DETAIL_KINDS = { WikibaseItem: 'item', Time: 'date', Quantity: 'amount' } as const;
export type DetailKind = (typeof DETAIL_KINDS)[keyof typeof DETAIL_KINDS];
/** A property, how many of the things asked about have it, and the kind of detail it holds. */
export interface Common { readonly p: string; readonly n: number; readonly kind: DetailKind }

/** The parameters that ask for an answer's next page. */
type Continue = Readonly<Record<string, string>>;

// Wikipedia names a category that holds a set of things with a plural ("Films directed by Ridley Scott", "Moons of
// Jupiter") and a category about a subject with its name ("Cradle of civilization", "Ridley Scott", "Jupiter").
// Only the first kind is a list. The plural is the head noun: the words before a linking word such as "of" or "by".
const UNCOUNTED_PLURALS = new Set(['people', 'children', 'men', 'women', 'alumni', 'media', 'criteria', 'phenomena', 'fungi', 'cacti', 'mice',
	'geese', 'teeth', 'feet', 'personnel', 'clergy', 'cattle', 'fish', 'sheep', 'deer', 'aircraft', 'spacecraft', 'series', 'species', 'police']);
const HEAD_ENDS = /\s+(?:of|in|from|by|for|on|at|with|about|under|during|between|that|who|which|named|set|based|established|founded|built|located|played|written|directed|produced|released|published|composed|designed|discovered|awarded|executed|killed)\b/iu;
export function isSetCategory(title: string): boolean {
	const last = Function.pipe(title,
		Str.replace(/^Category:/u, ''),
		Str.replace(/\s*\([^)]*\)\s*$/u, ''),
		Str.split(HEAD_ENDS),
		Arr.headNonEmpty,
		Str.trim,
		Str.split(/\s+/u),
		Arr.lastNonEmpty,
		Str.toLowerCase,
		Str.replaceAll(/[^a-z]/gu, ''));
	return UNCOUNTED_PLURALS.has(last) || (Str.endsWith(last, 's') && !/(ss|us|is)$/u.test(last));
}

const wikipedia = (params: Readonly<Record<string, string>>): string => WIKIPEDIA_API + '?' + new URLSearchParams(params).toString();

const canFallback = (failure: FailureReason): boolean => Match.value(failure).pipe(
	Match.tagsExhaustive({
		TooSlow: () => true,
		Transport: () => true,
		Paused: () => false,
		InvalidAnswer: () => false
	})
);

function getOrInsert<K, V>(map: Readonly<Map<K, V>>, key: K, create: () => V): V {
	const existing = map.get(key);
	if (existing !== undefined) return existing;
	const value = create();
	map.set(key, value);
	return value;
}

const makeWikidata = Effect.gen(function*() {
	const client = yield* Network;
	const { api, get, sparql: select } = client;

	const things = Effect.fnUntraced(function*(ids: ReadonlyArray<string>): Effect.fn.Return<Map<string, Known>, Failure> {
		const out = new Map(Function.pipe(ids, Arr.map((id) => [id, { id, items: new Map<string, Set<string>>(), years: new Map<string, Array<number>>() }] as const)));
		const parts = yield* Effect.forEach(chunk([...new Set(ids)], 20), (group) => select(`SELECT ?x ?p ?v WHERE { VALUES ?x { ${wd(group)} } ?x ?p ?v . FILTER(STRSTARTS(STR(?p), "http://www.wikidata.org/prop/direct/")) }`, ['x', 'p', 'v']), { concurrency: 'unbounded' });
		for (const r of Arr.flatten(parts)) {
			const thing = out.get(idOf(r.x.value));
			if (thing === undefined) continue;
			const p = idOf(r.p.value);
			const v = factValue(r.v);
			if (RECORD.has(p)) continue;
			if (typeof v === 'string') getOrInsert(thing.items, p, () => new Set()).add(v);
			else if (v !== null) getOrInsert(thing.years, p, () => []).push(v);
		}
		return out;
	});

	/** The look of every id whose read was answered: the query gives a row for each id it is asked. The ids whose read failed are its gaps. */
	const looks = Effect.fnUntraced(function*(ids: ReadonlyArray<string>): Effect.fn.Return<Brought<ReadonlyMap<string, FoundLook>>> {
		const out = new Map<string, FoundLook>();
		const gaps: Array<Gap> = [];
		// Column names don't need the sitelink counts used to rank examples.
		if (Function.pipe(ids, Arr.every((id) => Str.startsWith(id, 'P')))) {
			for (const group of chunk([...new Set(ids)].sort(), 50)) {
				const params = new URLSearchParams({ action: 'wbgetentities', ids: Arr.join(group, '|'), props: 'labels', languages: 'en|mul', format: 'json', formatversion: '2', origin: '*', maxlag: '5' });
				const result = yield* Effect.result(get(`${API}?${params.toString()}`, decode.propertyNames));
				if (Result.isFailure(result)) {
					gaps.push({ what: 'looks', of: group, reason: result.failure });
					continue;
				}
				for (const [id, { labels }] of Rec.toEntries(result.success.entities)) {
					const label = labels.en?.value ?? labels.mul?.value ?? '';
					out.set(id, { label, named: label !== '', description: '', title: null, fame: 0 });
				}
			}
			return { got: out, gaps };
		}
		yield* Effect.forEach(chunk([...new Set(ids)].sort(), 300), Effect.fnUntraced(function*(group) {
			const found = yield* select(`SELECT ?x (SAMPLE(?en) AS ?english) (SAMPLE(?mul) AS ?every) (SAMPLE(?title) AS ?article) (SAMPLE(?d) AS ?about) (SAMPLE(?n) AS ?editions) WHERE { VALUES ?x { ${wd(group)} } OPTIONAL { ?x rdfs:label ?en . FILTER(LANG(?en) = "en") } OPTIONAL { ?x rdfs:label ?mul . FILTER(LANG(?mul) = "mul") } OPTIONAL { ?page schema:about ?x ; schema:isPartOf <https://en.wikipedia.org/> ; schema:name ?title . } OPTIONAL { ?x schema:description ?d . FILTER(LANG(?d) = "en") } OPTIONAL { ?x wikibase:sitelinks ?n } } GROUP BY ?x LIMIT 2000`, ['x'], 20000).pipe(Effect.result);
			if (Result.isFailure(found)) {
				gaps.push({ what: 'looks', of: group, reason: found.failure });
				return;
			}
			for (const r of found.success) {
				const id = idOf(r.x.value);
				const label = r.english?.value ?? r.every?.value ?? r.article?.value ?? null;
				out.set(id, { label: label ?? '', description: r.about?.value ?? '', named: label !== null && label !== '', title: r.article?.value ?? null, fame: Number(r.editions?.value ?? 0) });
			}
		}), { concurrency: 'unbounded' });
		return { got: out, gaps };
	});

	const ancestorsOf = Effect.fnUntraced(function*(values: ReadonlyArray<string>): Effect.fn.Return<Brought<Ancestors>> {
		const props = HIERARCHY;
		const out = new Map(Function.pipe(props, Arr.map((t) => [t, new Map<string, Set<string>>()] as const)));
		const gaps: Array<Gap> = [];
		yield* Effect.forEach(chunk([...values], 300), Effect.fnUntraced(function*(group) {
			// Which hierarchies the values have only narrows the reads below. When discovery times out or fails in transport, every hierarchy is read.
			const discovered = yield* Effect.result(select(`SELECT DISTINCT ?t WHERE { VALUES ?v { ${wd(group)} } VALUES ?t { ${Function.pipe(props, Arr.map((t) => 'wdt:' + t), Arr.join(' '))} } ?v ?t ?o }`, ['t'], 10000, true));
			let present: ReadonlyArray<string>;
			if (Result.isFailure(discovered)) {
				if (!canFallback(discovered.failure)) {
					gaps.push({ what: 'ancestors', of: group, reason: discovered.failure });
					return;
				}
				present = props;
			} else {
				present = Function.pipe(discovered.success, Arr.map((r) => idOf(r.t.value)));
			}
			yield* Effect.forEach(present, Effect.fnUntraced(function*(t) {
				const found = yield* Effect.result(select(`SELECT ?v ?a WHERE { VALUES ?v { ${wd(group)} } ?v wdt:${t}+ ?a }`, ['v', 'a'], 15000, true));
				if (Result.isFailure(found)) {
					gaps.push({ what: 'ancestors', of: [t, ...group], reason: found.failure });
					return;
				}
				for (const r of found.success) {
					const m = out.get(t);
					if (m === undefined) continue;
					getOrInsert(m, idOf(r.v.value), () => new Set()).add(idOf(r.a.value));
				}
			}), { concurrency: 'unbounded' });
		}), { concurrency: 'unbounded' });
		return { got: out, gaps };
	});

	const ancestorsAll = Effect.fnUntraced(function*(values: ReadonlyArray<string>, limitMs: number = 8000): Effect.fn.Return<Brought<Ancestors>> {
		const props = HIERARCHY;
		if (values.length === 0) return { got: new Map(), gaps: [] };
		const out = new Map(Function.pipe(props, Arr.map((t) => [t, new Map<string, Set<string>>()] as const)));
		const unions = Function.pipe(props, Arr.map((t) => `{ ?v wdt:${t}+ ?a . BIND("${t}" AS ?t) }`), Arr.join(' UNION '));
		const parts = yield* Effect.forEach(chunk([...values].sort(), 300), (group) => select(`SELECT ?v ?t ?a WHERE { VALUES ?v { ${wd(group)} } ${unions} } LIMIT 100000`, ['v', 't', 'a'], limitMs, true), { concurrency: 'unbounded' }).pipe(Effect.result);
		// One query for every hierarchy can run out of time. Asking hierarchy by hierarchy is the alternative, and it names its own gaps.
		if (Result.isFailure(parts)) {
			if (canFallback(parts.failure)) return yield* ancestorsOf(values);
			return { got: out, gaps: [{ what: 'ancestors', of: [...values], reason: parts.failure }] };
		}
		for (const r of Arr.flatten(parts.success)) {
			const m = out.get(r.t.value);
			if (m !== undefined) getOrInsert(m, idOf(r.v.value), () => new Set()).add(idOf(r.a.value));
		}
		return { got: out, gaps: [] };
	});

	/**
	 * How many things have each fact, counted only up to cap + 1, so no count costs more than reading cap + 1 rows.
	 * Only the facts `direct` accepts are counted, by their direct statement. A count above cap, one that failed, and
	 * every other fact come back as Infinity. All facts in a few queries.
	 */
	const cappedCounts = Effect.fnUntraced(function*(facts: ReadonlyArray<Fact>, cap: number, direct: (f: ItemFact) => boolean): Effect.fn.Return<Brought<Map<Fact, number>>> {
		const out = new Map(Function.pipe(facts, Arr.map((f): [Fact, number] => [f, Infinity])));
		const gaps: Array<Gap> = [];
		const quick = Function.pipe(facts, Arr.filter((f): f is ItemFact => f._tag === 'item' && direct(f)));
		yield* Effect.forEach(chunk(quick, 60), Effect.fnUntraced(function*(group) {
			const branches = Function.pipe(group, Arr.map((f, i) => `{ { SELECT (COUNT(*) AS ?n) WHERE { { SELECT ?x WHERE { ?x wdt:${f.p} wd:${f.v} . } LIMIT ${cap + 1} } } } BIND(${i} AS ?f) }`), Arr.join(' UNION '));
			const r = yield* Effect.result(select(`SELECT ?f ?n WHERE { ${branches} }`, ['f', 'n'], 3500, true));
			if (Result.isFailure(r)) {
				gaps.push({ what: 'counts', of: Function.pipe(group, Arr.map((x) => keyOf(x))), reason: r.failure });
				return;
			}
			for (const row of r.success) {
				const n = Number(row.n.value);
				const fact = group[Number(row.f.value)];
				if (fact !== undefined) out.set(fact, n > cap ? Infinity : n);
			}
		}), { concurrency: 'unbounded' });
		return { got: out, gaps };
	});

	const membersOf = (facts: ReadonlyArray<Fact>, cap: number, limitMs: number = 30000) =>
		select(`SELECT DISTINCT ?x WHERE {\n${where(facts)}\n} LIMIT ${cap}`, ['x'], limitMs).pipe(
			Effect.map((rows) => Function.pipe(rows, Arr.map((row) => idOf(row.x.value)), Arr.filter((id): id is ItemId => isItem(id))))
		);

	/** The members of each set of facts, up to cap, asked for several sets at once and then set by set when that fails. */
	const membersMany = Effect.fnUntraced(function*(sets: ReadonlyArray<ReadonlyArray<Fact>>, cap: number): Effect.fn.Return<Brought<Members>> {
		const members = Function.pipe(sets, Arr.map((): Array<ItemId> => []));
		const fame = new Map<string, number>();
		const gaps: Array<Gap> = [];
		yield* Effect.forEach(chunk(Function.pipe(sets, Arr.map((facts, i) => ({ facts, i }))), 8), Effect.fnUntraced(function*(group) {
			const branches = Function.pipe(group, Arr.map(({ facts, i }) => `{ { SELECT ?x WHERE { ${where(facts)} } LIMIT ${cap} } BIND(${i} AS ?f) }`), Arr.join(' UNION '));
			const r = yield* Effect.result(select(`SELECT ?f ?x ?n WHERE { ${branches} OPTIONAL { ?x wikibase:sitelinks ?n } }`, ['f', 'x'], 20000));
			if (Result.isFailure(r)) {
				if (!canFallback(r.failure)) {
					for (const { facts } of group) gaps.push({ what: 'members', of: Function.pipe(facts, Arr.map((x) => keyOf(x))), reason: r.failure });
					return;
				}
				yield* Effect.forEach(group, ({ facts, i }) => membersOf(facts, cap).pipe(Effect.match({
					onFailure: (reason) => { gaps.push({ what: 'members', of: Function.pipe(facts, Arr.map((x) => keyOf(x))), reason }); },
					onSuccess: (m) => { members[i] = m; }
				})), { concurrency: 'unbounded' });
				return;
			}
			for (const row of r.success) {
				const id = idOf(row.x.value);
				if (!isItem(id)) continue;
				members[Number(row.f.value)]?.push(id);
				if (row.n !== undefined) fame.set(id, Number(row.n.value));
			}
		}), { concurrency: 'unbounded' });
		return { got: { members, fame }, gaps };
	});

	const testFromThings = Effect.fnUntraced(function*(facts: ReadonlyArray<Fact>, ids: ReadonlyArray<ItemId>, at: ReadonlyMap<ItemId, number>, known: Ancestry = new Map(), size: number = ids.length): Effect.fn.Return<Tested> {
		const writers = new Map(Function.pipe(facts, Arr.map((f): [Fact, BitWriter] => [f, builder(size)])));
		const finishBits = () => new Map(Arr.getSomes(Function.pipe([...writers], Arr.map(([f, w]) => failed.has(f) ? Option.none() : Option.some([f, w.bits()] as const)))));
		const span = new Map<Fact, readonly [number, number]>();
		const failed = new Map<Fact, Failure>();
		if (facts.length === 0) return { bits: finishBits(), span, failed };
		const props = [...new Set(Function.pipe(facts, Arr.map((f) => f.p)))].sort();
		const held = new Map<string, Map<ItemId, Array<Value>>>();
		const asked = Function.pipe(props, Arr.map((p) => 'wdt:' + p), Arr.join(' '));
		const parts = yield* Effect.forEach(chunk(ids, 800), (part) => select(`SELECT ?x ?p ?v WHERE { VALUES ?x { ${wd(part)} } VALUES ?p { ${asked} } ?x ?p ?v . } LIMIT 300000`, ['x', 'p', 'v'], 20000), { concurrency: 'unbounded' }).pipe(Effect.result);
		if (Result.isFailure(parts)) {
			for (const f of facts) failed.set(f, parts.failure);
			return { bits: finishBits(), span, failed };
		}
		for (const r of Arr.flatten(parts.success)) {
			const p = idOf(r.p.value);
			const x = idOf(r.x.value);
			if (!isItem(x)) continue;
			const m = getOrInsert(held, p, () => new Map<ItemId, Array<Value>>());
			const v = factValue(r.v);
			if (v !== null) getOrInsert(m, x, () => []).push(v);
		}
		const valuesOf = (p: string): ReadonlyArray<Value> => Arr.flatten([...(held.get(p) ?? new Map<ItemId, Array<Value>>()).values()]);
		const under = new Map<string, Map<string, Set<string>>>();
		const byHierarchy = new Map<string, Set<string>>();
		for (const f of facts) if (f._tag === 'item' && f.t !== '') getOrInsert(byHierarchy, f.t, () => new Set()).add(f.v);
		for (const [t, wanted] of byHierarchy) {
			const m = new Map<string, Set<string>>();
			under.set(t, m);
			const values = new Set(Function.pipe(facts, Arr.flatMap((f) => f._tag === 'item' && f.t === t ? Function.pipe(valuesOf(f.p), Arr.filter((v): v is string => typeof v === 'string')) : [])));
			for (const v of values) {
				const a = known.get(t)?.get(v);
				if (a !== undefined) m.set(v, new Set(Function.pipe([...a], Arr.filter((x) => wanted.has(x)))));
			}
		}
		for (const f of facts) {
			if (failed.has(f)) continue;
			const m = held.get(f.p) ?? new Map<ItemId, Array<Value>>();
			const b = writers.get(f);
			if (b === undefined) continue;
			Match.valueTags(f, {
				item: (item) => {
					const above: ReadonlyMap<Value, ReadonlySet<string>> = under.get(item.t) ?? new Map();
					for (const [x, vs] of m) {
						const position = at.get(x);
						if (position !== undefined && Function.pipe(vs, Arr.some((v) => v === item.v || above.get(v)?.has(item.v) === true))) b.set(position);
					}
				},
				year: (year) => {
					let lo = year.lo;
					let hi = year.hi;
					for (const [x, y] of Function.pipe([...m], Arr.flatMap(([x, vs]) => Function.pipe(vs, Arr.map((v) => [x, v] as const))))) {
						if (typeof y !== 'number') continue;
						lo = Math.min(lo, y);
						hi = Math.max(hi, y);
						const position = at.get(x);
						if (position !== undefined && Num.between(y, { minimum: year.lo, maximum: year.hi })) b.set(position);
					}
					span.set(year, [lo, hi]);
				}
			});
		}
		return { bits: finishBits(), span, failed };
	});

	const test = Effect.fnUntraced(function*(facts: ReadonlyArray<Fact>, ids: ReadonlyArray<ItemId>, at: ReadonlyMap<ItemId, number>, size: number = ids.length): Effect.fn.Return<Tested> {
		const writers = new Map(Function.pipe(facts, Arr.map((f): [Fact, BitWriter] => [f, builder(size)])));
		const span = new Map<Fact, readonly [number, number]>();
		const failed = new Map<Fact, Failure>();
		const reads = Function.pipe(groupsOf(facts), Arr.flatMap((group) => Function.pipe(chunk(ids, 3000), Arr.map((part) => ({ group, part })))));
		yield* Effect.forEach(reads, ({ group, part }) => Match.value(group).pipe(
			Match.tagsExhaustive({
				items: ({ p, t, facts: items }) => Effect.gen(function*() {
					const byValue = new Map(Arr.getSomes(Function.pipe(items, Arr.map((f) => Option.map(Option.fromUndefinedOr(writers.get(f)), (w) => [f.v, w] as const)))));
					const wanted = wd(Function.pipe(items, Arr.map((f) => f.v)));
					// The endpoint sometimes plans this from the wrong end and runs out of time. Asking for the things' values
					// first, and then which of those values lie under the wanted ones, is always quick.
					const stepwise = Effect.gen(function*() {
						const held = yield* select(`SELECT ?x ?m WHERE { VALUES ?x { ${wd(part)} } ?x wdt:${p} ?m }`, ['x', 'm'], 20000);
						const values = [...new Set(Function.pipe(held, Arr.map((r) => idOf(r.m.value)), Arr.filter((m) => isItem(m))))].sort();
						const under = new Map<string, Array<Bound<'a'>['a']>>();
						const within = Function.pipe(items, Arr.map((f) => 'wd:' + f.v), Arr.join(', '));
						const parts = yield* Effect.forEach(chunk(values, 500), (some) => select(`SELECT ?m ?a WHERE { VALUES ?m { ${wd(some)} } ?m wdt:${t}* ?a . FILTER(?a IN (${within})) }`, ['m', 'a'], 20000), { concurrency: 'unbounded' });
						for (const row of Arr.flatten(parts)) getOrInsert(under, idOf(row.m.value), () => []).push(row.a);
						return Function.pipe(held, Arr.flatMap((r) => Function.pipe(under.get(idOf(r.m.value)) ?? [], Arr.map((a) => ({ x: r.x, a })))));
					});
					const found = yield* select(`SELECT DISTINCT ?x ?a WHERE { VALUES ?x { ${wd(part)} } VALUES ?a { ${wanted} } ?x wdt:${p}/wdt:${t}* ?a }`, ['x', 'a'], 2500, true).pipe(
						Effect.catchTag('TooSlow', () => stepwise),
						Effect.result
					);
					// Any other failure, or a failed stepwise read, leaves these facts unread: `space.ts` reports them as a `facts` gap.
					if (Result.isFailure(found)) {
						for (const f of items) if (!failed.has(f)) failed.set(f, found.failure);
						return;
					}
					for (const r of found.success) {
						const target = byValue.get(idOf(r.a.value));
						const x = idOf(r.x.value);
						const position = isItem(x) ? at.get(x) : undefined;
						if (target !== undefined && position !== undefined) target.set(position);
					}
				}),
				year: ({ fact }) => Effect.gen(function*() {
					const r = yield* Effect.result(select(`SELECT ?x ?d WHERE { VALUES ?x { ${wd(part)} } ?x wdt:${fact.p} ?d }`, ['x', 'd']));
					if (Result.isFailure(r)) {
						if (!failed.has(fact)) failed.set(fact, r.failure);
						return;
					}
					let [lo, hi] = span.get(fact) ?? [fact.lo, fact.hi];
					const target = writers.get(fact);
					for (const row of r.success) {
						const y = factValue(row.d);
						if (typeof y !== 'number') continue;
						lo = Math.min(lo, y);
						hi = Math.max(hi, y);
						const x = idOf(row.x.value);
						const position = isItem(x) ? at.get(x) : undefined;
						if (target !== undefined && position !== undefined && Num.between(y, { minimum: fact.lo, maximum: fact.hi })) target.set(position);
					}
					span.set(fact, [lo, hi]);
				})
			})
		), { concurrency: 'unbounded' });
		const bits = new Map(Arr.getSomes(Function.pipe([...writers], Arr.map(([f, w]) => failed.has(f) ? Option.none() : Option.some([f, w.bits()] as const)))));
		return { bits, span, failed };
	});

	const fameOf = Effect.fnUntraced(function*(ids: ReadonlyArray<string>): Effect.fn.Return<Brought<Map<string, number>>> {
		const out = new Map<string, number>();
		const gaps: Array<Gap> = [];
		const groups = chunk(ids, 3000);
		const results = yield* Effect.all(Function.pipe(groups, Arr.map((part) =>
			client.sparql(`SELECT ?x ?n WHERE { VALUES ?x { ${wd(part)} } ?x wikibase:sitelinks ?n }`, ['x', 'n']))), { mode: 'result', concurrency: 'unbounded' });
		for (const [group, result] of Arr.zip(groups, results)) {
			Match.valueTags(result, {
				Failure: ({ failure }) => { gaps.push({ what: 'fame', of: group, reason: failure }); },
				Success: ({ success }) => {
					for (const r of success) out.set(idOf(r.x.value), Number(r.n.value));
				}
			});
		}
		return { got: out, gaps };
	});

	// Wikipedia's list articles state what they list ("is a list of" a class, P360) and its category items state what
	// they contain ("category contains", P4224), each with qualifiers for the conditions, e.g. "Category:Films directed
	// by Ridley Scott" contains films with director Ridley Scott. These rules are lists that people made.
	const keptLists = Effect.fnUntraced(function*(pairs: ReadonlyArray<Condition>): Effect.fn.Return<Brought<ReadonlyArray<KeptList>>> {
		const out = new Map<string, { readonly item: string; readonly label: string; readonly url: string | null; readonly kind: string; readonly conditions: Array<Condition> }>();
		const gaps: Array<Gap> = [];
		yield* Effect.forEach(chunk(pairs, 30), Effect.fnUntraced(function*(group) {
			const found = yield* select(`SELECT ?item ?st ?kind ?q ?w ?l ?page WHERE { VALUES (?pq ?v) { ${Function.pipe(group, Arr.map(({ p, v }) => `(pq:${p} wd:${v})`), Arr.join(' '))} } ?st ?pq ?v . { ?item p:P4224 ?st . ?st ps:P4224 ?kind } UNION { ?item p:P360 ?st . ?st ps:P360 ?kind } ?st ?qq ?w . ?q wikibase:qualifier ?qq . OPTIONAL { ?item rdfs:label ?l . FILTER(LANG(?l) = "en") } OPTIONAL { ?page schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> } } LIMIT 50000`, ['item', 'st', 'kind', 'q', 'w'], 8000, true).pipe(Effect.result);
			if (Result.isFailure(found)) {
				gaps.push({ what: 'rules', of: Function.pipe(group, Arr.map(({ p, v }) => p + '=' + v)), reason: found.failure });
				return;
			}
			for (const r of found.success) {
				const rule = getOrInsert(out, r.st.value, () => ({ item: idOf(r.item.value), label: r.l?.value ?? '', url: r.page?.value ?? null, kind: idOf(r.kind.value), conditions: [] }));
				const p = idOf(r.q.value);
				const v = itemId(r.w);
				if (v !== undefined && !Function.pipe(rule.conditions, Arr.some((c) => c.p === p && c.v === v))) rule.conditions.push({ p, v });
			}
		}), { concurrency: 'unbounded' });
		return { got: Function.pipe([...out.values()], Arr.filter((r) => isItem(r.kind) && r.conditions.length > 0)), gaps };
	});

	/** @param most categories with more articles are skipped */
	const sharedCategories = Effect.fnUntraced(function*(ids: ReadonlyArray<ItemId>, most: number, titles: ReadonlyMap<string, string>): Effect.fn.Return<Brought<Array<Category>>> {
		if (!Num.between(ids.length, { minimum: 2, maximum: titles.size })) return { got: [], gaps: [] };
		const per = new Map<string, Set<string>>();
		const gaps: Array<Gap> = [];
		let next: Continue = {};
		for (let page = 0; page < 5; page++) {
			const j = yield* get(wikipedia({ action: 'query', format: 'json', formatversion: '2', origin: '*', prop: 'categories', clshow: '!hidden', cllimit: 'max', titles: Arr.join([...titles.values()], '|'), ...next }), decode.categories).pipe(Effect.result);
			if (Result.isFailure(j)) return { got: [], gaps: [{ what: 'categories', of: [...titles.values()], reason: j.failure }] };
			for (const pg of j.success.query?.pages ?? []) for (const c of pg.categories ?? []) getOrInsert(per, pg.title, () => new Set()).add(c.title);
			if (j.success.continue === undefined) break;
			next = j.success.continue;
		}
		const sets = Function.pipe([...titles.values()], Arr.map((t) => per.get(t) ?? new Set<string>()));
		const shared = Function.pipe([...(sets[0] ?? [])], Arr.filter((c) => Function.pipe(sets, Arr.every((set) => set.has(c))) && isSetCategory(c))).sort();
		// A category holds its own main article ("Galilean moons" in Category:Galilean moons) and often a list article
		// ("List of moons of Jupiter"). Neither is a member of the list the category names, so both stay out.
		const name = (title: string) => Function.pipe(title, Str.replace(/^Category:/u, ''), Str.toLowerCase);
		// The main article can be the singular of the category's name: "Big cat" in Category:Big cats.
		const forms = (title: string) => {
			const n = name(title);
			return [n, Str.replace(n, /es$/u, ''), Str.replace(n, /s$/u, '')];
		};
		const member = (pageTitle: string, categoryTitle: string) => !forms(categoryTitle).includes(Str.toLowerCase(pageTitle)) && !/^lists? of /iu.test(pageTitle);
		const out = yield* Effect.forEach(Arr.take(shared, 8), Effect.fnUntraced(function*(title) {
			const members = new Set<ItemId>();
			const unmatched = new Set<string>();
			const last = Math.ceil(most / 500);
			let more: Continue = {};
			for (let page = 0; page < last + 1; page++) {
				const j = yield* get(wikipedia({ action: 'query', format: 'json', formatversion: '2', origin: '*', generator: 'categorymembers', gcmtitle: title, gcmnamespace: '0', gcmlimit: 'max', prop: 'pageprops', ppprop: 'wikibase_item', ...more }), decode.categoryMembers).pipe(Effect.result);
				if (Result.isFailure(j)) {
					gaps.push({ what: 'categories', of: [title], reason: j.failure });
					return null;
				}
				for (const pg of j.success.query?.pages ?? []) {
					if (!member(pg.title, title)) continue;
					const id = pg.pageprops?.wikibase_item;
					if (isItem(id)) members.add(id);
					else unmatched.add(pg.title);
				}
				if (j.success.continue === undefined) break;
				if (members.size > most || page === last) return null;
				more = j.success.continue;
			}
			if (members.size > most || !Function.pipe(ids, Arr.every((id) => members.has(id)))) return null;
			return { title, url: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(Str.replaceAll(title, ' ', '_')), members: [...members].sort(), unmatched: unmatched.size };
		}), { concurrency: 'unbounded' });
		return { got: Arr.take(Function.pipe(out, Arr.filter((x) => x !== null)).sort((a, b) => a.members.length - b.members.length), 4), gaps };
	});

	// English Wikipedia's prefix search ranks by how much people read each article, so it answers which "Alien" a person
	// most likely means. Wikidata's own search fills in things with no English article. Disambiguation pages are left out.
	const searchNames = Effect.fnUntraced(function*(text: string, limit: number = 8, withWikipedia: boolean = true): Effect.fn.Return<Array<Hit>, Failure> {
		const find = client.search;
		// Both services are asked. When either cannot answer, the search fails, so a partial list never passes for a complete one.
		const [wiki, data] = yield* Effect.all([
			withWikipedia ? find(wikipedia({ action: 'query', format: 'json', formatversion: '2', origin: '*', generator: 'prefixsearch', gpssearch: text, gpslimit: String(limit), redirects: '1', prop: 'pageprops', ppprop: 'wikibase_item|disambiguation' }), decode.pageSearch) : Effect.undefined,
			api({ action: 'wbsearchentities', search: text, language: 'en', uselang: 'en', type: 'item', limit: String(limit) }, decode.entitySearch),
		], { concurrency: 'unbounded' });
		const out: Array<Hit> = [];
		const pages = [...(wiki?.query?.pages ?? [])].sort((a, b) => a.index - b.index);
		// When the exact name is a disambiguation page, as "Io" and "Mercury" are, prefix search ranks only by reading
		// and leaves out the meanings named exactly that: "Io" brings iOS and Iowa but not the moon. Full-text search
		// ranks "Io (moon)" and "Io (mythology)" near the top, so those meanings lead the list.
		const bare = (title: string) => Function.pipe(title, Str.replace(/\s*\([^)]*\)$/u, ''), Str.trim, Str.toLowerCase);
		const wanted = Function.pipe(text, Str.trim, Str.toLowerCase);
		if (withWikipedia && Function.pipe(pages, Arr.some((page) => page.pageprops?.disambiguation !== undefined && Str.toLowerCase(page.title) === wanted))) {
			const found = yield* find(wikipedia({ action: 'query', format: 'json', formatversion: '2', origin: '*', generator: 'search', gsrsearch: text, gsrlimit: String(limit), redirects: '1', prop: 'pageprops', ppprop: 'wikibase_item|disambiguation' }), decode.pageSearch);
			const meanings = Function.pipe([...(found.query?.pages ?? [])].sort((a, b) => a.index - b.index), Arr.filter((page) => bare(page.title) === wanted));
			pages.unshift(...meanings);
		}
		const entities = data.search;
		const descriptions = new Map(Function.pipe(entities, Arr.map((s) => [s.id, Str.trim(s.description ?? s.display?.description?.value ?? '')] as const)));
		for (const page of pages) {
			const id = page.pageprops?.wikibase_item;
			if (!isItem(id) || page.pageprops?.disambiguation !== undefined || Function.pipe(out, Arr.some((x) => x.id === id))) continue;
			out.push({ id, label: page.title, description: descriptions.get(id) ?? '' });
		}
		for (const s of entities) {
			const description = descriptions.get(s.id) ?? '';
			if (!isItem(s.id) || Function.pipe(out, Arr.some((x) => x.id === s.id)) || /disambiguation page/iu.test(description)) continue;
			out.push({ id: s.id, label: s.label ?? s.display?.label?.value ?? s.id, description });
		}
		return Arr.take(out, limit + 2);
	});

	const direct = (v: string) => `STRSTARTS(STR(${v}), "${DIRECT}")`;
	const shapes: Readonly<Record<Path['_tag'], Shape>> = {
		out: { find: (es, vs) => `SELECT ?e ?p ?v WHERE { VALUES ?e { ${es} } VALUES ?v { ${vs} } ?e ?p ?v . FILTER(${direct('?p')}) }`, steps: 1, back: 0 },
		in: { find: (es, vs) => `SELECT ?e ?p ?v WHERE { VALUES ?e { ${es} } VALUES ?v { ${vs} } ?v ?p ?e . FILTER(${direct('?p')}) }`, steps: 1, back: 1 },
		out2: { find: (es, vs) => `SELECT ?e ?p ?q ?v WHERE { VALUES ?e { ${es} } VALUES ?v { ${vs} } ?e ?p ?m . ?m ?q ?v . FILTER(${direct('?p')} && ${direct('?q')}) }`, steps: 2, back: 0 },
		year: { find: (es, ys) => `SELECT ?e ?p ?v WHERE { VALUES ?e { ${es} } ?e ?p ?d . FILTER(${direct('?p')} && DATATYPE(?d) = <http://www.w3.org/2001/XMLSchema#dateTime>) BIND(YEAR(?d) AS ?v) FILTER(?v IN (${ys})) }`, steps: 1, back: 0 },
	};
	const hop = (path: Path, x = '?x', v = '?v'): string => Match.value(path).pipe(
		Match.tagsExhaustive({
			out: ({ p }) => `${x} wdt:${p} ${v} .`,
			in: ({ p }) => `${v} wdt:${p} ${x} .`,
			out2: ({ p, q }) => `${x} wdt:${p}/wdt:${q} ${v} .`,
			year: ({ p }) => `${x} wdt:${p} ${v}date . BIND(YEAR(${v}date) AS ${v})`
		})
	);
	const use = (c: Candidate) => Option.getOrElse(Rec.get(STATIC_WEIGHTS, Arr.lastNonEmpty(pathProperties(c))), () => 0);
	const age = (c: Candidate) => Function.pipe(pathProperties(c), Arr.reduce(0, (sum, p) => sum + Number(Str.slice(p, 1))));
	const buildPath = (shape: Path['_tag'], r: Bound<'e' | 'p' | 'v'>): Option.Option<Path> => {
		const p = idOf(r.p.value);
		return Match.value(shape).pipe(
			Match.when('out', (): Option.Option<Path> => Option.some({ _tag: 'out', p })),
			Match.when('in', (): Option.Option<Path> => Option.some({ _tag: 'in', p })),
			Match.when('year', (): Option.Option<Path> => Option.some({ _tag: 'year', p })),
			Match.when('out2', (): Option.Option<Path> => r.q === undefined ? Option.none() : Option.some({ _tag: 'out2', p, q: idOf(r.q.value) })),
			Match.exhaustive
		);
	};

	/**
	 * For each typed column, the paths that hold in every row that has a cell there, cheapest first. A path costs the
	 * naming of each step among the properties the rows have, one more bit for a backward step, and log2 of the number
	 * of values the path gives in each row.
	 */
	const columns = Effect.fnUntraced(function*(rows: ReadonlyArray<TypedRow>): Effect.fn.Return<Array<Column>, Failure> {
		const width = Function.pipe(rows, Arr.reduce(0, (most, r) => Math.max(most, r.cells.length)));
		if (width === 0) return [];
		const words = yield* select(`SELECT (COUNT(DISTINCT ?p) AS ?n) WHERE { VALUES ?e { ${wd(Function.pipe(rows, Arr.map((r) => r.id)))} } ?e ?p ?o . FILTER(STRSTARTS(STR(?p), "${DIRECT}")) }`, ['n']);
		const vocabulary = Number(words[0]?.n.value ?? 100);
		return yield* Effect.forEach(Arr.range(0, width - 1), Effect.fnUntraced(function*(j): Effect.fn.Return<Column, Failure> {
			const filled = Function.pipe(rows, Arr.flatMap((r) => {
				const cell = r.cells[j];
				return cell === undefined || cell === null ? [] : [{ id: r.id, cell }];
			}));
			const [first] = filled;
			if (first === undefined) return { kind: null, candidates: [], constant: null };
			const kind = first.cell._tag;
			const same = Function.pipe(
				filled,
				Arr.filter((r) => r.cell._tag === kind),
				Arr.map(({ id, cell }) => ({
					id,
					value: Match.value(cell).pipe(Match.tagsExhaustive({
						item: (item) => item.id,
						year: (year) => String(year.year)
					}))
				}))
			);
			const values = Function.pipe(same, Arr.map((r) => r.value));
			const matches: Array<Path> = [];
			const wanted = new Set(Function.pipe(same, Arr.map((r) => r.id + ' ' + r.value)));
			const distinct = [...new Set(values)];
			const es = wd(Function.pipe(same, Arr.map((r) => r.id)));
			const vs = kind === 'item' ? wd(distinct) : Arr.join(distinct, ', ');
			const paths: ReadonlyArray<Path['_tag']> = kind === 'item' ? ['out', 'in', 'out2'] : ['year'];
			yield* Effect.forEach(paths, Effect.fnUntraced(function*(shape) {
				const seen = new Map<string, { readonly path: Path; readonly rows: Set<string> }>();
				const found = yield* select(shapes[shape].find(es, vs), ['e', 'p', 'v'], 20000);
				for (const r of found) {
					if ((kind === 'item') !== (r.v.type === 'uri') || !wanted.has(idOf(r.e.value) + ' ' + idOf(r.v.value))) continue;
					const built = buildPath(shape, r);
					if (Option.isNone(built)) continue;
					const path = built.value;
					const k = Arr.join(pathProperties(path), '/');
					getOrInsert(seen, k, () => ({ path, rows: new Set() })).rows.add(idOf(r.e.value));
				}
				for (const { path, rows: held } of seen.values()) if (held.size === same.length) matches.push(path);
			}), { concurrency: 'unbounded' });
			const candidates = yield* Effect.forEach(matches, Effect.fnUntraced(function*(c): Effect.fn.Return<Candidate, Failure> {
				const fan = yield* select(`SELECT ?x (COUNT(DISTINCT ?v) AS ?n) WHERE { VALUES ?x { ${wd(Function.pipe(same, Arr.map((r) => r.id)))} } ${hop(c)} } GROUP BY ?x`, ['n'], 20000);
				const bits = shapes[c._tag].steps * Math.log2(Math.max(2, vocabulary)) + shapes[c._tag].back + Function.pipe(fan, Arr.reduce(0, (sum, r) => sum + Math.log2(Math.max(1, Number(r.n.value)))));
				return { ...c, bits };
			}), { concurrency: 'unbounded' });
			candidates.sort((a, b) => a.bits - b.bits || use(b) - use(a) || age(a) - age(b) || order(Arr.join(pathProperties(a), '/'), Arr.join(pathProperties(b), '/')));
			const constant = kind === 'item' && same.length > 1 && distinct.length === 1 ? distinct[0] ?? null : null;
			return { kind, candidates, constant };
		}), { concurrency: 'unbounded' });
	});

	/**
	 * The cells of one column for many things: id -> values, each with the item that holds the statement, so every value
	 * can link to its source. A thing with no value has no cells. When a part cannot be read, the fill fails, so an
	 * outage is told as one and never shown as a blank cell.
	 */
	const fill = Effect.fnUntraced(function*(ids: ReadonlyArray<string>, path: Path): Effect.fn.Return<Map<string, Array<Filled>>, Failure> {
		const out = new Map<string, Array<Filled>>();
		const property = Arr.lastNonEmpty(pathProperties(path));
		const holderOf = (x: string, v: string, m: string) => Match.value(path).pipe(
			Match.tagsExhaustive({
				in: () => v,
				out2: () => m,
				out: () => x,
				year: () => x
			})
		);
		const read = (part: ReadonlyArray<string>) => Match.value(path).pipe(
			Match.tagsExhaustive({
				out2: ({ p, q }) => select(`SELECT ?x ?v ?m WHERE { VALUES ?x { ${wd(part)} } ?x wdt:${p} ?m . ?m wdt:${q} ?v . }`, ['x', 'v', 'm'], 20000),
				out: () => select(`SELECT ?x ?v WHERE { VALUES ?x { ${wd(part)} } ${hop(path)} }`, ['x', 'v'], 20000),
				in: () => select(`SELECT ?x ?v WHERE { VALUES ?x { ${wd(part)} } ${hop(path)} }`, ['x', 'v'], 20000),
				year: () => select(`SELECT ?x ?v WHERE { VALUES ?x { ${wd(part)} } ${hop(path)} }`, ['x', 'v'], 20000)
			})
		);
		yield* Effect.forEach(chunk([...new Set(ids)].sort(), 400), Effect.fnUntraced(function*(part) {
			const found = yield* read(part);
			for (const id of part) out.set(id, []);
			for (const r of found) {
				const id = idOf(r.x.value);
				const item = itemId(r.v);
				const v = item ?? r.v.value;
				const isItemValue = item !== undefined;
				const list = getOrInsert(out, id, () => []);
				if (!Function.pipe(list, Arr.some((c) => c.value === v && c.item === isItemValue))) list.push({ value: v, item: isItemValue, holder: holderOf(id, v, r.m === undefined ? id : idOf(r.m.value)), property });
			}
		}), { concurrency: 'unbounded' });
		return out;
	});

	/** How many of the things have each property, without the properties that describe Wikidata's record and not the thing. */
	const commonProperties = Effect.fnUntraced(function*(ids: ReadonlyArray<string>): Effect.fn.Return<Array<Common>, Failure> {
		if (ids.length === 0) return [];
		const types = Function.pipe(Rec.keys(DETAIL_KINDS), Arr.map((name) => 'wikibase:' + name), Arr.join(', '));
		const found = yield* select(`SELECT ?p ?type (COUNT(DISTINCT ?x) AS ?n) WHERE { VALUES ?x { ${wd(ids)} } ?x ?d ?v . ?p wikibase:directClaim ?d . ?p wikibase:propertyType ?type . FILTER(?type IN (${types})) } GROUP BY ?p ?type HAVING (SUM(IF(isIRI(?v) && ?x = ?v, 0, 1)) > 0)`, ['p', 'type', 'n'], 15000);
		const kinds: Readonly<Record<string, DetailKind>> = DETAIL_KINDS;
		return Function.pipe(found, Arr.flatMap((r) => {
			const p = idOf(r.p.value);
			return Function.pipe(Rec.get(kinds, afterLast(r.type.value, '#')),
				Option.filter(() => !RECORD.has(p)),
				Option.match({ onNone: () => [], onSome: (kind) => [{ p, n: Number(r.n.value), kind }] }));
		}));
	});

	return { things, looks, test, fameOf, keptLists, sharedCategories, ancestorsAll, cappedCounts, membersMany, testFromThings, searchNames, columns, fill, commonProperties };
});

export type WikidataReader = Effect.Success<typeof makeWikidata>;

export class Wikidata extends Context.Service<Wikidata, WikidataReader>()('site/lib/engine/wikidata') {
	static readonly layer = Layer.effect(this, makeWikidata);
	static readonly live = this.layer.pipe(Layer.provide(Network.live));
	static readonly layerTest = (answer: Reply, pacer: Layer.Layer<Pacer> = Pacer.layerTest) =>
		this.layer.pipe(Layer.provide(Network.layerTest(answer, pacer)));
}
