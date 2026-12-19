import { and, empty as emptyBits, getBit, hash, members, same, setBit, sizeOf, subset } from './bits.ts';
import { factsOf, groupsOf, INSTANCE_OF, keyOf, keyOfList, order } from './facts.ts';
import { STATIC_WEIGHTS } from './weights.ts';
import { RATING_PROPS } from './static.ts';
import type { Bits } from './bits.ts';
import type { Fact, ItemFact, Known } from './facts.ts';
import type { Ancestors, FoundLook, KeptList, Reader } from './wikidata.ts';

const RATINGS = new Set(RATING_PROPS);

export interface Kept { label: string; url: string | null; conditions?: Fact[]; narrowed?: boolean }

export type ListParts =
	| { base: number; props: number; obscure: number; unkept: number; category?: undefined }
	| { base: number; props: number; category: true; obscure?: undefined; unkept?: undefined };

export interface ListDef {
	key: string; facts: Fact[]; implied: Fact[]; set: Bits; size: number; loaded: boolean;
	prior: number; sampling: number; ranks: number[]; parts: ListParts; kept: Kept | null; kind: Fact | null;
	group: 'kept' | 'mixed' | 'other'; category?: { title: string; url: string; size: number }; memberIds?: Set<string>;
}

export interface SpaceNotes { index: number; lists: number; truncated: boolean; untested: number; seeds: number; large: number; kept: number; rules: number; categories: string[] }

export interface Space {
	named: string[]; known: Map<string, Known>; shared: Fact[]; single: Map<Fact, number>;
	index: string[]; at: Map<string, number>; fame: Map<string, number>; has: Map<Fact, Bits>;
	usable: Fact[]; lists: ListDef[]; kinds: Fact[]; cost: (f: Fact) => number; natural?: (f: Fact) => number; notes: Partial<SpaceNotes>;
}

export interface ProvisionalList { key: string; facts: Fact[]; size: number; kind: ItemFact | null; kept: null; score: number }

interface AtStart { stage: 'start'; known?: undefined; shared?: undefined; single?: undefined; provisional?: undefined; seeds?: undefined; things?: undefined; index?: undefined; fame?: undefined }
interface AtThings extends Omit<AtStart, 'stage' | 'known'> { stage: 'things'; known: Map<string, Known> }
interface AtShared extends Omit<AtThings, 'stage' | 'shared'> { stage: 'shared'; shared: Fact[] }
interface AtCounted extends Omit<AtShared, 'stage' | 'single' | 'provisional'> { stage: 'counted'; single: Map<Fact, number>; provisional: () => ProvisionalList[] }
interface AtLoading extends Omit<AtCounted, 'stage' | 'seeds'> { stage: 'loading'; seeds: number }
interface AtTesting extends Omit<AtLoading, 'stage' | 'things' | 'index' | 'fame'> { stage: 'testing'; things: number; index: string[]; fame: Map<string, number> }
export type Progress = AtStart | AtThings | AtShared | AtCounted | AtLoading | AtTesting;

export type ProgressReport =
	| [stage: 'things', read: Pick<AtThings, 'known'>]
	| [stage: 'shared', read: Pick<AtShared, 'known' | 'shared'>]
	| [stage: 'counted', read: Pick<AtCounted, 'known' | 'shared' | 'single' | 'provisional'>]
	| [stage: 'loading', read: Pick<AtLoading, 'known' | 'shared' | 'single' | 'seeds'>]
	| [stage: 'testing', read: Pick<AtTesting, 'known' | 'shared' | 'single' | 'things' | 'index' | 'fame'>];
export type OnProgress = (...report: ProgressReport) => void;

type Extent = Pick<ListDef, 'facts' | 'set' | 'size' | 'loaded'>;
interface PairSize { facts: Fact[]; n: number }
interface KeptBy { rule: KeptList; leads: Fact[]; set: Bits; conditionLeads: Fact[]; conditionFacts: ItemFact[] }

export interface SpaceOptions {
	factCap: number; universeCap: number; readingCap: number; pairs: boolean; loadOrder: 'rare' | 'natural'; prior: 'lists' | 'kept';
	keptBits: number; mixedBits: number; alpha: number; generalized: number; generalizedAlways: boolean; vagueBits: number; keptBonus: number;
	sampling: 'uniform' | 'fame' | 'rank'; uniformShare: number; dropTiny: boolean; categories: false | 'api' | 'mwapi';
	fast: boolean; deepTest: boolean; categoryBits: number; tinyBits: number; obscureBits: number; unkeptBits: number; ratingBits: number; shelfKeep: number;
}

