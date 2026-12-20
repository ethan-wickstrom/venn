import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import { and, empty as emptyBits, getBit, hash, same, setBit, sizeOf, subset } from './bits.ts';
import { factsOf, INSTANCE_OF, keyOf, keyOfList, order } from './facts.ts';
import { STATIC_WEIGHTS } from './weights.ts';
import { RATING_PROPS } from './static.ts';
import type { Bits } from './bits.ts';
import type { Fact, ItemFact, Known } from './facts.ts';
import type { Failure } from './net.ts';
import type { Ancestors, Brought, Category, Gap, KeptList, Reader, Tested } from './wikidata.ts';

const RATINGS = new Set(RATING_PROPS);

export interface Kept { label: string; url: string | null; conditions?: Fact[] }

export type ListParts =
	| { base: number; props: number; obscure: number; unkept: number; category?: undefined }
	| { base: number; props: number; category: true; obscure?: undefined; unkept?: undefined };

export interface ListDef {
	key: string; facts: Fact[]; implied: Fact[]; set: Bits; size: number; loaded: boolean;
	prior: number; sampling: number; ranks: number[]; parts: ListParts; kept: Kept | null; kind: Fact | null;
	group: 'kept' | 'mixed' | 'other'; category?: { title: string; url: string; size: number; unmatched?: number }; memberIds?: Set<string>;
}

export interface SpaceNotes { index: number; lists: number; truncated: boolean; untested: number; seeds: number; large: number; kept: number; rules: number; categories: string[] }

export interface Space {
	named: string[]; known: Map<string, Known>; shared: Fact[]; single: Map<Fact, number>;
	index: string[]; at: Map<string, number>; fame: Map<string, number>; has: Map<Fact, Bits>;
	usable: Fact[]; lists: ListDef[]; kinds: Fact[]; cost: (f: Fact) => number; natural?: (f: Fact) => number; notes: Partial<SpaceNotes>;
	/** Unanswered reads. An empty set says nothing about coverage of the source itself. */
	gaps: Gap[];
}

export interface ProvisionalList { key: string; facts: Fact[]; size: number; kind: ItemFact | null; kept: null; score: number }

interface AtStart { stage: 'start'; known?: undefined; shared?: undefined; single?: undefined; provisional?: undefined; seeds?: undefined; things?: undefined; index?: undefined; fame?: undefined }
interface AtThings extends Omit<AtStart, 'stage' | 'known'> { stage: 'things'; known: Map<string, Known> }
interface AtShared extends Omit<AtThings, 'stage' | 'shared'> { stage: 'shared'; shared: Fact[] }
interface AtLoading extends Omit<AtShared, 'stage' | 'single' | 'provisional' | 'seeds'> { stage: 'loading'; single: Map<Fact, number>; provisional: () => ProvisionalList[]; seeds: number }
interface AtTesting extends Omit<AtLoading, 'stage' | 'things' | 'index' | 'fame'> { stage: 'testing'; things: number; index: string[]; fame: Map<string, number> }
export type Progress = AtStart | AtThings | AtShared | AtLoading | AtTesting;

export type OnProgress = (progress: Progress) => Effect.Effect<void>;

type Extent = Pick<ListDef, 'facts' | 'set' | 'size' | 'loaded'>;
interface KeptBy { rule: KeptList; leads: Fact[]; set: Bits; conditionLeads: Fact[]; conditionFacts: ItemFact[] }

