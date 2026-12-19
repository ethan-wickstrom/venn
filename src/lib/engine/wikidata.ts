import { chunk, groupsOf, idOf, INSTANCE_OF, keyOf, order, patternOf, where, wd, yearOf } from './facts.ts';
import type { Fact, ItemFact, Known } from './facts.ts';
import { empty, setBit } from './bits.ts';
import type { Bits } from './bits.ts';
import { bound, TooSlow } from './net.ts';
import type { Bound, createClient } from './net.ts';
import { dict, list, number, object, optional, text, written } from './parse.ts';
import type { Parser } from './parse.ts';
import { thumbnail } from './md5.ts';
import { STATIC_WEIGHTS } from './weights.ts';

const TRANSITIVE_CLASS = 'Q18647515'; // Wikidata's class "transitive Wikidata property"
const RECORD_PROPERTY_CLASSES = ['Q51118821', 'Q18608359'];
const INTERNAL_CLASS = 'Q17442446'; // "Wikimedia internal item": disambiguation pages, categories, templates, lists
const DIRECT = 'http://www.wikidata.org/prop/direct/';
const WIKIPEDIA_API = 'https://en.wikipedia.org/w/api.php';

type Client = ReturnType<typeof createClient>;
const answered = <T>(r: T | Error): r is T => !(r instanceof Error);
/** tables that change slowly and can ship with the page instead of being asked for */
export interface Given { hierarchy?: string[]; recordProps?: string[]; propertyWeights?: Record<string, number>; internalClasses?: string[] }

export type Path = { shape: 'out' | 'in' | 'out2' | 'year'; key: string[] };
export type Candidate = Path & { bits: number };
interface Shape { find: (es: string, vs: string) => string; hop: (k: string[], x: string, v: string) => string; steps: number; back: number }

export interface Name { label: string; description: string }
export interface Look extends Name { image?: string }
export interface FoundLook extends Look { named: boolean; title: string | null; fame: number }
export interface Hit extends Look { id: string }

export type Ancestors = Map<string, Map<string, Set<string>>>;
type Value = string | number;
export interface Members { members: string[][]; fame: Map<string, number> }
export interface Tested { bits: Map<Fact, Bits>; span: Map<Fact, [number, number]>; failed: Set<Fact> }

export interface Condition { p: string; v: string }
export interface KeptList { item: string; label: string; url: string | null; kind: string; conditions: Condition[] }
export interface Category { title: string; url: string; members: string[] }

export type ItemCell = { kind: 'item'; id: string };
export type YearCell = { kind: 'year'; year: number };
export type TypedCell = ItemCell | YearCell;
export interface TypedRow { id: string; cells: (TypedCell | null)[] }
export interface Column { kind: 'item' | 'year' | null; candidates: Candidate[]; constant: string | null }
export interface Filled { value: string; item: boolean; holder: string; property: string }
export interface Common { p: string; n: number }

/** The parameters that ask for an answer's next page. */
type Continue = Record<string, string>;
// MediaWiki leaves out `query` when nothing matched, `continue` on the last page, and a page's optional parts when it has none.
const pagesOf = <T>(page: Parser<T>) => optional(object({ pages: optional(list(page), []) }), { pages: [] });
const CONTINUE = optional(dict(written), null);
const CATEGORIES = object({ query: pagesOf(object({ title: text, categories: optional(list(object({ title: text })), []) })), continue: CONTINUE });
const CATEGORY_MEMBERS = object({ query: pagesOf(object({ title: text, pageprops: optional(object({ wikibase_item: optional(text, null) }), { wikibase_item: null }) })), continue: CONTINUE });
const PAGE_SEARCH = object({ query: pagesOf(object({
	index: number, title: text, description: optional(text, ''),
	// A disambiguation page has the page property `disambiguation`, whose value is empty.
	pageprops: optional(object({ wikibase_item: optional(text, null), disambiguation: optional(text, null) }), { wikibase_item: null, disambiguation: null }),
	thumbnail: optional(object({ source: optional(text, null) }), { source: null }),
})) });
const DISPLAYED = optional(object({ value: optional(text, null) }), { value: null });
const ENTITY_SEARCH = object({ search: optional(list(object({ id: text, label: optional(text, null), description: optional(text, null), display: optional(object({ label: DISPLAYED, description: DISPLAYED }), { label: { value: null }, description: { value: null } }) })), []) });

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