export const DEFAULTS: SpaceOptions = {
	factCap: 3000, // a fact with at most this many members can be loaded whole
	universeCap: 1500, // at most this many things are loaded in all
	readingCap: 3000, // at most this many candidate lists are kept
	pairs: true, // also load each shared class joined with one other large fact
	loadOrder: 'natural', // 'rare': rarest facts first (the first engine); 'natural': the most natural facts first
	prior: 'kept', // 'lists': the first engine's prior; 'kept': favor lists people keep on Wikipedia
	// The 'kept' prior. A list costs what it takes to state it (its kind, how many conditions, and each condition), less
	// a bonus when people made such a list: keptBits when a Wikipedia list or category states its rule, mixedBits when each
	// of its conditions appears in some such rule (an intersection of two categories, as in QUEST). The costs are then
	// made into chances that sum to one over all lists, so "something else" has a fixed share beside them.
	keptBits: 3,
	mixedBits: 2,
	alpha: 0.1, // how strongly a property's use in Wikipedia's rules decides the cost of a condition
	generalized: 2, // bits for a condition the named things reach only through a hierarchy other than subclass
	generalizedAlways: true, // charge those bits for a value reached through subclass too, e.g. an award's superclass
	vagueBits: 0, // bits for a condition too common to count, e.g. "award received: concrete object"
	keptBonus: 8, // for loading order only: bits taken off a fact that some kept rule uses
	// How named things are drawn from a list: 'uniform' (Tenenbaum's size principle), 'fame' (in proportion to Wikipedia
	// editions), or 'rank': mostly the best-known members first, the r-th best known with weight 1/r, and with a small
	// share (uniformShare) drawn uniformly. Under 'rank' two famous films are as likely from 40 films as from 8, as long
	// as they are among the best known of each, which is what people do when they name a few things (D4).
	sampling: 'rank',
	uniformShare: 0.1,
	dropTiny: true, // leave out lists that hold nothing beyond the named things
	categories: 'api', // also take lists from the Wikipedia categories all named things share: false, 'api' or 'mwapi'
	// The quick way to read a space: about six round trips of batched, bounded queries. Facts with more than factCap
	// members are never counted or loaded, since a list that large is never the one a person names two things from.
	fast: true,
	deepTest: false, // with fast: also ask which values of the loaded things lie under the shared ones (one more round trip)
	categoryBits: 2, // the cost of stating a category's rule, beyond its kind and one condition
	tinyBits: 3, // charged to a list with only one member beyond the named things
	obscureBits: 0, // charged for each condition whose value has no Wikipedia category and that no kept rule names
	unkeptBits: 1, // charged for each condition that no Wikipedia list or category states as a rule
	ratingBits: 20, // charged for each condition on a content rating property (static.js RATING_PROPS)
	shelfKeep: 0.8, // a shared category is narrowed to the shared class only when that keeps under this share of it;
	// 1 keeps both copies (s19)
};