export const DEFAULTS = {
	// A space is read in about six round trips of batched, bounded queries. Facts with more than factCap members are never
	// counted or loaded, since a list that large is never the one a person names two things from.
	factCap: 3000, // a fact with at most this many members can be loaded whole
	universeCap: 1500, // at most this many things are loaded in all
	readingCap: 3000, // at most this many candidate lists are kept
	// The prior favors lists people keep on Wikipedia. A list costs what it takes to state it (its kind, how many
	// conditions, and each condition), less a bonus when people made such a list: keptBits when a Wikipedia list or
	// category states its rule, mixedBits when each of its conditions appears in some such rule (an intersection of two
	// categories, as in QUEST). The costs are then made into chances that sum to one over all lists, so "something else"
	// has a fixed share beside them.
	keptBits: 3,
	mixedBits: 2,
	alpha: 0.1, // how strongly a property's use in Wikipedia's rules decides the cost of a condition
	generalized: 2, // bits for a condition the named things reach only through a hierarchy, e.g. an award's superclass
	vagueBits: 0, // bits for a condition too common to count, e.g. "award received: concrete object"
	keptBonus: 8, // for loading order only: bits taken off a fact that some kept rule uses
	// How named things are drawn from a list: mostly the best-known members first, the r-th best known with weight 1/r,
	// and with a small share (uniformShare) drawn uniformly. So two famous films are as likely from 40 films as from 8, as
	// long as they are among the best known of each, which is what people do when they name a few things (D4).
	uniformShare: 0.1,
	categoryBits: 2, // the cost of stating a category's rule, beyond its kind and one condition
	tinyBits: 3, // charged to a list with only one member beyond the named things
	obscureBits: 0, // charged for each condition that no kept rule names, beside unkeptBits
	unkeptBits: 1, // charged for each condition that no Wikipedia list or category states as a rule
	ratingBits: 20, // charged for each condition on a content rating property (static.js RATING_PROPS)
};

type SpaceReader = Pick<Reader, 'looks' | 'sharedCategories' | 'things' | 'ancestorsAll' | 'cappedCounts' | 'keptLists' | 'membersMany' | 'testFromThings' | 'fameOf'>;

export const buildSpace = Effect.fnUntraced(function*(read: SpaceReader, named: string[], onProgress: OnProgress = () => Effect.void): Effect.fn.Return<Space, Failure> {
	// What no service answered for, though reading again might bring it. Each read below says what it lacks.
	const gaps: Gap[] = [];
	const take = <T>(brought: Brought<T>): T => { gaps.push(...brought.gaps); return brought.got; };
	const looked = Fiber.join(yield* Effect.forkChild(read.looks(named), { startImmediately: true }));
	// Lists also come from the Wikipedia categories all named things share.
	const categories = Fiber.join(yield* Effect.forkChild(Effect.flatMap(looked, l =>
		read.sharedCategories(named, 1000, new Map(named.flatMap((id): [string, string][] => { const title = l.got.get(id)?.title; return title ? [[id, title]] : []; })))
	), { startImmediately: true }));
	// Without the named things' statements, lists still come from categories that hold more than the named things.
	const fallBack = (failure: Failure) => Effect.gen(function*() {
		if (!(yield* categories).got.some((category) => category.members.length > named.length)) return yield* Effect.fail(failure);
		gaps.push({ what: 'facts', of: named });
		return new Map<string, Known>();
	});
	const loaded = yield* Effect.catchTags(read.things(named), { Transport: fallBack, TooSlow: fallBack, InvalidAnswer: fallBack, Paused: fallBack });
	const yes = [...loaded.values()];
	yield* onProgress({ stage: 'things', known: loaded });
	const values = new Set(yes.flatMap((thing) => [...thing.items.values()].flatMap((s) => [...s])));
	const anc = take(yield* read.ancestorsAll([...values]));
	const shared = sharedFacts(yes, anc);
	yield* onProgress({ stage: 'shared', known: loaded, shared });
	// An empty intersection of statements says nothing about shared editorial categories.
	const outright = (f: Fact) => f.kind === 'item' && yes.every((thing) => thing.items.get(f.p)?.has(f.v));
	const single = take(yield* read.cappedCounts(shared, DEFAULTS.factCap, outright));
	const rulesLater = yield* Effect.forkChild(read.keptLists(shared.flatMap((f) => f.kind === 'item' && f.p !== INSTANCE_OF && (outright(f) || Number.isFinite(single.get(f))) ? [{ p: f.p, v: f.v }] : [])), { startImmediately: true });
	const facts = { shared, single, outright };
	const plan = planReads(facts);
	yield* onProgress({ stage: 'loading', known: loaded, shared, single, provisional: plan.provisional, seeds: plan.seeds.length });
	const { members: seedMembers, fame: quickFame } = take(yield* read.membersMany(plan.seeds, DEFAULTS.factCap + 1));
	const shelves = take(yield* categories);
	const index = [...new Set([...named, ...seedMembers.flat(), ...shelves.flatMap((c) => c.members)])].sort();
	const at = new Map(index.map((id, i) => [id, i]));
	yield* onProgress({ stage: 'testing', provisional: plan.provisional, seeds: plan.seeds.length, known: loaded, shared, single, things: index.length, index, fame: quickFame });

	const namedLooks = take(yield* looked);
	// A thing the service answered for without a look is a gap too, unless the read already said it lacks that thing.
	const unlooked = named.filter((id) => !namedLooks.has(id) && !gaps.some((gap) => gap.what === 'looks' && gap.of.includes(id)));
	if (unlooked.length) gaps.push({ what: 'looks', of: unlooked });
	const [tested, rest] = yield* Effect.all([
		read.testFromThings(shared, index, at, anc, index.length),
		read.fameOf(index.filter((id) => !quickFame.has(id) && !namedLooks.has(id))),
	], { concurrency: 'unbounded' });
	const fame = new Map([...take(rest), ...quickFame, ...[...namedLooks].map(([id, l]): [string, number] => [id, l.fame ?? 0])]);
	if (tested.failed.size) gaps.push({ what: 'facts', of: [...tested.failed].map(x => keyOf(x)) });
	const rules = take(yield* Fiber.join(rulesLater));
	return assembleSpace({ ...facts, named, known: loaded, index, at, fame, gaps, anc, tested, rules, shelves }, plan);
});

