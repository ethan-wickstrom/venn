import { isItem, type ItemId } from '../contract.ts';
import * as Effect from 'effect/Effect';
import * as Match from 'effect/Match';
import type { GapKind } from '../contract.ts';
import { chunk, groupsOf, idOf, keyOf, order, where, wd, yearOf } from './facts.ts';
import type { Fact, ItemFact, Known } from './facts.ts';
import { empty, setBit } from './bits.ts';
import type { Bits } from './bits.ts';
import { API, recover } from './net.ts';
import type { Bound, createClient } from './net.ts';
import * as decode from './responses.ts';
import { STATIC_WEIGHTS } from './weights.ts';
import { HIERARCHY, RECORD_PROPS } from './static.ts';

const DIRECT = 'http://www.wikidata.org/prop/direct/';
const WIKIPEDIA_API = 'https://en.wikipedia.org/w/api.php';

type Client = Effect.Success<ReturnType<typeof createClient>>;
const answered = <T>(r: T | Error): r is T => !(r instanceof Error);

export type Path = { shape: 'out' | 'in' | 'out2' | 'year'; key: string[] };
export type Candidate = Path & { bits: number };
interface Shape { find: (es: string, vs: string) => string; hop: (k: string[], x: string, v: string) => string; steps: number; back: number }

// Neither a P18 file URL nor a search thumbnail establishes reuse terms or authorship.
export interface Look { label: string; description: string }
export interface FoundLook extends Look { named: boolean; title: string | null; fame: number }
export interface Hit extends Look { id: ItemId }

export type Ancestors = Map<string, Map<string, Set<string>>>;
type Value = string | number;
const itemId = (term: Bound<'v'>['v']) => term.type === 'uri' ? /^http:\/\/www\.wikidata\.org\/entity\/(Q\d+)$/.exec(term.value)?.[1] : undefined;
function factValue(term: Bound<'v'>['v']): Value | null {
	if (term.type === 'uri') return itemId(term) ?? null;
	if (term.datatype !== 'http://www.w3.org/2001/XMLSchema#dateTime') return null;
	return /^-?\d{4,}-\d\d-\d\dT/.test(term.value) ? yearOf(term.value) : null;
}

export interface Members { members: string[][]; fame: Map<string, number> }

/**
 * A part of what a read was asked for that no service answered, though asking again might bring it: `what` it is, and
 * the things, values, facts or titles it is `of`.
 */
export interface Gap { what: GapKind; of: string[] }
/** What a read brought, and what it could not bring. */
export interface Brought<T> { got: T; gaps: Gap[] }
export interface Tested { bits: Map<Fact, Bits>; span: Map<Fact, [number, number]>; failed: Set<Fact> }

export interface Condition { p: string; v: string }
export interface KeptList { item: string; label: string; url: string | null; kind: string; conditions: Condition[] }
export interface Category { title: string; url: string; members: string[]; unmatched?: number }

export type ItemCell = { kind: 'item'; id: string };
export type YearCell = { kind: 'year'; year: number };
export type TypedCell = ItemCell | YearCell;
export interface TypedRow { id: string; cells: (TypedCell | null)[] }
export interface Column { kind: 'item' | 'year' | null; candidates: Candidate[]; constant: string | null }
export interface Filled { value: string; item: boolean; holder: string; property: string }
/** The kinds of detail a column can hold, by the name Wikibase gives each kind of property. */
const DETAIL_KINDS = { WikibaseItem: 'item', Time: 'date', Quantity: 'amount' } as const;
export type DetailKind = (typeof DETAIL_KINDS)[keyof typeof DETAIL_KINDS];
/** A property, how many of the things asked about have it, and the kind of detail it holds. */
export interface Common { p: string; n: number; kind: DetailKind }

/** The parameters that ask for an answer's next page. */
type Continue = Record<string, string>;

// Wikipedia names a category that holds a set of things with a plural ("Films directed by Ridley Scott", "Moons of
// Jupiter") and a category about a subject with its name ("Cradle of civilization", "Ridley Scott", "Jupiter").
// Only the first kind is a list. The plural is the head noun: the words before a linking word such as "of" or "by".
const UNCOUNTED_PLURALS = new Set(['people', 'children', 'men', 'women', 'alumni', 'media', 'criteria', 'phenomena', 'fungi', 'cacti', 'mice',
	'geese', 'teeth', 'feet', 'personnel', 'clergy', 'cattle', 'fish', 'sheep', 'deer', 'aircraft', 'spacecraft', 'series', 'species', 'police']);
const HEAD_ENDS = /\s+(?:of|in|from|by|for|on|at|with|about|under|during|between|that|who|which|named|set|based|established|founded|built|located|played|written|directed|produced|released|published|composed|designed|discovered|awarded|executed|killed)\b/i;
export function isSetCategory(title: string): boolean {
	const name = title.replace(/^Category:/, '').replace(/\s*\([^)]*\)\s*$/, '');
	const last = (name.split(HEAD_ENDS)[0].trim().split(/\s+/).pop() ?? '').toLowerCase().replace(/[^a-z]/g, '');
	return UNCOUNTED_PLURALS.has(last) || (/s$/.test(last) && !/(ss|us|is)$/.test(last));
}