export async function buildSpace(read: Reader, named: string[], options: Partial<SpaceOptions> = {}, onProgress: OnProgress = () => {}): Promise<Space | Error> {
	const o = { ...DEFAULTS, ...options };
	const looked = o.fast ? read.looks(named) : null;
	const categories = !o.categories ? Promise.resolve([])
		: o.fast ? looked!.then((l) => read.sharedCategories(named, o.categories as 'api' | 'mwapi', 1000, new Map(named.filter((id) => l.get(id)?.title).map((id) => [id, l.get(id)!.title!]))))
			: read.sharedCategories(named, o.categories);
	const loaded = await read.things(named);
	if (loaded instanceof Error) return loaded;
	const yes = named.map((id) => loaded.get(id)).filter(Boolean) as Known[];
	onProgress('things', { known: loaded });
	const values = new Set(yes.flatMap((thing) => [...thing.items.values()].flatMap((s) => [...s])));
	const anc = await (o.fast ? read.ancestorsAll([...values]) : read.ancestorsOf(values));
	const shared = await sharedFacts(read, yes, anc, o.fast);
	onProgress('shared', { known: loaded, shared });
	const empty: Space = { named, known: loaded, shared, single: new Map(), index: [], at: new Map(), fame: new Map(), has: new Map(), usable: [], lists: [], kinds: [], cost: () => 0, notes: {} };
	if (!shared.length) return empty;

	const outrightly = (f: Fact) => f.kind === 'item' && yes.every((thing) => thing.items.get(f.p)?.has(f.v));
	const notableValues = o.obscureBits ? read.notable(shared.filter((f) => f.kind === 'item').map((f) => f.v)) : Promise.resolve(new Set<string>());
	const [single, listed, early] = await Promise.all([
		o.fast ? read.cappedCounts(shared, o.factCap, outrightly, false) : read.singleCounts(shared),
		o.prior === 'lists' ? read.listWeights() : Promise.resolve(new Map(Object.entries(STATIC_WEIGHTS))),
		o.prior === 'kept' && !o.fast ? read.keptLists([...new Set(shared.filter((f) => f.kind === 'item').map((f) => f.v))], kindsOf(shared)) : Promise.resolve(null),
	]);
	const rulesLater = o.prior === 'kept' && o.fast
		? read.keptLists([], [], shared.filter((f) => f.kind === 'item' && f.p !== INSTANCE_OF && (outrightly(f) || Number.isFinite(single.get(f)))).map((f) => ({ p: f.p, v: (f as ItemFact).v })))
		: null;
	let rules = early ?? [];
	onProgress('counted', { known: loaded, shared, single, provisional: () => provisional(shared, single, natural, o) });

	const byProperty = new Map<string, Set<string>>();
	const offer = (p: string, k: string) => (byProperty.get(p) ?? byProperty.set(p, new Set()).get(p)!).add(k);
	for (const thing of yes) { for (const [k, f] of factsOf(thing, anc)) offer(f.p, k); for (const p of thing.years.keys()) offer(p, p); }
	const mass = [...byProperty.keys()].reduce((sum, p) => sum + (listed.get(p) ?? 0) + 1, 0);
	const nameBits = (f: Fact) => Math.log2(mass / ((listed.get(f.p) ?? 0) + 1)) + Math.log2(byProperty.get(f.p)?.size ?? 1);
	let span = new Map<Fact, [number, number]>();
	const cost = (f: Fact) => {
		if (f.kind === 'item') return nameBits(f);
		const [lo, hi] = span.get(f) ?? [f.lo, f.hi];
		const y = hi - lo + 1;
		return nameBits(f) + Math.log2(Math.max(2, (y * (y + 1)) / 2));
	};
	let keptValues = new Set(rules.flatMap((r) => r.conditions.map((c) => c.p + '=' + c.v)));
	const isKeptValue = (f: Fact) => f.kind === 'item' && keptValues.has(f.p + '=' + f.v);
	const outright = (f: Fact) => f.kind === 'item' && yes.every((thing) => thing.items.get(f.p)?.has(f.v));
	const conditionUses = [...listed].reduce((sum, [p, n]) => sum + (p === INSTANCE_OF ? 0 : n), 0) || 1;
	const perProperty = new Map<string, number>(); for (const f of shared) perProperty.set(f.p, (perProperty.get(f.p) ?? 0) + 1);
	const sharedClassCount = shared.filter((f) => f.kind === 'item' && f.p === INSTANCE_OF).length;
	const kindCost = Math.log2(Math.max(2, sharedClassCount));
	const COUNT_BITS = [1.2, 1.3, 3.1, 5, 7, 9, 11, 13];
	const conditionParts = (f: Fact) => {
		const uses = f.p === INSTANCE_OF ? 1500 : listed.get(f.p) ?? 0;
		let rest = Math.log2(Math.max(1, perProperty.get(f.p) ?? 1));
		if (f.kind === 'year') { const [lo, hi] = span.get(f) ?? [f.lo, f.hi]; const y = hi - lo + 1; rest += Math.log2(Math.max(2, (y * (y + 1)) / 2)); }
		else if (!outright(f) && (f.t !== 'P279' || o.generalizedAlways)) rest += o.generalized;
		if (!Number.isFinite(sizeOfFact(f))) rest += o.vagueBits;
		if (RATINGS.has(f.p)) rest += o.ratingBits;
		return { props: Math.log2(conditionUses / (uses + 1)), rest };
	};
	const conditionCost = (f: Fact) => { const c = conditionParts(f); return o.alpha * c.props + c.rest; };
	const natural = o.prior === 'kept'
		? (f: Fact) => (f.kind === 'item' && f.p === INSTANCE_OF ? kindCost : conditionCost(f) - (isKeptValue(f) ? o.keptBonus : 0))
		: (f: Fact) => cost(f);

	const sizeOfFact = (f: Fact) => single.get(f) ?? Infinity;
	const loadFirst = o.loadOrder === 'rare'
		? [...shared].sort((a, b) => sizeOfFact(a) - sizeOfFact(b) || 0)
		: [...shared].sort((a, b) => natural(a) - natural(b) || sizeOfFact(a) - sizeOfFact(b) || order(keyOf(a), keyOf(b)));
	const rareFirst = [...shared].sort((a, b) => sizeOfFact(a) - sizeOfFact(b) || 0);
	let room = o.universeCap;
	const seeds: Fact[][] = [];
	for (const f of loadFirst) { const n = sizeOfFact(f); if (n <= o.factCap && n <= room) { seeds.push([f]); room -= n; } }
	const large = rareFirst.filter((f) => !seeds.some((s) => s[0] === f));
	const counted = large.filter((f) => Number.isFinite(sizeOfFact(f)));
	onProgress('loading', { known: loaded, shared, single, seeds: seeds.length });

	const kinds = o.pairs && !o.fast ? large.filter((f) => f.kind === 'item' && f.p === INSTANCE_OF) : [];
	const conditions = counted.filter((f) => !kinds.includes(f)), pairSizes: PairSize[] = [];
	let quickFame = new Map<string, number>();
	const [seedMembers, samples] = await Promise.all([
		o.fast ? read.membersMany(seeds, o.factCap + 1).then((r) => { quickFame = r.fame; return r.members; })
			: Promise.all(seeds.map(async (s) => { const m = await read.membersOf(s, o.factCap + 1); return m instanceof Error ? [] : m; })),
		o.fast ? Promise.resolve([]) : Promise.all(counted.map((f) => read.famous([f], 40))),
		Promise.all(kinds.flatMap((kind) => groupsOf(conditions).map(async (facts) => {
			if (facts[0].kind !== 'item') { const n = await read.count([kind, facts[0]]); if (Number.isFinite(n)) pairSizes.push({ facts: [kind, facts[0]], n }); return; }
			for (const [f, n] of await read.sizesOf(facts as ItemFact[], `?x wdt:${kind.p}/wdt:${(kind as ItemFact).t}* wd:${(kind as ItemFact).v} .`)) if (n > 0 && Number.isFinite(n)) pairSizes.push({ facts: [kind, f], n });
		}))),
	]);
	const pairOrder = o.loadOrder === 'rare'
		? (x: PairSize, y: PairSize) => x.n - y.n || order(keyOf(x.facts[1]), keyOf(y.facts[1])) || order(keyOf(x.facts[0]), keyOf(y.facts[0]))
		: (x: PairSize, y: PairSize) => natural(x.facts[1]) - natural(y.facts[1]) || x.n - y.n || order(keyOf(x.facts[1]), keyOf(y.facts[1])) || order(keyOf(x.facts[0]), keyOf(y.facts[0]));
	pairSizes.sort(pairOrder);
	const pairSeeds: Fact[][] = [];
	for (const { facts, n } of pairSizes) if (n > 0 && n <= o.factCap && n <= room) { pairSeeds.push(facts); room -= n; }
	seeds.push(...pairSeeds);
	seedMembers.push(...await Promise.all(pairSeeds.map(async (s) => { const m = await read.membersOf(s, o.factCap + 1); return m instanceof Error ? [] : m; })));
	let joined: Fact[] | null = null;
	for (let k = 2; !o.fast && seeds.length === 0 && k <= Math.min(counted.length, 5); k++) {
		const facts = counted.slice(0, k), found = await read.membersOf(facts, o.universeCap + 1, 8000);
		if (found instanceof Error) break;
		if (found.length <= o.universeCap) { joined = facts; seeds.push(facts); seedMembers.push(found); break; }
	}
	const shelves = await categories;
	const index = [...new Set([...named, ...seedMembers.flat(), ...samples.flat(), ...shelves.flatMap((c) => c.members)])].sort();
	const at = new Map(index.map((id, i) => [id, i]));
	onProgress('testing', { known: loaded, shared, single, things: index.length, index, fame: quickFame });

	const heavy = new Set(shared.filter((f) => !Number.isFinite(sizeOfFact(f))));
	const namedLooks = looked ? await looked : new Map<string, FoundLook>();
	const [{ bits: has, span: spans, failed }, fame, sums] = await Promise.all([
		o.fast ? read.testFromThings(shared, index, at, anc, index.length, o.deepTest ? 150 : 0) : read.test(shared, index, at, heavy),
		o.fast
			? read.fameOf(index.filter((id) => !quickFame.has(id) && !namedLooks.has(id))).then((rest) => new Map([...rest, ...quickFame, ...[...namedLooks].map(([id, l]): [string, number] => [id, l.fame ?? 0])]))
			: read.fameOf(index),
		o.sampling === 'fame' ? Promise.all(counted.map((f) => read.fameSum(f))) : Promise.resolve([]),
	]);
	span = spans;
	if (rulesLater) { rules = await rulesLater; keptValues = new Set(rules.flatMap((r) => r.conditions.map((c) => c.p + '=' + c.v))); }
	const topics = await notableValues;

	const classes = new Map<string, Fact[]>();
	for (const f of rareFirst.filter((g) => !failed.has(g))) { const k = has.get(f)!.join(); (classes.get(k) ?? classes.set(k, []).get(k)!).push(f); }
	const leadIn = (c: Fact[]) => [...c].sort((x, y) => natural(x) - natural(y) || Number(outright(y)) - Number(outright(x)))[0];
	const twins = new Map([...classes.values()].map((c) => { const lead = leadIn(c); return [lead, c.filter((f) => f !== lead)]; }));
	const usable = [...twins.keys()];
	const leadOf = new Map<Fact, Fact>(); for (const [lead, rest] of twins) for (const f of [lead, ...rest]) leadOf.set(f, lead);
	const liveSeeds = seeds.filter((s) => s.every((f) => !failed.has(f))).map((s) => [...new Set(s.map((f) => leadOf.get(f)!))]);
	const meet = (facts: Fact[]) => facts.map((f) => has.get(f)!).reduce(and);

	const buckets = new Map<number, Bits[]>(), extents: Bits[] = [];
	const admit = (e: Bits) => {
		const h = hash(e), bucket = buckets.get(h) ?? buckets.set(h, []).get(h)!;
		if (bucket.some((x) => same(x, e))) return true;
		if (extents.length >= o.readingCap) return false;
		const copy = e.slice();
		bucket.push(copy); extents.push(copy); return true;
	};
	let truncated = false;
	for (const s of liveSeeds) admit(meet(s));
	const scratch = new Uint32Array(Math.ceil(index.length / 32) || 1);
	grow: for (const f of [...usable].sort((x, y) => natural(x) - natural(y))) {
		const m = has.get(f)!;
		for (let i = 0, n = extents.length; i < n; i++) {
			const e = extents[i];
			let any = 0, whole = true;
			for (let w = 0; w < e.length; w++) { const v = e[w] & m[w]; scratch[w] = v; any |= v; if (v !== e[w]) whole = false; }
			if (!any || whole) continue;
			if (!admit(scratch)) { truncated = true; break grow; }
		}
	}

	const costlyFirst = [...usable].sort((x, y) => natural(y) - natural(x));
	const reaches = (facts: Fact[], skip: Fact, e: Bits) => {
		let run: Bits | null = null;
		for (const g of facts) { if (g === skip) continue; run = run ? and(run, has.get(g)!) : has.get(g)!; if (same(run, e)) return true; }
		return false;
	};
	const exact = extents.map((e) => {
		const intent = usable.filter((f) => subset(e, has.get(f)!));
		let facts = intent;
		for (const f of costlyFirst) {
			if (!facts.includes(f) || facts.length === 1) continue;
			const rest = facts.filter((g) => g !== f);
			if (liveSeeds.some((s) => s.every((g) => rest.includes(g))) && reaches(facts, f, e)) facts = rest;
		}
		return { facts, implied: intent.filter((f) => !facts.includes(f)), set: e, size: sizeOf(e), loaded: true };
	});
	const coarse = counted.filter((f) => usable.includes(f) && !(joined && joined.length === 1))
		.map((f) => ({ facts: [f], implied: [], set: has.get(f)!, size: sizeOfFact(f), loaded: false }));

	const sharedClasses = shared.filter((f) => f.kind === 'item' && f.p === INSTANCE_OF && !failed.has(f)).sort((a, b) => cost(a) - cost(b));
	const classesOf = (set: Bits) => sharedClasses.filter((k) => subset(set, has.get(k)!));
	const ofOneKind = (set: Bits) => sharedClasses.length === 0 || classesOf(set).length > 0;
	const kindOf = (r: Extent) => r.facts.find((f) => f.kind === 'item' && f.p === INSTANCE_OF) ?? classesOf(r.set)[0] ?? null;
	const kindBits = (r: Extent) => (sharedClasses.length === 0 || r.facts.some((f) => f.kind === 'item' && f.p === INSTANCE_OF) ? 0 : Math.min(...classesOf(r.set).map(cost)));

	const factFor = (p: string, v: string) => (usable.find((f) => f.kind === 'item' && f.p === p && f.v === v)
		?? shared.find((f) => f.kind === 'item' && f.p === p && f.v === v && leadOf.has(f))) as ItemFact | undefined;
	const kindFor = (v: string) => factFor(INSTANCE_OF, v) ?? shared.find((f) => f.kind === 'item' && f.v === v && leadOf.has(f));
	const keptBy: KeptBy[] = [];
	for (const rule of rules) {
		const parts = [kindFor(rule.kind), ...rule.conditions.map((c) => factFor(c.p, c.v))];
		if (parts.some((f) => !f)) continue;
		const leads = [...new Set(parts.map((f) => leadOf.get(f!)!))];
		keptBy.push({ rule, leads, set: meet(leads), conditionLeads: [...new Set(rule.conditions.map((c) => leadOf.get(factFor(c.p, c.v)!)!))], conditionFacts: rule.conditions.map((c) => factFor(c.p, c.v)!) });
	}
	const statesAll = (k: KeptBy, r: Extent) => {
		const conditions = r.facts.filter((f) => !(f.kind === 'item' && f.p === INSTANCE_OF));
		if (!conditions.length) return k.rule.conditions.length === 0 && r.facts.some((f) => f.kind === 'item' && f.p === INSTANCE_OF && f.v === k.rule.kind);
		return conditions.every((f) => f.kind === 'item' && k.conditionFacts.some((g) => g === f || (g.p === f.p && g.v === f.v)));
	};
	const keptFor = (r: Extent) => {
		const hits = keptBy.filter((k) => (r.loaded
			? same(k.set, r.set) && statesAll(k, r)
			: r.facts.length === 1 && k.conditionLeads.length === 1 && k.conditionLeads[0] === r.facts[0] && subset(r.set, k.set)));
		hits.sort((a, b) => Number(!!b.rule.url) - Number(!!a.rule.url) || Number(/^list of/i.test(b.rule.label)) - Number(/^list of/i.test(a.rule.label)) || order(a.rule.item, b.rule.item));
		return hits[0] ? { label: hits[0].rule.label, url: hits[0].rule.url, conditions: hits[0].conditionFacts } : null;
	};

	const weightOf = (r: Extent) => {
		if (o.sampling !== 'fame') return r.size;
		if (r.loaded) { let w = 0; for (const i of members(r.set)) w += (fame.get(index[i]) ?? 0) + 1; return w; }
		const c = counted.indexOf(r.facts[0]);
		return sums[c] ?? r.size + samples[c].reduce((sum, id) => sum + (fame.get(id) ?? 0), 0);
	};
	const namedWeight = (id: string) => (o.sampling === 'fame' ? (fame.get(id) ?? 0) + 1 : 1);
	const better = named.map((id) => { const f = fame.get(id) ?? 0, b = emptyBits(index.length); for (let i = 0; i < index.length; i++) if ((fame.get(index[i]) ?? 0) > f) setBit(b, i); return b; });
	const ranksOf = (r: Extent) => better.map((b) => { const rank = 1 + sizeOf(and(r.set, b)); return !r.loaded && rank > 40 ? Math.max(41, r.size / 2) : rank; });
	const samplingBits = (r: Extent) => (o.sampling === 'rank' ? 0 : named.reduce((sum, id) => sum + Math.log2(weightOf(r) / namedWeight(id)), 0));
	const enough = o.dropTiny ? named.length + 1 : 1;

	const obscure = (f: Fact) => f.kind === 'item' && f.p !== INSTANCE_OF && !topics.has(f.v) && !isKeptValue(f);
	const partsOf = (conditions: Fact[]) => {
		let props = 0, rest = 0, dim = 0, unkept = 0;
		for (const f of conditions) {
			const c = conditionParts(f); props += c.props; rest += c.rest;
			if (obscure(f)) dim++;
			if (f.kind === 'item' && f.p !== INSTANCE_OF && !isKeptValue(f)) unkept++;
		}
		return { base: kindCost + COUNT_BITS[Math.min(conditions.length, COUNT_BITS.length - 1)] + rest, props, obscure: dim, unkept };
	};
	const statedConditions = (r: { facts: Fact[] }) => { const kinds = r.facts.filter((f) => f.kind === 'item' && f.p === INSTANCE_OF); return r.facts.filter((f) => f !== kinds[0]); };
	const seen = new Set<string>();
	const lists: ListDef[] = [...exact, ...coarse].filter((r) => r.size >= enough && ofOneKind(r.set)).map((r): ListDef => {
		const kept = o.prior === 'kept' ? keptFor(r) : null;
		const conditions = r.facts.filter((f) => !(f.kind === 'item' && f.p === INSTANCE_OF));
		const group = kept ? 'kept' : conditions.length && conditions.every(isKeptValue) ? 'mixed' : 'other';
		const parts = partsOf(kept ? kept.conditions : statedConditions(r));
		const prior = o.prior !== 'kept' ? r.facts.reduce((s, f) => s + cost(f), 0) + kindBits(r) : 0;
		return { key: keyOfList(r.facts), facts: r.facts, implied: r.implied, set: r.set, size: r.size, loaded: r.loaded, prior, sampling: samplingBits(r), ranks: ranksOf(r), parts, kept, kind: kindOf(r), group };
	}).filter((l) => !seen.has(l.key) && seen.add(l.key));
	const narrowest = [...sharedClasses].sort((a, b) => sizeOfFact(a) - sizeOfFact(b))[0] ?? null;
	for (const c of shelves) {
		let set = emptyBits(index.length);
		for (const id of c.members) if (at.has(id)) setBit(set, at.get(id)!);
		let best: Fact | null = null, bestHeld = 0;
		for (const k of sharedClasses) { const held = sizeOf(and(set, has.get(k)!)); if (held > bestHeld || (held === bestHeld && best && sizeOfFact(k) < sizeOfFact(best))) { best = k; bestHeld = held; } }
		const whole = set, narrowed = best ? and(set, has.get(best)!) : set;
		const narrow = o.shelfKeep < 1 ? sizeOf(narrowed) < o.shelfKeep * sizeOf(whole) : false;
		for (const [variant, part] of (o.shelfKeep >= 1 ? [['', whole], [' (narrowed)', narrowed]] : [[narrow ? ' (narrowed)' : '', narrow ? narrowed : whole]]) satisfies [string, Bits][]) {
		if (variant && o.shelfKeep >= 1 && same(part, whole)) continue;
		set = part;
		const size = sizeOf(set);
		if (size < enough) continue;
		const shelf = { title: c.title, url: c.url, size: c.members.length };
		const near = (l: ListDef) => { if (!l.loaded) return false; const both = sizeOf(and(l.set, set)); return both / (l.size + size - both) >= 0.9; };
		for (const l of lists) if (!l.memberIds && near(l)) { l.category = shelf; if (!l.kept) { l.kept = { label: c.title, url: c.url, conditions: statedConditions(l), ...(variant ? { narrowed: true } : {}) }; l.group = 'kept'; } }
		const twin = lists.find((l) => l.loaded && !l.memberIds && same(l.set, set));
		if (twin) continue;
		const r = { facts: [], set, size, loaded: true };
		lists.push({
			key: 'cat:' + c.title + variant, facts: [], implied: [], set, size, loaded: true, kept: { label: c.title, url: c.url }, kind: best ?? narrowest, group: 'kept', category: shelf,
			memberIds: variant ? new Set(members(set).map((i) => index[i])) : new Set(c.members), prior: 0, sampling: samplingBits(r), ranks: ranksOf(r), parts: { base: kindCost + COUNT_BITS[1], props: 0, category: true },
		});
		}
	}
	let more = false;
	for (const l of lists) if (l.category && !l.memberIds) for (const f of statedConditions(l)) if (f.kind === 'item' && !isKeptValue(f)) { keptValues.add(f.p + '=' + f.v); more = true; }
	if (more) for (const l of lists) {
		if (l.memberIds) continue;
		const conditions = l.facts.filter((f) => !(f.kind === 'item' && f.p === INSTANCE_OF));
		if (l.group !== 'kept') l.group = conditions.length && conditions.every(isKeptValue) ? 'mixed' : 'other';
		l.parts = partsOf(l.kept?.conditions ?? statedConditions(l));
	}
	price(lists, o);
	const unique = lists;
	const shownCost = (f: Fact) => (f.kind === 'item' && f.p === INSTANCE_OF ? kindCost : conditionParts(f).props + conditionParts(f).rest + (obscure(f) ? 3 : 0));
	return {
		named, known: loaded, shared, single, index, at, fame, has, usable, lists: unique, kinds: sharedClasses, cost, natural: shownCost,
		notes: { index: index.length, lists: unique.length, truncated, untested: failed.size, seeds: seeds.length, large: large.length, kept: keptBy.length, rules: rules.length, categories: shelves.map((c) => c.title) },
	};
}