interface SharedFacts extends Pick<Space, 'shared' | 'single'> { outright: (fact: Fact) => boolean }
const listed = new Map(Object.entries(STATIC_WEIGHTS));
const COUNT_BITS = [1.2, 1.3, 3.1, 5, 7, 9, 11, 13];

function factCost(yes: Known[], anc: Ancestors, span: Tested['span']) {
	const byProperty = new Map<string, Set<string>>();
	const offer = (p: string, k: string) => (byProperty.get(p) ?? byProperty.set(p, new Set()).get(p)!).add(k);
	for (const thing of yes) { for (const [k, f] of factsOf(thing, anc)) offer(f.p, k); for (const p of thing.years.keys()) offer(p, p); }
	const mass = [...byProperty.keys()].reduce((sum, p) => sum + (listed.get(p) ?? 0) + 1, 0);
	const nameBits = (f: Fact) => Math.log2(mass / ((listed.get(f.p) ?? 0) + 1)) + Math.log2(byProperty.get(f.p)?.size ?? 1);
	return (f: Fact) => {
		if (f.kind === 'item') return nameBits(f);
		const [lo, hi] = span.get(f) ?? [f.lo, f.hi];
		const y = hi - lo + 1;
		return nameBits(f) + Math.log2(Math.max(2, (y * (y + 1)) / 2));
	};
}

function rankFacts({ shared, single, outright }: SharedFacts, span: Tested['span'], keptValues: Set<string>) {
	const sizeOfFact = (f: Fact) => single.get(f) ?? Infinity;
	const isKeptValue = (f: Fact) => f.kind === 'item' && keptValues.has(f.p + '=' + f.v);
	const conditionUses = [...listed].reduce((sum, [p, n]) => sum + (p === INSTANCE_OF ? 0 : n), 0) || 1;
	const perProperty = new Map<string, number>(); for (const f of shared) perProperty.set(f.p, (perProperty.get(f.p) ?? 0) + 1);
	const sharedClassCount = shared.filter((f) => f.kind === 'item' && f.p === INSTANCE_OF).length;
	const kindCost = Math.log2(Math.max(2, sharedClassCount));
	const conditionParts = (f: Fact) => {
		const uses = f.p === INSTANCE_OF ? 1500 : listed.get(f.p) ?? 0;
		let rest = Math.log2(Math.max(1, perProperty.get(f.p) ?? 1));
		if (f.kind === 'year') { const [lo, hi] = span.get(f) ?? [f.lo, f.hi]; const y = hi - lo + 1; rest += Math.log2(Math.max(2, (y * (y + 1)) / 2)); }
		else if (!outright(f)) rest += DEFAULTS.generalized;
		if (!Number.isFinite(sizeOfFact(f))) rest += DEFAULTS.vagueBits;
		if (RATINGS.has(f.p)) rest += DEFAULTS.ratingBits;
		return { props: Math.log2(conditionUses / (uses + 1)), rest };
	};
	const conditionCost = (f: Fact) => { const c = conditionParts(f); return DEFAULTS.alpha * c.props + c.rest; };
	const natural = (f: Fact) => (f.kind === 'item' && f.p === INSTANCE_OF ? kindCost : conditionCost(f) - (isKeptValue(f) ? DEFAULTS.keptBonus : 0));

	return { sizeOfFact, natural, kindCost, conditionParts, isKeptValue };
}