export function createReader(client: Client) {
	const { api } = client;
	const select = <K extends keyof decode.Row>(body: string, need: readonly K[], limit?: number, optional?: boolean) => recover(client.sparql(body, need, limit, optional));
	const get = <T>(url: string, parse: (body: unknown) => T) => recover(client.get(url, parse));
	const record = new Set(RECORD_PROPS);

	const things = Effect.fnUntraced(function*(ids: string[]): Effect.fn.Return<Map<string, Known> | Error> {
		const out = new Map<string, Known>(ids.map((id) => [id, { id, items: new Map(), years: new Map() }]));
		const parts = yield* Effect.all(chunk([...new Set(ids)], 20).map((group) => select(`SELECT ?x ?p ?v WHERE { VALUES ?x { ${wd(group)} } ?x ?p ?v . FILTER(STRSTARTS(STR(?p), "http://www.wikidata.org/prop/direct/")) }`, ['x', 'p', 'v'])), { concurrency: 'unbounded' });
		const failed = parts.find((r) => r instanceof Error);
		if (failed) return failed;
		for (const r of parts.filter(x => answered(x)).flat()) {
			const thing = out.get(idOf(r.x.value))!, p = idOf(r.p.value), v = factValue(r.v);
			if (record.has(p)) continue;
			if (typeof v === 'string') (thing.items.get(p) ?? thing.items.set(p, new Set()).get(p)!).add(v);
			else if (v !== null) (thing.years.get(p) ?? thing.years.set(p, []).get(p)!).push(v);
		}
		return out;
	});

	/** The look of every id whose read was answered: the query gives a row for each id it is asked. An id is left out only when its read failed. */
	const looks = Effect.fnUntraced(function*(ids: string[]): Effect.fn.Return<Map<string, FoundLook>> {
		const out = new Map<string, FoundLook>();
		// Column names don't need the sitelink counts used to rank examples.
		if (ids.every((id) => id.startsWith('P'))) {
			for (const group of chunk([...new Set(ids)].sort(), 50)) {
				const params = new URLSearchParams({ action: 'wbgetentities', ids: group.join('|'), props: 'labels', languages: 'en|mul', format: 'json', formatversion: '2', origin: '*', maxlag: '5' });
				const result = yield* get(`${API}?${params}`, decode.propertyNames);
				if (result instanceof Error) continue;
				for (const [id, { labels }] of Object.entries(result.entities)) {
					const label = labels.en?.value ?? labels.mul?.value ?? '';
					out.set(id, { label, named: !!label, description: '', title: null, fame: 0 });
				}
			}
			return out;
		}
		yield* Effect.all(chunk([...new Set(ids)].sort(), 300).map(Effect.fnUntraced(function*(group) {
			const found = yield* select(`SELECT ?x (SAMPLE(?en) AS ?english) (SAMPLE(?mul) AS ?every) (SAMPLE(?title) AS ?article) (SAMPLE(?d) AS ?about) (SAMPLE(?n) AS ?editions) WHERE { VALUES ?x { ${wd(group)} } OPTIONAL { ?x rdfs:label ?en . FILTER(LANG(?en) = "en") } OPTIONAL { ?x rdfs:label ?mul . FILTER(LANG(?mul) = "mul") } OPTIONAL { ?page schema:about ?x ; schema:isPartOf <https://en.wikipedia.org/> ; schema:name ?title . } OPTIONAL { ?x schema:description ?d . FILTER(LANG(?d) = "en") } OPTIONAL { ?x wikibase:sitelinks ?n } } GROUP BY ?x LIMIT 2000`, ['x'], 20000);
			if (found instanceof Error) return;
			for (const r of found) {
				const id = idOf(r.x.value);
				const label = r.english?.value ?? r.every?.value ?? r.article?.value ?? null;
				out.set(id, { label: label ?? '', description: r.about?.value ?? '', named: !!label, title: r.article?.value ?? null, fame: Number(r.editions?.value ?? 0) });
			}
		})), { concurrency: 'unbounded' });
		return out;
	});

	const ancestorsAll = Effect.fnUntraced(function*(values: string[], limitMs = 8000): Effect.fn.Return<Brought<Ancestors>> {
		const props = HIERARCHY;
		if (!values.length) return { got: new Map(), gaps: [] };
		const out: Ancestors = new Map(props.map((t) => [t, new Map()]));
		const parts = yield* Effect.all(chunk([...values].sort(), 300).map((group) => select(`SELECT ?v ?t ?a WHERE { VALUES ?v { ${wd(group)} } ${props.map((t) => `{ ?v wdt:${t}+ ?a . BIND("${t}" AS ?t) }`).join(' UNION ')} } LIMIT 100000`, ['v', 't', 'a'], limitMs, true)), { concurrency: 'unbounded' });
		const found = parts.filter(x => answered(x));
		if (found.length < parts.length) return yield* ancestorsOf(values);
		for (const r of found.flat()) { const m = out.get(r.t.value), v = idOf(r.v.value); if (m) (m.get(v) ?? m.set(v, new Set()).get(v)!).add(idOf(r.a.value)); }
		return { got: out, gaps: [] };
	});

	/**
	 * How many things have each fact, counted only up to cap + 1, so no count costs more than reading cap + 1 rows.
	 * Only the facts `direct` accepts are counted, by their direct statement. A count above cap, one that failed, and
	 * every other fact come back as Infinity. All facts in a few queries.
	 */
	const cappedCounts = Effect.fnUntraced(function*(facts: Fact[], cap: number, direct: (f: ItemFact) => boolean): Effect.fn.Return<Brought<Map<Fact, number>>> {
		const out = new Map<Fact, number>(facts.map((f) => [f, Infinity])), gaps: Gap[] = [];
		const quick = facts.filter((f): f is ItemFact => f.kind === 'item' && direct(f));
		yield* Effect.all(chunk(quick, 60).map(Effect.fnUntraced(function*(group) {
			const branches = group.map((f, i) => `{ { SELECT (COUNT(*) AS ?n) WHERE { { SELECT ?x WHERE { ?x wdt:${f.p} wd:${f.v} . } LIMIT ${cap + 1} } } } BIND(${i} AS ?f) }`).join(' UNION ');
			const r = yield* select(`SELECT ?f ?n WHERE { ${branches} }`, ['f', 'n'], 3500, true);
			if (r instanceof Error) { gaps.push({ what: 'counts', of: group.map(x => keyOf(x)) }); return; }
			for (const row of r) { const n = Number(row.n.value); out.set(group[Number(row.f.value)], n > cap ? Infinity : n); }
		})), { concurrency: 'unbounded' });
		return { got: out, gaps };
	});

	/** The members of each set of facts, up to cap, asked for several sets at once and then set by set when that fails. */
	const membersMany = Effect.fnUntraced(function*(sets: Fact[][], cap: number): Effect.fn.Return<Brought<Members>> {
		const members: string[][] = sets.map(() => []), fame = new Map<string, number>(), gaps: Gap[] = [];
		yield* Effect.all(chunk(sets.map((facts, i) => ({ facts, i })), 8).map(Effect.fnUntraced(function*(group) {
			const branches = group.map(({ facts, i }) => `{ { SELECT ?x WHERE { ${where(facts)} } LIMIT ${cap} } BIND(${i} AS ?f) }`).join(' UNION ');
			const r = yield* select(`SELECT ?f ?x ?n WHERE { ${branches} OPTIONAL { ?x wikibase:sitelinks ?n } }`, ['f', 'x'], 20000);
			if (r instanceof Error) {
				yield* Effect.all(group.map(Effect.fnUntraced(function*({ facts, i }) { const m = yield* membersOf(facts, cap); if (m instanceof Error) gaps.push({ what: 'members', of: facts.map(x => keyOf(x)) }); else members[i] = m; })), { concurrency: 'unbounded' });
				return;
			}
			for (const row of r) { const id = idOf(row.x.value); if (!/^Q\d+$/.test(id)) continue; members[Number(row.f.value)].push(id); if (row.n) fame.set(id, Number(row.n.value)); }
		})), { concurrency: 'unbounded' });
		return { got: { members, fame }, gaps };
	});

	const testFromThings = Effect.fnUntraced(function*(facts: Fact[], ids: string[], at: Map<string, number>, known: Ancestors = new Map(), size = ids.length): Effect.fn.Return<Tested> {
		const bits = new Map<Fact, Bits>(facts.map((f) => [f, empty(size)]));
		const span = new Map<Fact, [number, number]>(), failed = new Set<Fact>();
		if (!facts.length) return { bits, span, failed };
		const props = [...new Set(facts.map((f) => f.p))].sort();
		const held = new Map<string, Map<string, Value[]>>();
		const parts = yield* Effect.all(chunk(ids, 800).map((part) => select(`SELECT ?x ?p ?v WHERE { VALUES ?x { ${wd(part)} } VALUES ?p { ${props.map((p) => 'wdt:' + p).join(' ')} } ?x ?p ?v . } LIMIT 300000`, ['x', 'p', 'v'], 20000)), { concurrency: 'unbounded' });
		const found = parts.filter(x => answered(x));
		if (found.length < parts.length) { for (const f of facts) failed.add(f); return { bits, span, failed }; }
		for (const r of found.flat()) {
			const p = idOf(r.p.value), x = idOf(r.x.value), m = held.get(p) ?? held.set(p, new Map()).get(p)!;
			const v = factValue(r.v);
			if (v !== null) (m.get(x) ?? m.set(x, []).get(x)!).push(v);
		}
		const under: Ancestors = new Map();
		const byHierarchy = new Map<string, Set<string>>();
		for (const f of facts) if (f.kind === 'item' && f.t) (byHierarchy.get(f.t) ?? byHierarchy.set(f.t, new Set()).get(f.t)!).add(f.v);
		for (const [t, wanted] of byHierarchy) {
			const m = new Map<string, Set<string>>(); under.set(t, m);
			const values = new Set<string>();
			for (const f of facts) if (f.kind === 'item' && f.t === t) for (const vs of (held.get(f.p) ?? new Map<string, Value[]>()).values()) for (const v of vs) if (typeof v === 'string') values.add(v);
			for (const v of values) { const a = known.get(t)?.get(v); if (a) m.set(v, new Set([...a].filter((x) => wanted.has(x)))); }
		}
		for (const f of facts) {
			if (failed.has(f)) continue;
			const m = held.get(f.p) ?? new Map<string, Value[]>(), b = bits.get(f)!;
			if (f.kind === 'item') {
				const above: ReadonlyMap<Value, Set<string>> = under.get(f.t) ?? new Map();
				for (const [x, vs] of m) if (vs.some((v) => v === f.v || above.get(v)?.has(f.v))) setBit(b, at.get(x)!);
			} else {
				let lo = f.lo, hi = f.hi;
				for (const [x, vs] of m) for (const y of vs) { if (typeof y !== 'number') continue; lo = Math.min(lo, y); hi = Math.max(hi, y); if (y >= f.lo && y <= f.hi) setBit(b, at.get(x)!); }
				span.set(f, [lo, hi]);
			}
		}
		return { bits, span, failed };
	});

	const ancestorsOf = Effect.fnUntraced(function*(values: Iterable<string>): Effect.fn.Return<Brought<Ancestors>> {
		const props = HIERARCHY;
		const out: Ancestors = new Map(props.map((t) => [t, new Map()])), gaps: Gap[] = [];
		yield* Effect.all(chunk([...values], 300).map(Effect.fnUntraced(function*(group) {
			const which = yield* select(`SELECT DISTINCT ?t WHERE { VALUES ?v { ${wd(group)} } VALUES ?t { ${props.map((t) => 'wdt:' + t).join(' ')} } ?v ?t ?o }`, ['t'], 10000, true);
			const present = which instanceof Error ? props : which.map((r) => idOf(r.t.value));
			yield* Effect.all(present.map(Effect.fnUntraced(function*(t) {
				const found = yield* select(`SELECT ?v ?a WHERE { VALUES ?v { ${wd(group)} } ?v wdt:${t}+ ?a }`, ['v', 'a'], 15000, true);
				if (found instanceof Error) { gaps.push({ what: 'ancestors', of: [t, ...group] }); return; }
				for (const r of found) {
					const v = idOf(r.v.value), m = out.get(t)!;
					(m.get(v) ?? m.set(v, new Set()).get(v)!).add(idOf(r.a.value));
				}
			})), { concurrency: 'unbounded' });
		})), { concurrency: 'unbounded' });
		return { got: out, gaps };
	});

	const membersOf = Effect.fnUntraced(function*(facts: Fact[], cap: number, limitMs = 30000): Effect.fn.Return<string[] | Error> {
		const r = yield* select(`SELECT DISTINCT ?x WHERE {\n${where(facts)}\n} LIMIT ${cap}`, ['x'], limitMs);
		return r instanceof Error ? r : r.map((row) => idOf(row.x.value));
	});

	const test = Effect.fnUntraced(function*(facts: Fact[], ids: string[], at: Map<string, number>, size = ids.length): Effect.fn.Return<Tested> {
		const bits = new Map<Fact, Bits>(facts.map((f) => [f, empty(size)]));
		const span = new Map<Fact, [number, number]>(), failed = new Set<Fact>();
		yield* Effect.all(groupsOf(facts).flatMap((group) => chunk(ids, 3000).map(Effect.fnUntraced(function*(part) {
			if (group[0].kind === 'item') {
				const { p, t } = group[0];
				if (!group.every((f) => f.kind === 'item')) throw new Error('Mixed fact group');
				const byValue = new Map<string, Bits>(group.map((f) => [f.v, bits.get(f)!]));
				const wanted = wd(group.map((f) => f.v));
				let found = yield* select(`SELECT DISTINCT ?x ?a WHERE { VALUES ?x { ${wd(part)} } VALUES ?a { ${wanted} } ?x wdt:${p}/wdt:${t}* ?a }`, ['x', 'a'], 2500, true);
				if (found instanceof Error) {
					// The endpoint sometimes plans this from the wrong end and runs out of time. Asking for the things' values
					// first, and then which of those values lie under the wanted ones, is always quick.
					const held = yield* select(`SELECT ?x ?m WHERE { VALUES ?x { ${wd(part)} } ?x wdt:${p} ?m }`, ['x', 'm'], 20000);
					if (held instanceof Error) { for (const f of group) failed.add(f); return; }
					const values = [...new Set(held.map((r) => idOf(r.m.value)).filter((m) => /^Q\d+$/.test(m)))].sort(), under = new Map<string, Bound<'a'>['a'][]>();
					const within = group.map((f) => 'wd:' + f.v).join(', ');
					let broken = false;
					yield* Effect.all(chunk(values, 500).map(Effect.fnUntraced(function*(some) {
						const r = yield* select(`SELECT ?m ?a WHERE { VALUES ?m { ${wd(some)} } ?m wdt:${t}* ?a . FILTER(?a IN (${within})) }`, ['m', 'a'], 20000);
						if (r instanceof Error) { broken = true; return; }
						for (const row of r) (under.get(idOf(row.m.value)) ?? under.set(idOf(row.m.value), []).get(idOf(row.m.value))!).push(row.a);
					})), { concurrency: 'unbounded' });
					if (broken) { for (const f of group) failed.add(f); return; }
					found = held.flatMap((r) => (under.get(idOf(r.m.value)) ?? []).map((a) => ({ x: r.x, a })));
				}
				for (const r of found) setBit(byValue.get(idOf(r.a.value))!, at.get(idOf(r.x.value))!);
			} else {
				const f = group[0];
				const r = yield* select(`SELECT ?x ?d WHERE { VALUES ?x { ${wd(part)} } ?x wdt:${f.p} ?d }`, ['x', 'd']);
				if (r instanceof Error) { failed.add(f); return; }
				let [lo, hi] = span.get(f) ?? [f.lo, f.hi];
				for (const row of r) {
					const y = factValue(row.d);
					if (typeof y !== 'number') continue;
					lo = Math.min(lo, y); hi = Math.max(hi, y);
					if (y >= f.lo && y <= f.hi) setBit(bits.get(f)!, at.get(idOf(row.x.value))!);
				}
				span.set(f, [lo, hi]);
			}
		}))), { concurrency: 'unbounded' });
		return { bits, span, failed };
	});

	const fameOf = Effect.fnUntraced(function*(ids: string[]): Effect.fn.Return<Brought<Map<string, number>>> {
		const out = new Map<string, number>(), gaps: Gap[] = [];
		const groups = chunk(ids, 3000);
		const results = yield* Effect.all(groups.map(part =>
			client.sparql(`SELECT ?x ?n WHERE { VALUES ?x { ${wd(part)} } ?x wikibase:sitelinks ?n }`, ['x', 'n'])
		), { mode: 'result', concurrency: 'unbounded' });
		for (const [index, result] of results.entries()) {
			Match.value(result).pipe(
				Match.tag('Failure', () => { gaps.push({ what: 'fame', of: groups[index] }); }),
				Match.tag('Success', ({ success }) => {
					for (const r of success) out.set(idOf(r.x.value), Number(r.n.value));
				}),
				Match.exhaustive
			);
		}
		return { got: out, gaps };
	});

	// Wikipedia's list articles state what they list ("is a list of" a class, P360) and its category items state what
	// they contain ("category contains", P4224), each with qualifiers for the conditions, e.g. "Category:Films directed
	// by Ridley Scott" contains films with director Ridley Scott. These rules are lists that people made.
	const keptLists = Effect.fnUntraced(function*(pairs: Condition[]): Effect.fn.Return<Brought<KeptList[]>> {
		const out = new Map<string, KeptList>(), gaps: Gap[] = [];
		yield* Effect.all(chunk(pairs, 30).map(Effect.fnUntraced(function*(group) {
			const found = yield* select(`SELECT ?item ?st ?kind ?q ?w ?l ?page WHERE { VALUES (?pq ?v) { ${group.map(({ p, v }) => `(pq:${p} wd:${v})`).join(' ')} } ?st ?pq ?v . { ?item p:P4224 ?st . ?st ps:P4224 ?kind } UNION { ?item p:P360 ?st . ?st ps:P360 ?kind } ?st ?qq ?w . ?q wikibase:qualifier ?qq . OPTIONAL { ?item rdfs:label ?l . FILTER(LANG(?l) = "en") } OPTIONAL { ?page schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> } } LIMIT 50000`, ['item', 'st', 'kind', 'q', 'w'], 8000, true);
			if (found instanceof Error) { gaps.push({ what: 'rules', of: group.map(({ p, v }) => p + '=' + v) }); return; }
			for (const r of found) {
				const rule = out.get(r.st.value) ?? out.set(r.st.value, { item: idOf(r.item.value), label: r.l?.value ?? '', url: r.page?.value ?? null, kind: idOf(r.kind.value), conditions: [] }).get(r.st.value)!;
				const p = idOf(r.q.value), v = itemId(r.w);
				if (v && !rule.conditions.some((c) => c.p === p && c.v === v)) rule.conditions.push({ p, v });
			}
		})), { concurrency: 'unbounded' });
		return { got: [...out.values()].filter((r) => /^Q\d+$/.test(r.kind) && r.conditions.length), gaps };
	});

	/** @param most categories with more articles are skipped */
	const sharedCategories = Effect.fnUntraced(function*(ids: string[], most: number, titles: Map<string, string>): Effect.fn.Return<Brought<Category[]>> {
		if (titles.size < ids.length || ids.length < 2) return { got: [], gaps: [] };
		const per = new Map<string, Set<string>>(), gaps: Gap[] = [];
		let next: Continue = {};
		for (let page = 0; page < 5; page++) {
			const j = yield* get(WIKIPEDIA_API + '?' + new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', origin: '*', prop: 'categories', clshow: '!hidden', cllimit: 'max', titles: [...titles.values()].join('|'), ...next }), decode.categories);
			if (j instanceof Error) return { got: [], gaps: [{ what: 'categories', of: [...titles.values()] }] };
			for (const pg of j.query?.pages ?? []) for (const c of pg.categories ?? []) (per.get(pg.title) ?? per.set(pg.title, new Set()).get(pg.title)!).add(c.title);
			if (!j.continue) break;
			next = j.continue;
		}
		const sets = [...titles.values()].map((t) => per.get(t) ?? new Set<string>());
		const shared = [...sets[0]].filter((c) => sets.every((set) => set.has(c)) && isSetCategory(c)).sort();
		// A category holds its own main article ("Galilean moons" in Category:Galilean moons) and often a list article
		// ("List of moons of Jupiter"). Neither is a member of the list the category names, so both stay out.
		const name = (title: string) => title.replace(/^Category:/, '').toLowerCase();
		// The main article can be the singular of the category's name: "Big cat" in Category:Big cats.
		const forms = (title: string) => { const n = name(title); return [n, n.replace(/es$/, ''), n.replace(/s$/, '')]; };
		const member = (pageTitle: string, categoryTitle: string) => !forms(categoryTitle).includes(pageTitle.toLowerCase()) && !/^lists? of /i.test(pageTitle);
		const out = yield* Effect.all(shared.slice(0, 8).map(Effect.fnUntraced(function*(title) {
			const members = new Set<string>();
			const unmatched = new Set<string>();
			let next: Continue = {};
			for (let page = 0; page < Math.ceil(most / 500) + 1; page++) {
				const j = yield* get(WIKIPEDIA_API + '?' + new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', origin: '*', generator: 'categorymembers', gcmtitle: title, gcmnamespace: '0', gcmlimit: 'max', prop: 'pageprops', ppprop: 'wikibase_item', ...next }), decode.categoryMembers);
				if (j instanceof Error) { gaps.push({ what: 'categories', of: [title] }); return null; }
				for (const pg of j.query?.pages ?? []) {
					if (!member(pg.title, title)) continue;
					const id = pg.pageprops?.wikibase_item;
					if (id && /^Q\d+$/.test(id)) members.add(id);
					else unmatched.add(pg.title);
				}
				if (!j.continue) break;
				if (members.size > most || page === Math.ceil(most / 500)) return null;
				next = j.continue;
			}
			if (members.size > most || !ids.every((id) => members.has(id))) return null;
			return { title, url: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(title.replace(/ /g, '_')), members: [...members].sort(), unmatched: unmatched.size };
		})), { concurrency: 'unbounded' });
		return { got: out.filter(x => x !== null).sort((a, b) => a.members.length - b.members.length).slice(0, 4), gaps };
	});

	// English Wikipedia's prefix search ranks by how much people read each article, so it answers which "Alien" a person
	// most likely means. Wikidata's own search fills in things with no English article. Disambiguation pages are left out.
	const searchNames = Effect.fnUntraced(function*(text: string, limit = 8, withWikipedia = true): Effect.fn.Return<Hit[] | Error> {
		const get = client.search;
		const [wiki, data] = yield* Effect.all([
			!withWikipedia ? Effect.succeed(new Error('not asked')) : get(WIKIPEDIA_API + '?' + new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', origin: '*', generator: 'prefixsearch', gpssearch: text, gpslimit: String(limit), redirects: '1', prop: 'pageprops', ppprop: 'wikibase_item|disambiguation' }), decode.pageSearch),
			api({ action: 'wbsearchentities', search: text, language: 'en', uselang: 'en', type: 'item', limit: String(limit) }, decode.entitySearch),
		], { concurrency: 'unbounded' });
		if (wiki instanceof Error && data instanceof Error) return wiki;
		const out: Hit[] = [];
		const pages = wiki instanceof Error ? [] : [...(wiki.query?.pages ?? [])].sort((a, b) => a.index - b.index);
		// When the exact name is a disambiguation page, as "Io" and "Mercury" are, prefix search ranks only by reading
		// and leaves out the meanings named exactly that: "Io" brings iOS and Iowa but not the moon. Full-text search
		// ranks "Io (moon)" and "Io (mythology)" near the top, so those meanings lead the list.
		const bare = (title: string) => title.replace(/\s*\([^)]*\)$/, '').trim().toLowerCase();
		const wanted = text.trim().toLowerCase();
		if (withWikipedia && pages.some((page) => page.pageprops?.disambiguation !== undefined && page.title.toLowerCase() === wanted)) {
			const found = yield* get(WIKIPEDIA_API + '?' + new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', origin: '*', generator: 'search', gsrsearch: text, gsrlimit: String(limit), redirects: '1', prop: 'pageprops', ppprop: 'wikibase_item|disambiguation' }), decode.pageSearch);
			const meanings = found instanceof Error ? [] : [...(found.query?.pages ?? [])].sort((a, b) => a.index - b.index).filter((page) => bare(page.title) === wanted);
			pages.unshift(...meanings);
		}
		const entities = data instanceof Error ? [] : data.search;
		const descriptions = new Map(entities.map(s => [s.id, (s.description ?? s.display?.description?.value ?? '').trim()]));
		for (const page of pages) {
			const id = page.pageprops?.wikibase_item;
			if (!isItem(id) || page.pageprops?.disambiguation !== undefined || out.some((x) => x.id === id)) continue;
			out.push({ id, label: page.title, description: descriptions.get(id) ?? '' });
		}
		for (const s of entities) {
			const description = descriptions.get(s.id) ?? '';
			if (!isItem(s.id) || out.some((x) => x.id === s.id) || /disambiguation page/i.test(description)) continue;
			out.push({ id: s.id, label: s.label ?? s.display?.label?.value ?? s.id, description });
		}
		return out.slice(0, limit + 2);
	});

	const direct = (v: string) => `STRSTARTS(STR(${v}), "${DIRECT}")`;
	const shapes: Record<Path['shape'], Shape> = {
		out: { find: (es, vs) => `SELECT ?e ?p ?v WHERE { VALUES ?e { ${es} } VALUES ?v { ${vs} } ?e ?p ?v . FILTER(${direct('?p')}) }`, hop: (k, x, v) => `${x} wdt:${k[0]} ${v} .`, steps: 1, back: 0 },
		in: { find: (es, vs) => `SELECT ?e ?p ?v WHERE { VALUES ?e { ${es} } VALUES ?v { ${vs} } ?v ?p ?e . FILTER(${direct('?p')}) }`, hop: (k, x, v) => `${v} wdt:${k[0]} ${x} .`, steps: 1, back: 1 },
		out2: { find: (es, vs) => `SELECT ?e ?p ?q ?v WHERE { VALUES ?e { ${es} } VALUES ?v { ${vs} } ?e ?p ?m . ?m ?q ?v . FILTER(${direct('?p')} && ${direct('?q')}) }`, hop: (k, x, v) => `${x} wdt:${k[0]}/wdt:${k[1]} ${v} .`, steps: 2, back: 0 },
		year: { find: (es, ys) => `SELECT ?e ?p ?v WHERE { VALUES ?e { ${es} } ?e ?p ?d . FILTER(${direct('?p')} && DATATYPE(?d) = <http://www.w3.org/2001/XMLSchema#dateTime>) BIND(YEAR(?d) AS ?v) FILTER(?v IN (${ys})) }`, hop: (k, x, v) => `${x} wdt:${k[0]} ${v}date . BIND(YEAR(${v}date) AS ${v})`, steps: 1, back: 0 },
	};
	const hop = (path: Path, x = '?x', v = '?v'): string => shapes[path.shape].hop(path.key, x, v);

	/**
	 * For each typed column, the paths that hold in every row that has a cell there, cheapest first. A path costs the
	 * naming of each step among the properties the rows have, one more bit for a backward step, and log2 of the number
	 * of values the path gives in each row.
	 */
	const columns = Effect.fnUntraced(function*(rows_: TypedRow[]): Effect.fn.Return<Column[] | Error> {
		const width = Math.max(0, ...rows_.map((r) => r.cells.length)); if (!width) return [];
		let failure: Error | null = null;
		const fetched = Effect.fnUntraced(function*<K extends keyof decode.Row>(body: string, need: readonly K[], limitMs?: number): Effect.fn.Return<Bound<K>[]> { const r = yield* select(body, need, limitMs); if (!(r instanceof Error)) return r; failure ??= r; return []; });
		const words = yield* fetched(`SELECT (COUNT(DISTINCT ?p) AS ?n) WHERE { VALUES ?e { ${wd(rows_.map((r) => r.id))} } ?e ?p ?o . FILTER(STRSTARTS(STR(?p), "${DIRECT}")) }`, ['n']);
		const vocabulary = Number(words[0]?.n.value ?? 100);
		const found = yield* Effect.all(Array.from({ length: width }, Effect.fnUntraced(function*(_, j): Effect.fn.Return<Column> {
			const filled = rows_.filter((r) => r.cells[j]); if (!filled.length) return { kind: null, candidates: [], constant: null };
			const kind = filled[0].cells[j]!.kind, same = filled.filter((r) => r.cells[j]!.kind === kind), matches: Path[] = [];
			const values = same.map((r) => {
				const cell = r.cells[j];
				if (!cell) throw new Error('Missing typed cell');
				return cell.kind === 'item' ? cell.id : String(cell.year);
			});
			const wanted = new Set(same.map((r, i) => r.id + ' ' + values[i])), distinct = [...new Set(values)];
			const es = wd(same.map((r) => r.id)), vs = kind === 'item' ? wd(distinct) : distinct.join(', ');
			const paths: Path['shape'][] = kind === 'item' ? ['out', 'in', 'out2'] : ['year'];
			yield* Effect.all(paths.map(Effect.fnUntraced(function*(shape) {
				const seen = new Map<string, { key: string[]; rows: Set<string> }>();
				for (const r of yield* fetched(shapes[shape].find(es, vs), ['e', 'p', 'v'], 20000)) {
					if ((kind === 'item') !== (r.v.type === 'uri') || !wanted.has(idOf(r.e.value) + ' ' + idOf(r.v.value))) continue;
					const key = [r.p.value, r.q?.value].filter((k): k is string => !!k).map(x => idOf(x)), k = key.join('/'); (seen.get(k) ?? seen.set(k, { key, rows: new Set() }).get(k)!).rows.add(idOf(r.e.value));
				}
				for (const { key, rows: held } of seen.values()) if (held.size === same.length) matches.push({ shape, key });
			})), { concurrency: 'unbounded' });
			const candidates = yield* Effect.all(matches.map(Effect.fnUntraced(function*(c) {
				const fan = yield* fetched(`SELECT ?x (COUNT(DISTINCT ?v) AS ?n) WHERE { VALUES ?x { ${wd(same.map((r) => r.id))} } ${hop(c)} } GROUP BY ?x`, ['n'], 20000);
				const bits = shapes[c.shape].steps * Math.log2(Math.max(2, vocabulary)) + shapes[c.shape].back + fan.reduce((sum, r) => sum + Math.log2(Math.max(1, Number(r.n.value))), 0);
				return { ...c, bits };
			})), { concurrency: 'unbounded' });
			const use = (c: Candidate) => STATIC_WEIGHTS[c.key[c.key.length - 1]] ?? 0;
			const age = (c: Candidate) => c.key.reduce((sum, p) => sum + Number(p.slice(1)), 0);
			candidates.sort((a, b) => a.bits - b.bits || use(b) - use(a) || age(a) - age(b) || order(a.key.join('/'), b.key.join('/')));
			const constant = kind === 'item' && same.length > 1 && distinct.length === 1 ? distinct[0] : null;
			return { kind, candidates, constant };
		})), { concurrency: 'unbounded' });
		return failure ?? found;
	});

	/**
	 * The cells of one column for many things: id -> values, each with the item that holds the statement, so every value
	 * can link to its source. A thing with no value has no cells. A thing whose cells could not be read is left out.
	 */
	const fill = Effect.fnUntraced(function*(ids: string[], path: Path): Effect.fn.Return<Map<string, Filled[]>> {
		const out = new Map<string, Filled[]>();
		const holderOf = (x: string, v: string, m: string) => (path.shape === 'in' ? v : path.shape === 'out2' ? m : x);
		const query = path.shape === 'out2'
			? (part: string[]) => `SELECT ?x ?v ?m WHERE { VALUES ?x { ${wd(part)} } ?x wdt:${path.key[0]} ?m . ?m wdt:${path.key[1]} ?v . }`
			: (part: string[]) => `SELECT ?x ?v WHERE { VALUES ?x { ${wd(part)} } ${hop(path)} }`;
		yield* Effect.all(chunk([...new Set(ids)].sort(), 400).map(Effect.fnUntraced(function*(part) {
			const found = path.shape === 'out2' ? yield* select(query(part), ['x', 'v', 'm'], 20000) : yield* select(query(part), ['x', 'v'], 20000);
			if (found instanceof Error) return;
			for (const id of part) out.set(id, []);
			for (const r of found) {
				const id = idOf(r.x.value), item = itemId(r.v), v = item ?? r.v.value;
				const list = out.get(id) ?? out.set(id, []).get(id)!;
				if (!list.some((c) => c.value === v && c.item === !!item)) list.push({ value: v, item: !!item, holder: holderOf(id, v, r.m ? idOf(r.m.value) : id), property: path.key[path.key.length - 1] });
			}
		})), { concurrency: 'unbounded' });
		return out;
	});

	/** How many of the things have each property, without the properties that describe Wikidata's record and not the thing. */
	const commonProperties = Effect.fnUntraced(function*(ids: string[]): Effect.fn.Return<Common[] | Error> {
		if (!ids.length) return [];
		const found = yield* select(`SELECT ?p ?type (COUNT(DISTINCT ?x) AS ?n) WHERE { VALUES ?x { ${wd(ids)} } ?x ?d ?v . ?p wikibase:directClaim ?d . ?p wikibase:propertyType ?type . FILTER(?type IN (${Object.keys(DETAIL_KINDS).map((name) => 'wikibase:' + name).join(', ')})) } GROUP BY ?p ?type HAVING (SUM(IF(isIRI(?v) && ?x = ?v, 0, 1)) > 0)`, ['p', 'type', 'n'], 15000);
		if (found instanceof Error) return found;
		const kinds: Record<string, DetailKind | undefined> = DETAIL_KINDS;
		return found.flatMap((r) => { const p = idOf(r.p.value), kind = kinds[r.type.value.slice(r.type.value.lastIndexOf('#') + 1)]; return kind && !record.has(p) ? [{ p, n: Number(r.n.value), kind }] : []; });
	});

	return { things, looks, test, fameOf, keptLists, sharedCategories, ancestorsAll, cappedCounts, membersMany, testFromThings, searchNames, columns, fill, commonProperties };
}

export type Reader = ReturnType<typeof createReader>;