const kindsOf = (shared: Fact[]) => [...new Set(shared.filter((f) => f.kind === 'item' && ['P31', 'P106', 'P7937', 'P105', 'P279'].includes(f.p)).map((f) => (f as ItemFact).v))];

// Wikidata's upper ontology (2024 to 2026) puts nearly every concrete thing under classes such as "continuant
// particular", "concrete object" and "endurant". Two things always share them, and no one means them as a list.
const UPPER_ONTOLOGY = new Set([
	'Q35120', 'Q223557', 'Q4406616', 'Q123139280', 'Q132907471', 'Q103940464', 'Q141183644', 'Q141493485', 'Q141681465', 'Q141159271',
	'Q141158817', 'Q53617489', 'Q53617407', 'Q142645406', 'Q67518978', 'Q58415929', 'Q35459920', 'Q1970309', 'Q142207230', 'Q142293661',
	'Q142364219', 'Q142342718', 'Q111360549', 'Q125598382', 'Q141222018',
]);

async function sharedFacts(read: Reader, yes: Known[], anc: Ancestors, quick = false): Promise<Fact[]> {
	if (!yes.length) return [];
	const perThing = yes.map((thing) => factsOf(thing, anc));
	let shared = [...perThing[0].values()].filter((f) => perThing.every((m) => m.has(keyOf(f))) && !(f.p === INSTANCE_OF && f.t !== 'P279')
		&& !(f.kind === 'item' && UPPER_ONTOLOGY.has(f.v)));
	const above = quick ? new Map<string, Map<string, Set<string>>>() : await read.ancestorsOf(new Set(shared.map((f) => f.v)));
	const isAbove = (t: string, low: string, high: string) => anc.get(t)?.get(low)?.has(high) || above.get(t)?.get(low)?.has(high);
	shared = shared.filter((f) => !shared.some((g) => g !== f && g.p === f.p && g.t === f.t && isAbove(g.t, g.v, f.v) && !isAbove(g.t, f.v, g.v)));
	const all: Fact[] = [...shared];
	for (const p of [...yes[0].years.keys()].filter((q) => yes.every((thing) => thing.years.has(q)))) {
		const years = yes.flatMap((thing) => thing.years.get(p)!);
		all.push({ kind: 'year', p, lo: Math.min(...years), hi: Math.max(...years) });
	}
	return all.sort((f, g) => order(keyOf(f), keyOf(g)));
}