export function planReads(facts: SharedFacts) {
	const { shared, single } = facts;
	const { sizeOfFact, natural } = rankFacts(facts, new Map(), new Set());
	const loadFirst = [...shared].sort((a, b) => natural(a) - natural(b) || sizeOfFact(a) - sizeOfFact(b) || order(keyOf(a), keyOf(b)));
	const rareFirst = [...shared].sort((a, b) => sizeOfFact(a) - sizeOfFact(b) || 0);
	let room = DEFAULTS.universeCap;
	const seeds: Fact[][] = [];
	for (const f of loadFirst) { const n = sizeOfFact(f); if (n <= DEFAULTS.factCap && n <= room) { seeds.push([f]); room -= n; } }
	const large = rareFirst.filter((f) => !seeds.some((s) => s[0] === f));
	const counted = large.filter((f) => Number.isFinite(sizeOfFact(f)));
	return { seeds, rareFirst, large, counted, provisional: () => provisional(shared, single, natural) };
}

interface Evidence extends SharedFacts, Pick<Space, 'named' | 'known' | 'index' | 'at' | 'fame' | 'gaps'> {
	anc: Ancestors; tested: Tested; rules: KeptList[]; shelves: Category[];
}

export function assembleSpace(evidence: Evidence, { seeds, rareFirst, large, counted }: ReturnType<typeof planReads>): Space {
	const { named, known: loaded, shared, single, outright, index, at, fame, gaps, anc, tested, rules, shelves } = evidence;
	const { bits: has, span, failed } = tested;
	const cost = factCost([...loaded.values()], anc, span);
	const keptValues = new Set(rules.flatMap((r) => r.conditions.map((c) => c.p + '=' + c.v)));
	const { sizeOfFact, natural, kindCost, conditionParts, isKeptValue } = rankFacts(evidence, span, keptValues);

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
		if (extents.length >= DEFAULTS.readingCap) return false;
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
	const coarse = counted.filter((f) => usable.includes(f))
		.map((f) => ({ facts: [f], implied: [], set: has.get(f)!, size: sizeOfFact(f), loaded: false }));

	const sharedClasses = shared.filter((f) => f.kind === 'item' && f.p === INSTANCE_OF && !failed.has(f)).sort((a, b) => cost(a) - cost(b));
	const classesOf = (set: Bits) => sharedClasses.filter((k) => subset(set, has.get(k)!));
	const ofOneKind = (set: Bits) => sharedClasses.length === 0 || classesOf(set).length > 0;
	const kindOf = (r: Extent) => r.facts.find((f) => f.kind === 'item' && f.p === INSTANCE_OF) ?? classesOf(r.set)[0] ?? null;

	const factFor = (p: string, v: string) => {
		const fact = usable.find((f) => f.kind === 'item' && f.p === p && f.v === v)
			?? shared.find((f) => f.kind === 'item' && f.p === p && f.v === v && leadOf.has(f));
		return fact?.kind === 'item' ? fact : undefined;
	};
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

	const better = named.map((id) => { const f = fame.get(id) ?? 0, b = emptyBits(index.length); for (let i = 0; i < index.length; i++) if ((fame.get(index[i]) ?? 0) > f) setBit(b, i); return b; });
	const ranksOf = (r: Extent) => better.map((b) => { const rank = 1 + sizeOf(and(r.set, b)); return !r.loaded && rank > 40 ? Math.max(41, r.size / 2) : rank; });
	const enough = named.length + 1; // a list that holds nothing beyond the named things is left out

	const obscure = (f: Fact) => f.kind === 'item' && f.p !== INSTANCE_OF && !isKeptValue(f);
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
		const kept = keptFor(r);
		const conditions = r.facts.filter((f) => !(f.kind === 'item' && f.p === INSTANCE_OF));
		const group = kept ? 'kept' : conditions.length && conditions.every(isKeptValue) ? 'mixed' : 'other';
		const parts = partsOf(kept ? kept.conditions : statedConditions(r));
		return { key: keyOfList(r.facts), facts: r.facts, implied: r.implied, set: r.set, size: r.size, loaded: r.loaded, prior: 0, sampling: 0, ranks: ranksOf(r), parts, kept, kind: kindOf(r), group };
	}).filter((l) => !seen.has(l.key) && seen.add(l.key));
	const narrowest = [...sharedClasses].sort((a, b) => sizeOfFact(a) - sizeOfFact(b))[0] ?? null;
	for (const c of shelves) {
		const set = emptyBits(index.length);
		for (const id of c.members) setBit(set, at.get(id)!);
		let best: Fact | null = null, bestHeld = 0;
		for (const k of sharedClasses) { const held = sizeOf(and(set, has.get(k)!)); if (held > bestHeld || (held === bestHeld && best && sizeOfFact(k) < sizeOfFact(best))) { best = k; bestHeld = held; } }
		const size = sizeOf(set);
		if (size < enough) continue;
		const shelf = { title: c.title, url: c.url, size: c.members.length, unmatched: c.unmatched };
		const related = best ? and(set, has.get(best)!) : set;
		// A broader topic (e.g. discoveries by Galileo) adds little evidence when a
		// category already names exactly the objects of this kind (the Galilean moons).
		const broader = best && bestHeld < size && shelves.some((other) =>
			other.members.length === bestHeld && other.members.every((id) => getBit(related, at.get(id)!)));
		// Overlap is evidence for a rule, not permission to give it the category’s name or members.
		for (const list of lists) {
			if (!list.loaded || list.memberIds) continue;
			const both = sizeOf(and(list.set, set));
			if (both / (list.size + size - both) >= 0.9) list.group = 'kept';
		}
		const twin = lists.find((l) => l.loaded && !l.memberIds && same(l.set, set));
		if (twin) {
			twin.category = shelf;
			twin.kept ??= { label: c.title, url: c.url, conditions: statedConditions(twin) };
			twin.group = 'kept';
			continue;
		}
		const r = { facts: [], set, size, loaded: true };
		lists.push({
			key: 'cat:' + c.title, facts: [], implied: [], set, size, loaded: true, kept: { label: c.title, url: c.url }, kind: best ?? narrowest, group: broader ? 'other' : 'kept', category: shelf,
			memberIds: new Set(c.members), prior: 0, sampling: 0, ranks: ranksOf(r), parts: { base: kindCost + COUNT_BITS[1], props: 0, category: true },
		});
	}
	let more = false;
	for (const l of lists) if (l.category && !l.memberIds) for (const f of statedConditions(l)) if (f.kind === 'item' && !isKeptValue(f)) { keptValues.add(f.p + '=' + f.v); more = true; }
	if (more) for (const l of lists) {
		if (l.memberIds) continue;
		const conditions = l.facts.filter((f) => !(f.kind === 'item' && f.p === INSTANCE_OF));
		if (l.group !== 'kept') l.group = conditions.length && conditions.every(isKeptValue) ? 'mixed' : 'other';
		l.parts = partsOf(l.kept?.conditions ?? statedConditions(l));
	}
	price(lists);
	const unique = lists;
	const shownCost = (f: Fact) => (f.kind === 'item' && f.p === INSTANCE_OF ? kindCost : conditionParts(f).props + conditionParts(f).rest + (obscure(f) ? 3 : 0));
	return {
		named, known: loaded, shared, single, index, at, fame, has, usable, lists: unique, kinds: sharedClasses, cost, natural: shownCost,
		gaps,
		notes: { index: index.length, lists: unique.length, truncated, untested: failed.size, seeds: seeds.length, large: large.length, kept: keptBy.length, rules: rules.length, categories: shelves.map((c) => c.title) },
	};
}