export function createReader(client: Client, given: Given = {}) {
	const { sparql, api, get } = client;
	const once = new Map<string, unknown>();
	const memo = <T>(key: string, make: () => T): T => { if (!once.has(key)) once.set(key, make()); return once.get(key) as T; };
	/** Rows that bind every variable in need, or an Error. */
	const select = async <K extends string>(body: string, need: readonly K[], limitMs?: number, optional?: boolean): Promise<Bound<K>[] | Error> => { const r = await sparql(body, limitMs, optional); return r instanceof Error ? r : bound(r, need); };
	const rows = async <K extends string>(body: string, need: readonly K[], limitMs?: number, optional?: boolean): Promise<Bound<K>[]> => { const r = await select(body, need, limitMs, optional); return r instanceof Error ? [] : r; };

	const hierarchy = (): Promise<string[] | Error> => memo('hierarchy', async () => {
		if (given.hierarchy) return given.hierarchy;
		const declared = await select(`SELECT ?p WHERE { ?p wdt:P31 wd:${TRANSITIVE_CLASS} }`, ['p']);
		if (declared instanceof Error) return declared;
		const inverse = await select(`SELECT ?p ?q WHERE { ?p wdt:P31 wd:${TRANSITIVE_CLASS} . ?p wdt:P1696 ?q . ?q wdt:P31 wd:${TRANSITIVE_CLASS} }`, ['p', 'q']);
		if (inverse instanceof Error) return inverse;
		const props = declared.map((r) => idOf(r.p));
		const ratio = new Map(await Promise.all(props.map(async (t): Promise<[string, number]> => {
			const r = await select(`SELECT (COUNT(DISTINCT ?s) AS ?sources) (COUNT(DISTINCT ?o) AS ?targets) WHERE { ?s wdt:${t} ?o }`, ['sources', 'targets'], 20000);
			return [t, r instanceof Error ? 0 : Number(r[0]?.sources ?? 0) / Math.max(1, Number(r[0]?.targets ?? 0))];
		})));
		let kept = props.filter((t) => ratio.get(t)! > 1);
		for (const { p, q } of inverse.map((r) => ({ p: idOf(r.p), q: idOf(r.q) }))) if (kept.includes(p) && kept.includes(q)) kept = kept.filter((t) => t !== (ratio.get(p)! < ratio.get(q)! ? p : q));
		return kept.sort((a, b) => ratio.get(b)! - ratio.get(a)!);
	});

	const recordProps = (): Promise<Set<string>> => memo('record', async () => {
		if (given.recordProps) return new Set(given.recordProps);
		const [wikimedia, citing, citingClasses] = await Promise.all([
			rows(`SELECT DISTINCT ?p WHERE { ?p wdt:P31/wdt:P279* wd:${RECORD_PROPERTY_CLASSES[0]} }`, ['p']),
			rows(`SELECT ?p ?c WHERE { ?p wdt:P31/wdt:P279* wd:${RECORD_PROPERTY_CLASSES[1]} . ?p wdt:P31 ?c }`, ['p', 'c']),
			rows(`SELECT ?c WHERE { ?c wdt:P279* wd:${RECORD_PROPERTY_CLASSES[1]} }`, ['c'])]);
		const only = new Set(citingClasses.map((r) => idOf(r.c))), classes = new Map<string, string[]>();
		for (const r of citing) (classes.get(idOf(r.p)) ?? classes.set(idOf(r.p), []).get(idOf(r.p))!).push(idOf(r.c));
		return new Set([...wikimedia.map((r) => idOf(r.p)), ...[...classes].filter(([, list]) => list.every((c) => only.has(c))).map(([p]) => p)]);
	});

	const listWeights = (): Promise<Map<string, number>> => memo('lists', async () => {
		if (given.propertyWeights) return new Map(Object.entries(given.propertyWeights));
		const [byProperty, all] = await Promise.all([
			rows(`SELECT ?p (COUNT(DISTINCT ?list) AS ?n) WHERE { ?list p:P360 ?st . ?st ?pq ?qv . ?p wikibase:qualifier ?pq } GROUP BY ?p`, ['p', 'n'], 30000),
			rows(`SELECT (COUNT(DISTINCT ?list) AS ?n) WHERE { ?list p:P360 ?st }`, ['n'], 30000)]);
		return new Map([...byProperty.map((r): [string, number] => [idOf(r.p), Number(r.n)]), [INSTANCE_OF, Number(all[0]?.n ?? 0)]]);
	});

	const internal = (): Promise<Set<string>> => memo('internal', async () => new Set(given.internalClasses ?? (await rows(`SELECT ?c WHERE { ?c wdt:P279* wd:${INTERNAL_CLASS} }`, ['c'])).map((r) => idOf(r.c))));

	async function things(ids: string[]): Promise<Map<string, Known> | Error> {
		const record = await recordProps();
		const out = new Map<string, Known>(ids.map((id) => [id, { id, items: new Map(), years: new Map() }]));
		const parts = await Promise.all(chunk([...new Set(ids)], 20).map((group) => select(`SELECT ?x ?p ?v WHERE { VALUES ?x { ${wd(group)} } ?x ?p ?v . FILTER(STRSTARTS(STR(?p), "http://www.wikidata.org/prop/direct/")) }`, ['x', 'p', 'v'])));
		const failed = parts.find((r) => r instanceof Error);
		if (failed) return failed;
		for (const r of parts.filter(answered).flat()) {
			const thing = out.get(idOf(r.x))!, p = idOf(r.p), v = idOf(r.v);
			if (record.has(p)) continue;
			if (/^Q\d+$/.test(v)) (thing.items.get(p) ?? thing.items.set(p, new Set()).get(p)!).add(v);
			else if (/^-?\d{4,}-\d\d-\d\dT/.test(r.v) && !Number.isNaN(yearOf(r.v))) (thing.years.get(p) ?? thing.years.set(p, []).get(p)!).push(yearOf(r.v));
		}
		return out;
	}

	async function labels(ids: string[]): Promise<Map<string, Name>> {
		const out = new Map<string, Name>();
		await Promise.all(chunk([...new Set(ids)].sort(), 400).map(async (group) => {
			for (const r of await rows(`SELECT ?x ?l ?d WHERE { VALUES ?x { ${wd(group)} } ?x rdfs:label ?l . FILTER(LANG(?l) = "en" || LANG(?l) = "mul") OPTIONAL { ?x schema:description ?d . FILTER(LANG(?d) = "en") } } ORDER BY ?x DESC(LANG(?l))`, ['x', 'l'])) out.set(idOf(r.x), { label: r.l, description: r.d ?? '' });
		}));
		return out;
	}

	/** The look of every id whose read was answered: the query gives a row for each id it is asked. An id is left out only when its read failed. */
	async function looks(ids: string[]): Promise<Map<string, FoundLook>> {
		const out = new Map<string, FoundLook>();
		await Promise.all(chunk([...new Set(ids)].sort(), 300).map(async (group) => {
			const found = await rows(`SELECT ?x (SAMPLE(?en) AS ?english) (SAMPLE(?mul) AS ?every) (SAMPLE(?title) AS ?article) (SAMPLE(?d) AS ?about) (SAMPLE(?img) AS ?picture) (SAMPLE(?n) AS ?editions) WHERE { VALUES ?x { ${wd(group)} } OPTIONAL { ?x rdfs:label ?en . FILTER(LANG(?en) = "en") } OPTIONAL { ?x rdfs:label ?mul . FILTER(LANG(?mul) = "mul") } OPTIONAL { ?page schema:about ?x ; schema:isPartOf <https://en.wikipedia.org/> ; schema:name ?title . } OPTIONAL { ?x schema:description ?d . FILTER(LANG(?d) = "en") } OPTIONAL { ?x wdt:P18 ?img } OPTIONAL { ?x wikibase:sitelinks ?n } } GROUP BY ?x LIMIT 2000`, ['x'], 20000);
			for (const r of found) {
				const id = idOf(r.x);
				const image = r.picture ? thumbnail(r.picture, 120) : undefined;
				const label = r.english ?? r.every ?? r.article ?? null;
				out.set(id, { label: label ?? '', description: r.about ?? '', named: !!label, title: r.article ?? null, fame: Number(r.editions ?? 0), ...(image ? { image } : {}) });
			}
		}));
		return out;
	}

	async function notable(values: string[]): Promise<Set<string>> {
		const out = new Set<string>();
		await Promise.all(chunk([...new Set(values)].sort(), 400).map(async (group) => {
			for (const r of await rows(`SELECT ?v WHERE { VALUES ?v { ${wd(group)} } ?v wdt:P910 ?c . }`, ['v'], 5000, true)) out.add(idOf(r.v));
		}));
		return out;
	}

	async function ancestorsAll(values: string[], limitMs = 8000): Promise<Ancestors> {
		const props = await hierarchy();
		if (props instanceof Error || !values.length) return new Map();
		const out: Ancestors = new Map(props.map((t) => [t, new Map()]));
		const parts = await Promise.all(chunk([...values].sort(), 300).map((group) => select(`SELECT ?v ?t ?a WHERE { VALUES ?v { ${wd(group)} } ${props.map((t) => `{ ?v wdt:${t}+ ?a . BIND("${t}" AS ?t) }`).join(' UNION ')} } LIMIT 100000`, ['v', 't', 'a'], limitMs, true)));
		const found = parts.filter(answered);
		if (found.length < parts.length) return ancestorsOf(values);
		for (const r of found.flat()) { const m = out.get(r.t), v = idOf(r.v); if (m) (m.get(v) ?? m.set(v, new Set()).get(v)!).add(idOf(r.a)); }
		return out;
	}

	/**
	 * How many things have each fact, counted only up to cap + 1, so no count costs more than reading cap + 1 rows.
	 * A count above cap, or one that failed, comes back as Infinity. All facts in a few queries.
	 */
	async function cappedCounts(facts: Fact[], cap: number, direct: (f: ItemFact) => boolean = () => false, withPaths = true): Promise<Map<Fact, number>> {
		const out = new Map<Fact, number>(facts.map((f) => [f, Infinity]));
		const pattern = (f: Fact) => (f.kind === 'item' && direct(f) ? `?x wdt:${f.p} wd:${f.v} .` : patternOf(f));
		const quick = facts.filter((f) => f.kind === 'item' && direct(f)), slow = withPaths ? facts.filter((f) => !quick.includes(f)) : [];
		await Promise.all([...chunk(quick, 60), ...chunk(slow, 15)].map(async (group) => {
			const branches = group.map((f, i) => `{ { SELECT (COUNT(*) AS ?n) WHERE { { SELECT ?x WHERE { ${pattern(f)} } LIMIT ${cap + 1} } } } BIND(${i} AS ?f) }`).join(' UNION ');
			const r = await select(`SELECT ?f ?n WHERE { ${branches} }`, ['f', 'n'], 3500, true);
			if (r instanceof Error) return;
			for (const row of r) { const n = Number(row.n); out.set(group[Number(row.f)], n > cap ? Infinity : n); }
		}));
		return out;
	}

	async function membersMany(sets: Fact[][], cap: number): Promise<Members> {
		const members: string[][] = sets.map(() => []), fame = new Map<string, number>();
		await Promise.all(chunk(sets.map((facts, i) => ({ facts, i })), 8).map(async (group) => {
			const branches = group.map(({ facts, i }) => `{ { SELECT ?x WHERE { ${where(facts)} } LIMIT ${cap} } BIND(${i} AS ?f) }`).join(' UNION ');
			const r = await select(`SELECT ?f ?x ?n WHERE { ${branches} OPTIONAL { ?x wikibase:sitelinks ?n } }`, ['f', 'x'], 20000);
			if (r instanceof Error) {
				await Promise.all(group.map(async ({ facts, i }) => { const m = await membersOf(facts, cap); if (!(m instanceof Error)) members[i] = m; }));
				return;
			}
			for (const row of r) { const id = idOf(row.x); if (!/^Q\d+$/.test(id)) continue; members[Number(row.f)].push(id); if (row.n) fame.set(id, Number(row.n)); }
		}));
		return { members, fame };
	}

	async function testFromThings(facts: Fact[], ids: string[], at: Map<string, number>, known: Ancestors = new Map(), size = ids.length, most = 150): Promise<Tested> {
		const bits = new Map<Fact, Bits>(facts.map((f) => [f, empty(size)]));
		const span = new Map<Fact, [number, number]>(), failed = new Set<Fact>();
		const props = [...new Set(facts.map((f) => f.p))].sort();
		const held = new Map<string, Map<string, Value[]>>();
		const parts = await Promise.all(chunk(ids, 800).map((part) => select(`SELECT ?x ?p ?v WHERE { VALUES ?x { ${wd(part)} } VALUES ?p { ${props.map((p) => 'wdt:' + p).join(' ')} } ?x ?p ?v . } LIMIT 300000`, ['x', 'p', 'v'], 20000)));
		const found = parts.filter(answered);
		if (found.length < parts.length) { for (const f of facts) failed.add(f); return { bits, span, failed }; }
		for (const r of found.flat()) {
			const p = idOf(r.p), x = idOf(r.x), m = held.get(p) ?? held.set(p, new Map()).get(p)!;
			const v = /^http:\/\/www\.wikidata\.org\/entity\/Q\d+$/.test(r.v) ? idOf(r.v) : /^-?\d{4,}-\d\d-\d\dT/.test(r.v) ? yearOf(r.v) : null;
			if (v !== null && !Number.isNaN(v)) (m.get(x) ?? m.set(x, []).get(x)!).push(v);
		}
		const under: Ancestors = new Map();
		const byHierarchy = new Map<string, Set<string>>();
		for (const f of facts) if (f.kind === 'item' && f.t) (byHierarchy.get(f.t) ?? byHierarchy.set(f.t, new Set()).get(f.t)!).add(f.v);
		await Promise.all([...byHierarchy].map(async ([t, wanted]) => {
			const m = new Map<string, Set<string>>(); under.set(t, m);
			const values = new Set<string>();
			for (const f of facts) if (f.kind === 'item' && f.t === t) for (const vs of (held.get(f.p) ?? new Map<string, Value[]>()).values()) for (const v of vs) if (typeof v === 'string') values.add(v);
			const unknown = new Map<string, number>();
			for (const f of facts) if (f.kind === 'item' && f.t === t) for (const vs of (held.get(f.p) ?? new Map<string, Value[]>()).values()) for (const v of vs) if (typeof v === 'string' && !wanted.has(v) && !known.get(t)?.has(v)) unknown.set(v, (unknown.get(v) ?? 0) + 1);
			for (const v of values) { const a = known.get(t)?.get(v); if (a) m.set(v, new Set([...a].filter((x) => wanted.has(x)))); }
			const common = most ? [...unknown].sort((a, b) => b[1] - a[1] || order(a[0], b[0])).slice(0, most).map(([v]) => v).sort() : [];
			if (!common.length) return;
			const r = await select(`SELECT ?m ?a WHERE { VALUES ?m { ${wd(common)} } VALUES ?a { ${wd([...wanted])} } ?m wdt:${t}+ ?a . } LIMIT 100000`, ['m', 'a'], 1200, true);
			if (r instanceof Error) return;
			for (const row of r) { const v = idOf(row.m); (m.get(v) ?? m.set(v, new Set()).get(v)!).add(idOf(row.a)); }
		}));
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
	}

	async function ancestorsOf(values: Iterable<string>): Promise<Ancestors> {
		const props = await hierarchy();
		if (props instanceof Error) return new Map();
		const out: Ancestors = new Map(props.map((t) => [t, new Map()]));
		await Promise.all(chunk([...values], 300).map(async (group) => {
			const which = await select(`SELECT DISTINCT ?t WHERE { VALUES ?v { ${wd(group)} } VALUES ?t { ${props.map((t) => 'wdt:' + t).join(' ')} } ?v ?t ?o }`, ['t'], 10000, true);
			const present = which instanceof Error ? props : which.map((r) => idOf(r.t));
			await Promise.all(present.map(async (t) => {
				for (const r of await rows(`SELECT ?v ?a WHERE { VALUES ?v { ${wd(group)} } ?v wdt:${t}+ ?a }`, ['v', 'a'], 15000, true)) {
					const v = idOf(r.v), m = out.get(t)!;
					(m.get(v) ?? m.set(v, new Set()).get(v)!).add(idOf(r.a));
				}
			}));
		}));
		return out;
	}

	async function count(facts: Fact[], limitMs = 2000): Promise<number> {
		const r = await select(`SELECT (COUNT(DISTINCT ?x) AS ?n) WHERE {\n${where(facts)}\n}`, ['n'], limitMs, true);
		return r instanceof Error ? Infinity : Number(r[0]?.n ?? 0);
	}

	const tooLarge = new Set<string>();
	async function sizesOf(facts: ItemFact[], also = ''): Promise<Map<ItemFact, number>> {
		const { p, t } = facts[0], nameOf = (f: ItemFact) => keyOf(f) + ' ' + also, sizes = new Map<ItemFact, number>(facts.map((f) => [f, Infinity]));
		const open = facts.filter((f) => !tooLarge.has(nameOf(f)));
		const ask = async (some: ItemFact[]): Promise<Map<string, number> | Error> => {
			const r = await select(`SELECT ?a (COUNT(DISTINCT ?x) AS ?n) WHERE { VALUES ?a { ${wd(some.map((f) => f.v))} } ?x wdt:${p}/wdt:${t}* ?a . ${also} } GROUP BY ?a`, ['a', 'n'], 2000, true);
			return r instanceof Error ? r : new Map<string, number>(r.map((row) => [idOf(row.a), Number(row.n)]));
		};
		const alone = async (f: ItemFact) => { const r = await ask([f]); if (r instanceof Error) { if (r instanceof TooSlow) tooLarge.add(nameOf(f)); } else sizes.set(f, r.get(f.v) ?? 0); };
		if (open.length === 1) await alone(open[0]);
		else if (open.length) {
			const byValue = await ask(open);
			if (byValue instanceof Error) await Promise.all(open.map(alone));
			else for (const f of open) sizes.set(f, byValue.get(f.v) ?? 0);
		}
		return sizes;
	}

	async function singleCounts(shared: Fact[]): Promise<Map<Fact, number>> {
		const single = new Map<Fact, number>();
		await Promise.all(groupsOf(shared).map(async (facts) => {
			if (facts[0].kind !== 'item') single.set(facts[0], await count(facts));
			else for (const [f, n] of await sizesOf(facts as ItemFact[])) single.set(f, n);
		}));
		return single;
	}

	async function membersOf(facts: Fact[], cap: number, limitMs = 30000): Promise<string[] | Error> {
		const r = await select(`SELECT DISTINCT ?x WHERE {\n${where(facts)}\n} LIMIT ${cap}`, ['x'], limitMs);
		return r instanceof Error ? r : r.map((row) => idOf(row.x));
	}

	async function famous(facts: Fact[], limit: number): Promise<string[]> {
		return [...new Set((await rows(`SELECT ?x ?n WHERE {\n${where(facts)}\n?x wikibase:sitelinks ?n .\n} ORDER BY DESC(?n) LIMIT ${limit}`, ['x'], 4000, true)).map((r) => idOf(r.x)))];
	}

	async function test(facts: Fact[], ids: string[], at: Map<string, number>, heavy: Set<Fact> = new Set(), size = ids.length): Promise<Tested> {
		const bits = new Map<Fact, Bits>(facts.map((f) => [f, empty(size)]));
		const span = new Map<Fact, [number, number]>(), failed = new Set<Fact>();
		await Promise.all(groupsOf(facts).flatMap((group) => chunk(ids, 3000).map(async (part) => {
			if (group[0].kind === 'item') {
				const { p, t } = group[0];
				const byValue = new Map<string, Bits>(group.map((f) => [(f as ItemFact).v, bits.get(f)!]));
				const wanted = wd(group.map((f) => (f as ItemFact).v));
				let found = group.some((f) => heavy.has(f)) ? null : await select(`SELECT DISTINCT ?x ?a WHERE { VALUES ?x { ${wd(part)} } VALUES ?a { ${wanted} } ?x wdt:${p}/wdt:${t}* ?a }`, ['x', 'a'], 2500, true);
				if (found === null || found instanceof Error) {
					// The endpoint sometimes plans this from the wrong end and runs out of time. Asking for the things' values
					// first, and then which of those values lie under the wanted ones, is always quick.
					const held = await select(`SELECT ?x ?m WHERE { VALUES ?x { ${wd(part)} } ?x wdt:${p} ?m }`, ['x', 'm'], 20000);
					if (held instanceof Error) { for (const f of group) failed.add(f); return; }
					const values = [...new Set(held.map((r) => idOf(r.m)).filter((m) => /^Q\d+$/.test(m)))].sort(), under = new Map<string, string[]>();
					const within = group.map((f) => 'wd:' + (f as ItemFact).v).join(', ');
					let broken = false;
					await Promise.all(chunk(values, 500).map(async (some) => {
						const r = await select(`SELECT ?m ?a WHERE { VALUES ?m { ${wd(some)} } ?m wdt:${t}* ?a . FILTER(?a IN (${within})) }`, ['m', 'a'], 20000);
						if (r instanceof Error) { broken = true; return; }
						for (const row of r) (under.get(idOf(row.m)) ?? under.set(idOf(row.m), []).get(idOf(row.m))!).push(row.a);
					}));
					if (broken) { for (const f of group) failed.add(f); return; }
					found = held.flatMap((r) => (under.get(idOf(r.m)) ?? []).map((a) => ({ x: r.x, a })));
				}
				for (const r of found) setBit(byValue.get(idOf(r.a))!, at.get(idOf(r.x))!);
			} else {
				const f = group[0];
				const r = await select(`SELECT ?x ?d WHERE { VALUES ?x { ${wd(part)} } ?x wdt:${f.p} ?d }`, ['x', 'd']);
				if (r instanceof Error) { failed.add(f); return; }
				let [lo, hi] = span.get(f) ?? [f.lo, f.hi];
				for (const row of r) {
					const y = yearOf(row.d); if (Number.isNaN(y)) continue;
					lo = Math.min(lo, y); hi = Math.max(hi, y);
					if (y >= f.lo && y <= f.hi) setBit(bits.get(f)!, at.get(idOf(row.x))!);
				}
				span.set(f, [lo, hi]);
			}
		})));
		return { bits, span, failed };
	}

	async function fameOf(ids: string[]): Promise<Map<string, number>> {
		const out = new Map<string, number>();
		await Promise.all(chunk(ids, 3000).map(async (part) => {
			for (const r of await rows(`SELECT ?x ?n WHERE { VALUES ?x { ${wd(part)} } ?x wikibase:sitelinks ?n }`, ['x', 'n'])) out.set(idOf(r.x), Number(r.n));
		}));
		return out;
	}

	async function fameSum(f: Fact): Promise<number | null> {
		const r = await select(`SELECT (SUM(?n) AS ?s) WHERE { { SELECT DISTINCT ?x WHERE { ${patternOf(f)} } } ?x wikibase:sitelinks ?n }`, [], 3000, true);
		return r instanceof Error ? null : Number(r[0]?.s ?? 0);
	}

	// Wikipedia's list articles state what they list ("is a list of" a class, P360) and its category items state what
	// they contain ("category contains", P4224), each with qualifiers for the conditions, e.g. "Category:Films directed
	// by Ridley Scott" contains films with director Ridley Scott. These rules are lists that people made.
	async function keptLists(values: string[], kinds = values, pairs: Condition[] | null = null): Promise<KeptList[]> {
		if (!values.length && !pairs?.length) return [];
		const out = new Map<string, KeptList>();
		if (pairs) {
			await Promise.all(chunk(pairs, 30).map(async (group) => {
				const found = await rows(`SELECT ?item ?st ?kind ?q ?w ?l ?page WHERE { VALUES (?pq ?v) { ${group.map(({ p, v }) => `(pq:${p} wd:${v})`).join(' ')} } ?st ?pq ?v . { ?item p:P4224 ?st . ?st ps:P4224 ?kind } UNION { ?item p:P360 ?st . ?st ps:P360 ?kind } ?st ?qq ?w . ?q wikibase:qualifier ?qq . OPTIONAL { ?item rdfs:label ?l . FILTER(LANG(?l) = "en") } OPTIONAL { ?page schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> } } LIMIT 50000`, ['item', 'st', 'kind', 'q', 'w'], 8000, true);
				for (const r of found) {
					const rule = out.get(r.st) ?? out.set(r.st, { item: idOf(r.item), label: r.l ?? '', url: r.page ?? null, kind: idOf(r.kind), conditions: [] }).get(r.st)!;
					const p = idOf(r.q), v = idOf(r.w);
					if (/^Q\d+$/.test(v) && !rule.conditions.some((c) => c.p === p && c.v === v)) rule.conditions.push({ p, v });
				}
			}));
			return [...out.values()].filter((r) => /^Q\d+$/.test(r.kind) && r.conditions.length);
		}
		const kindValues = wd([...new Set(kinds)].sort());
		await Promise.all(chunk([...new Set(values)].sort(), 60).map(async (group) => {
			const found = await rows(`SELECT ?item ?st ?kind ?q ?w ?l ?page WHERE { VALUES ?v { ${wd(group)} } VALUES ?kind { ${kindValues} } { ?item p:P4224 ?st . ?st ps:P4224 ?kind } UNION { ?item p:P360 ?st . ?st ps:P360 ?kind } ?st ?pq ?v . ?pp wikibase:qualifier ?pq . ?st ?qq ?w . ?q wikibase:qualifier ?qq . OPTIONAL { ?item rdfs:label ?l . FILTER(LANG(?l) = "en") } OPTIONAL { ?page schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> } } LIMIT 50000`, ['item', 'st', 'kind', 'q', 'w'], 20000);
			for (const r of found) {
				const rule = out.get(r.st) ?? out.set(r.st, { item: idOf(r.item), label: r.l ?? '', url: r.page ?? null, kind: idOf(r.kind), conditions: [] }).get(r.st)!;
				const p = idOf(r.q), v = idOf(r.w);
				if (/^Q\d+$/.test(v) && !rule.conditions.some((c) => c.p === p && c.v === v)) rule.conditions.push({ p, v });
			}
		}));
		return [...out.values()].filter((r) => /^Q\d+$/.test(r.kind) && r.conditions.length);
	}

	/** @param most categories with more articles are skipped */
	async function sharedCategories(ids: string[], route: 'api' | 'mwapi' = 'api', most = 1000, known: Map<string, string> | null = null): Promise<Category[]> {
		const found = known ? [] : await rows(`SELECT ?x ?title WHERE { VALUES ?x { ${wd(ids)} } ?page schema:about ?x ; schema:isPartOf <https://en.wikipedia.org/> ; schema:name ?title . }`, ['x', 'title'], 10000);
		const titles = known ?? new Map<string, string>(found.map((r) => [idOf(r.x), r.title]));
		if (titles.size < ids.length || ids.length < 2) return [];
		const quote = (t: string) => '"' + t.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
		const per = new Map<string, Set<string>>();
		if (route === 'mwapi') {
			const r = await select(`SELECT ?title ?category WHERE { VALUES ?title { ${[...titles.values()].map(quote).join(' ')} } SERVICE wikibase:mwapi { bd:serviceParam wikibase:endpoint "en.wikipedia.org" ; wikibase:api "Categories" ; mwapi:titles ?title ; mwapi:clshow "!hidden" ; mwapi:cllimit "max" . ?category wikibase:apiOutput mwapi:category . } }`, ['title'], 15000);
			if (r instanceof Error) return [];
			for (const row of r) if (row.category !== undefined) (per.get(row.title) ?? per.set(row.title, new Set()).get(row.title)!).add(row.category);
		} else {
			let next: Continue = {};
			for (let page = 0; page < 5; page++) {
				const j = await get(WIKIPEDIA_API + '?' + new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', origin: '*', prop: 'categories', clshow: '!hidden', cllimit: 'max', titles: [...titles.values()].join('|'), ...next }), CATEGORIES);
				if (j instanceof Error) return [];
				for (const pg of j.query.pages) for (const c of pg.categories) (per.get(pg.title) ?? per.set(pg.title, new Set()).get(pg.title)!).add(c.title);
				if (!j.continue) break;
				next = j.continue;
			}
		}
		const sets = [...titles.values()].map((t) => per.get(t) ?? new Set<string>());
		const shared = [...sets[0]].filter((c) => sets.every((set) => set.has(c)) && isSetCategory(c)).sort();
		// A category holds its own main article ("Galilean moons" in Category:Galilean moons) and often a list article
		// ("List of moons of Jupiter"). Neither is a member of the list the category names, so both stay out.
		const name = (title: string) => title.replace(/^Category:/, '').toLowerCase();
		// The main article can be the singular of the category's name: "Big cat" in Category:Big cats.
		const forms = (title: string) => { const n = name(title); return [n, n.replace(/es$/, ''), n.replace(/s$/, '')]; };
		const member = (pageTitle: string, categoryTitle: string) => !forms(categoryTitle).includes(pageTitle.toLowerCase()) && !/^lists? of /i.test(pageTitle);
		const out = await Promise.all(shared.slice(0, 8).map(async (title) => {
			const members = new Set<string>();
			if (route === 'mwapi') {
				const r = await select(`SELECT ?item ?page WHERE { SERVICE wikibase:mwapi { bd:serviceParam wikibase:endpoint "en.wikipedia.org" ; wikibase:api "Generator" ; mwapi:generator "categorymembers" ; mwapi:gcmtitle ${quote(title)} ; mwapi:gcmnamespace "0" ; mwapi:gcmlimit "max" . ?item wikibase:apiOutputItem mwapi:item . ?page wikibase:apiOutput mwapi:title . } } LIMIT ${most + 1}`, [], 15000);
				if (r instanceof Error) return null;
				for (const row of r) if (row.item && member(row.page ?? '', title)) members.add(idOf(row.item));
			} else {
				let next: Continue = {};
				for (let page = 0; page < Math.ceil(most / 500) + 1; page++) {
					const j = await get(WIKIPEDIA_API + '?' + new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', origin: '*', generator: 'categorymembers', gcmtitle: title, gcmnamespace: '0', gcmlimit: 'max', prop: 'pageprops', ppprop: 'wikibase_item', ...next }), CATEGORY_MEMBERS);
					if (j instanceof Error) return null;
					for (const pg of j.query.pages) if (pg.pageprops.wikibase_item && member(pg.title, title)) members.add(pg.pageprops.wikibase_item);
					if (!j.continue || members.size > most) break;
					next = j.continue;
				}
			}
			if (members.size > most || !ids.every((id) => members.has(id))) return null;
			return { title, url: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(title.replace(/ /g, '_')), members: [...members].filter((id) => /^Q\d+$/.test(id)).sort() };
		}));
		return (out.filter(Boolean) as Category[]).sort((a, b) => a.members.length - b.members.length).slice(0, 4);
	}

	// English Wikipedia's prefix search ranks by how much people read each article, so it answers which "Alien" a person
	// most likely means. Wikidata's own search fills in things with no English article. Disambiguation pages are left out.
	async function searchNames(text: string, limit = 8, withWikipedia = true): Promise<Hit[] | Error> {
		const [wiki, data] = await Promise.all([
			!withWikipedia ? new Error('not asked') : get(WIKIPEDIA_API + '?' + new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', origin: '*', generator: 'prefixsearch', gpssearch: text, gpslimit: String(limit), redirects: '1', prop: 'pageprops|description|pageimages', ppprop: 'wikibase_item|disambiguation', piprop: 'thumbnail', pithumbsize: '60' }), PAGE_SEARCH),
			api({ action: 'wbsearchentities', search: text, language: 'en', uselang: 'en', type: 'item', limit: String(limit) }, ENTITY_SEARCH),
		]);
		if (wiki instanceof Error && data instanceof Error) return wiki;
		const out: Hit[] = [];
		const pages = wiki instanceof Error ? [] : [...wiki.query.pages].sort((a, b) => a.index - b.index);
		// When the exact name is a disambiguation page, as "Io" and "Mercury" are, prefix search ranks only by reading
		// and leaves out the meanings named exactly that: "Io" brings iOS and Iowa but not the moon. Full-text search
		// ranks "Io (moon)" and "Io (mythology)" near the top, so those meanings lead the list.
		const bare = (title: string) => title.replace(/\s*\([^)]*\)$/, '').trim().toLowerCase();
		const wanted = text.trim().toLowerCase();
		if (withWikipedia && pages.some((page) => page.pageprops.disambiguation !== null && page.title.toLowerCase() === wanted)) {
			const found = await get(WIKIPEDIA_API + '?' + new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', origin: '*', generator: 'search', gsrsearch: text, gsrlimit: String(limit), redirects: '1', prop: 'pageprops|description|pageimages', ppprop: 'wikibase_item|disambiguation', piprop: 'thumbnail', pithumbsize: '60' }), PAGE_SEARCH);
			const meanings = found instanceof Error ? [] : [...found.query.pages].sort((a, b) => a.index - b.index).filter((page) => bare(page.title) === wanted);
			pages.unshift(...meanings);
		}
		for (const page of pages) {
			const id = page.pageprops.wikibase_item;
			if (!id || page.pageprops.disambiguation !== null || /^disambiguation/i.test(page.description) || out.some((x) => x.id === id)) continue;
			out.push({ id, label: page.title, description: page.description, ...(page.thumbnail.source ? { image: page.thumbnail.source } : {}) });
		}
		for (const s of data instanceof Error ? [] : data.search) {
			if (out.some((x) => x.id === s.id) || /disambiguation page/i.test(s.description ?? '')) continue;
			out.push({ id: s.id, label: s.label ?? s.display.label.value ?? s.id, description: s.description ?? s.display.description.value ?? '' });
		}
		return out.slice(0, limit + 2);
	}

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
	async function columns(rows_: TypedRow[]): Promise<Column[] | Error> {
		const width = Math.max(0, ...rows_.map((r) => r.cells.length)); if (!width) return [];
		let failure: Error | null = null;
		const fetched = async <K extends string>(body: string, need: readonly K[], limitMs?: number): Promise<Bound<K>[]> => { const r = await select(body, need, limitMs); if (!(r instanceof Error)) return r; failure ??= r; return []; };
		const words = await fetched(`SELECT (COUNT(DISTINCT ?p) AS ?n) WHERE { VALUES ?e { ${wd(rows_.map((r) => r.id))} } ?e ?p ?o . FILTER(STRSTARTS(STR(?p), "${DIRECT}")) }`, ['n']);
		const vocabulary = Number(words[0]?.n ?? 100);
		const found = await Promise.all(Array.from({ length: width }, async (_, j): Promise<Column> => {
			const filled = rows_.filter((r) => r.cells[j]); if (!filled.length) return { kind: null, candidates: [], constant: null };
			const kind = filled[0].cells[j]!.kind, same = filled.filter((r) => r.cells[j]!.kind === kind), candidates: Candidate[] = [];
			const valueOf = (r: TypedRow) => (kind === 'item' ? (r.cells[j] as ItemCell).id : String((r.cells[j] as YearCell).year)), wanted = new Set(same.map((r) => r.id + ' ' + valueOf(r)));
			const es = wd(same.map((r) => r.id)), vs = kind === 'item' ? wd([...new Set(same.map(valueOf))]) : [...new Set(same.map(valueOf))].join(', ');
			await Promise.all(((kind === 'item' ? ['out', 'in', 'out2'] : ['year']) satisfies Path['shape'][]).map(async (shape) => {
				const seen = new Map<string, { key: string[]; rows: Set<string> }>();
				for (const r of await fetched(shapes[shape].find(es, vs), ['e', 'p', 'v'], 20000)) {
					if (!wanted.has(idOf(r.e) + ' ' + idOf(r.v))) continue;
					const key = [r.p, r.q].filter((k): k is string => !!k).map(idOf), k = key.join('/'); (seen.get(k) ?? seen.set(k, { key, rows: new Set() }).get(k)!).rows.add(idOf(r.e));
				}
				for (const { key, rows: held } of seen.values()) if (held.size === same.length) candidates.push({ shape, key } as Candidate);
			}));
			await Promise.all(candidates.map(async (c) => {
				const fan = await fetched(`SELECT ?x (COUNT(DISTINCT ?v) AS ?n) WHERE { VALUES ?x { ${wd(same.map((r) => r.id))} } ${hop(c)} } GROUP BY ?x`, ['n'], 20000);
				c.bits = shapes[c.shape].steps * Math.log2(Math.max(2, vocabulary)) + shapes[c.shape].back + fan.reduce((sum, r) => sum + Math.log2(Math.max(1, Number(r.n))), 0);
			}));
			const use = (c: Candidate) => STATIC_WEIGHTS[c.key[c.key.length - 1]] ?? 0;
			const age = (c: Candidate) => c.key.reduce((sum, p) => sum + Number(p.slice(1)), 0);
			candidates.sort((a, b) => a.bits - b.bits || use(b) - use(a) || age(a) - age(b) || order(a.key.join('/'), b.key.join('/')));
			const constant = kind === 'item' && same.length > 1 && same.every((r) => (r.cells[j] as ItemCell).id === (same[0].cells[j] as ItemCell).id) ? (same[0].cells[j] as ItemCell).id : null;
			return { kind, candidates, constant };
		}));
		return failure ?? found;
	}

	/**
	 * The cells of one column for many things: id -> values, each with the item that holds the statement, so every value
	 * can link to its source. A thing with no value has no cells. A thing whose cells could not be read is left out.
	 */
	async function fill(ids: string[], path: Path): Promise<Map<string, Filled[]>> {
		const out = new Map<string, Filled[]>();
		const holderOf = (x: string, v: string, m: string) => (path.shape === 'in' ? v : path.shape === 'out2' ? m : x);
		const query = path.shape === 'out2'
			? (part: string[]) => `SELECT ?x ?v ?m WHERE { VALUES ?x { ${wd(part)} } ?x wdt:${path.key[0]} ?m . ?m wdt:${path.key[1]} ?v . }`
			: (part: string[]) => `SELECT ?x ?v WHERE { VALUES ?x { ${wd(part)} } ${hop(path)} }`;
		await Promise.all(chunk([...new Set(ids)].sort(), 400).map(async (part) => {
			const found = await select(query(part), ['x'], 20000);
			if (found instanceof Error) return;
			for (const id of part) out.set(id, []);
			for (const r of found) {
				const id = idOf(r.x), v = path.shape === 'year' ? r.v ?? '' : idOf(r.v ?? '');
				const list = out.get(id) ?? out.set(id, []).get(id)!;
				if (!list.some((c) => c.value === v)) list.push({ value: v, item: path.shape !== 'year' && /^Q\d+$/.test(v), holder: holderOf(id, v, r.m ? idOf(r.m) : id), property: path.key[path.key.length - 1] });
			}
		}));
		return out;
	}

	async function linked(pairs: [string, TypedCell][]): Promise<Set<string>> {
		const out = new Set<string>(), items = pairs.filter(([, c]) => c.kind === 'item'), years = pairs.filter(([, c]) => c.kind === 'year');
		const groups = (list: [string, TypedCell][]) => chunk([...new Set(list.map(([x]) => x))].sort(), 300);
		const values = wd([...new Set(items.map(([, c]) => (c as ItemCell).id))].sort()), wantedYears = [...new Set(years.map(([, c]) => (c as YearCell).year))].sort().join(', ');
		await Promise.all([
			...groups(items).flatMap((part) => ['?x ?p ?v', '?v ?p ?x'].map(async (triple) => { for (const r of await rows(`SELECT DISTINCT ?x ?v WHERE { VALUES ?x { ${wd(part)} } VALUES ?v { ${values} } ${triple} . FILTER(${direct('?p')}) }`, ['x', 'v'], 15000)) out.add(idOf(r.x) + ' ' + idOf(r.v)); })),
			...groups(years).map(async (part) => { for (const r of await rows(`SELECT DISTINCT ?x ?y WHERE { VALUES ?x { ${wd(part)} } ?x ?p ?d . FILTER(${direct('?p')} && isLiteral(?d)) BIND(YEAR(?d) AS ?y) FILTER(?y IN (${wantedYears})) }`, ['x', 'y'], 15000)) out.add(idOf(r.x) + ' ' + r.y); }),
		]);
		return out;
	}

	async function commonProperties(ids: string[]): Promise<Common[] | Error> {
		if (!ids.length) return [];
		const found = await select(`SELECT ?p (COUNT(DISTINCT ?x) AS ?n) WHERE { VALUES ?x { ${wd(ids)} } ?x ?d ?v . ?p wikibase:directClaim ?d . ?p wikibase:propertyType ?type . FILTER(?type IN (wikibase:WikibaseItem, wikibase:Time, wikibase:Quantity)) } GROUP BY ?p`, ['p', 'n'], 15000);
		if (found instanceof Error) return found;
		return found.map((r) => ({ p: idOf(r.p), n: Number(r.n) })).sort((a, b) => b.n - a.n || order(a.p, b.p));
	}

	return { hierarchy, recordProps, listWeights, internal, things, labels, looks, ancestorsOf, count, sizesOf, singleCounts, membersOf, famous, test, fameOf, fameSum, keptLists, notable, sharedCategories, ancestorsAll, cappedCounts, membersMany, testFromThings, searchNames, columns, fill, hop, linked, commonProperties };
}

export type Reader = ReturnType<typeof createReader>;