/**
 * Whether one more thing satisfies each usable fact, for a thing named later that was not loaded.
 * Returns the thing's bit per list, computed from the facts each list states.
 * @returns list key -> member
 */
export async function membershipOf(read: Reader, space: Space, id: string): Promise<Map<string, boolean> | Error> {
	const at = new Map([[id, 0]]);
	const { bits, failed } = await read.test(space.usable, [id], at);
	if (failed.size === space.usable.length && space.usable.length) return new Error('could not read the facts of ' + id);
	const holds = (f: Fact) => !!getBit(bits.get(f) ?? new Uint32Array(1), 0);
	return new Map(space.lists.map((l) => [l.key, l.memberIds ? l.memberIds.has(id) : l.facts.every(holds)]));
}

export function price(lists: ListDef[], o: SpaceOptions) {
	if (o.prior === 'kept' && lists.length) {
		const n = lists[0]?.ranks?.length ?? 2;
		for (const l of lists) {
			l.prior = l.parts.base + o.alpha * l.parts.props + (l.parts.category ? o.categoryBits : 0) + o.obscureBits * (l.parts.obscure ?? 0) + o.unkeptBits * (l.parts.unkept ?? 0) - (l.group === 'kept' ? o.keptBits : l.group === 'mixed' ? o.mixedBits : 0);
			if (l.size <= n + 1) l.prior += o.tinyBits;
		}
		const low = Math.min(...lists.map((l) => l.prior));
		const z = Math.log2(lists.reduce((sum, l) => sum + 2 ** (low - l.prior), 0));
		for (const l of lists) l.prior = l.prior - low + z;
	}
	if (o.sampling === 'rank') {
		const harmonic = (n: number) => (n < 1 ? 1 : Math.log(n) + 0.5772 + 1 / (2 * n));
		for (const l of lists) l.sampling = l.ranks.reduce((sum, rank) => sum - Math.log2(o.uniformShare / l.size + (1 - o.uniformShare) / (rank * harmonic(l.size))), 0);
	}
}

function provisional(shared: Fact[], single: Map<Fact, number>, natural: (f: Fact) => number, o: SpaceOptions): ProvisionalList[] {
	const kinds = shared.filter((f) => f.kind === 'item' && f.p === INSTANCE_OF) as ItemFact[];
	const kind = [...kinds].sort((a, b) => (single.get(a) ?? Infinity) - (single.get(b) ?? Infinity))[0] ?? null;
	return shared.filter((f) => Number.isFinite(single.get(f)) && single.get(f)! > 2 && single.get(f)! <= o.factCap)
		.map((f) => ({ key: keyOfList([f]), facts: [f], size: single.get(f)!, kind, kept: null, score: natural(f) + 2 * Math.log2(single.get(f)!) }))
		.sort((a, b) => a.score - b.score).slice(0, 6);
}