// Wikidata's upper ontology (2024 to 2026) puts nearly every concrete thing under classes such as "continuant
// particular", "concrete object" and "endurant". Two things always share them, and no one means them as a list.
const UPPER_ONTOLOGY = new Set([
	'Q35120', 'Q223557', 'Q4406616', 'Q123139280', 'Q132907471', 'Q103940464', 'Q141183644', 'Q141493485', 'Q141681465', 'Q141159271',
	'Q141158817', 'Q53617489', 'Q53617407', 'Q142645406', 'Q67518978', 'Q58415929', 'Q35459920', 'Q1970309', 'Q142207230', 'Q142293661',
	'Q142364219', 'Q142342718', 'Q111360549', 'Q125598382', 'Q141222018',
]);

function sharedFacts(yes: Known[], anc: Ancestors): Fact[] {
	if (!yes.length) return [];
	const perThing = yes.map((thing) => factsOf(thing, anc));
	let shared = [...perThing[0].values()].filter((f) => perThing.every((m) => m.has(keyOf(f))) && !(f.p === INSTANCE_OF && f.t !== 'P279')
		&& !(f.kind === 'item' && UPPER_ONTOLOGY.has(f.v)));
	const isAbove = (t: string, low: string, high: string) => anc.get(t)?.get(low)?.has(high);
	shared = shared.filter((f) => !shared.some((g) => g !== f && g.p === f.p && g.t === f.t && isAbove(g.t, g.v, f.v) && !isAbove(g.t, f.v, g.v)));
	const all: Fact[] = [...shared];
	for (const p of [...yes[0].years.keys()].filter((q) => yes.every((thing) => thing.years.has(q)))) {
		const years = yes.flatMap((thing) => thing.years.get(p)!);
		all.push({ kind: 'year', p, lo: Math.min(...years), hi: Math.max(...years) });
	}
	return all.sort((f, g) => order(keyOf(f), keyOf(g)));
}

/** Omit unresolved lists. A single known counterexample settles a conjunction even if another fact failed. */
export const membershipOf = Effect.fnUntraced(function*(read: Pick<Reader, 'test'>, space: { usable: Fact[]; lists: Pick<ListDef, 'key' | 'facts' | 'memberIds'>[] }, id: string): Effect.fn.Return<Map<string, boolean>> {
	const at = new Map([[id, 0]]);
	const { bits, failed } = yield* read.test(space.usable, [id], at);
	const known = new Map<string, boolean>();
	for (const { key, memberIds, facts } of space.lists) {
		if (memberIds) known.set(key, memberIds.has(id));
		else if (facts.some((f) => !failed.has(f) && !getBit(bits.get(f)!, 0))) known.set(key, false);
		else if (!facts.some((f) => failed.has(f))) known.set(key, true);
	}
	return known;
});

export function price(lists: ListDef[]) {
	if (lists.length) {
		const n = lists[0]?.ranks?.length ?? 2;
		for (const l of lists) {
			l.prior = l.parts.base + DEFAULTS.alpha * l.parts.props + (l.parts.category ? DEFAULTS.categoryBits : 0) + DEFAULTS.obscureBits * (l.parts.obscure ?? 0) + DEFAULTS.unkeptBits * (l.parts.unkept ?? 0) - (l.group === 'kept' ? DEFAULTS.keptBits : l.group === 'mixed' ? DEFAULTS.mixedBits : 0);
			if (l.size <= n + 1) l.prior += DEFAULTS.tinyBits;
		}
		const low = Math.min(...lists.map((l) => l.prior));
		const z = Math.log2(lists.reduce((sum, l) => sum + 2 ** (low - l.prior), 0));
		for (const l of lists) l.prior = l.prior - low + z;
	}
	const harmonic = (n: number) => (n < 1 ? 1 : Math.log(n) + 0.5772 + 1 / (2 * n));
	for (const l of lists) l.sampling = l.ranks.reduce((sum, rank) => sum - Math.log2(DEFAULTS.uniformShare / l.size + (1 - DEFAULTS.uniformShare) / (rank * harmonic(l.size))), 0);
}

function provisional(shared: Fact[], single: Map<Fact, number>, natural: (f: Fact) => number): ProvisionalList[] {
	const kinds = shared.filter((f) => f.kind === 'item').filter((f) => f.p === INSTANCE_OF);
	const kind = [...kinds].sort((a, b) => (single.get(a) ?? Infinity) - (single.get(b) ?? Infinity))[0] ?? null;
	return shared.filter((f) => Number.isFinite(single.get(f)) && single.get(f)! > 2 && single.get(f)! <= DEFAULTS.factCap)
		.map((f) => ({ key: keyOfList([f]), facts: [f], size: single.get(f)!, kind, kept: null, score: natural(f) + 2 * Math.log2(single.get(f)!) }))
		.sort((a, b) => a.score - b.score).slice(0, 6);
}
