import * as Arr from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Function from 'effect/Function';
import * as Match from 'effect/Match';
import * as Num from 'effect/Number';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Rec from 'effect/Record';
import type { ItemId } from '../contract.ts';
import { and, builder, empty as emptyBits, getBit, hash, same, sizeOf, subset, type Bits } from './bits.ts';
import { InvalidAnswer, type Failure } from './errors.ts';
import { factsOf, INSTANCE_OF, keyOf, keyOfList, order, type Fact, type ItemFact, type Known } from './facts.ts';
import { RATING_PROPS } from './static.ts';
import { STATIC_WEIGHTS } from './weights.ts';
import { Wikidata, type Ancestors, type Brought, type Category, type Gap, type KeptList, type Tested, type WikidataReader } from './wikidata.ts';

const RATINGS = new Set(RATING_PROPS);

export interface Kept { readonly label: string; readonly url: string | null; readonly conditions?: ReadonlyArray<Fact> }

export type ListParts =
	| { readonly _tag: 'rule'; readonly base: number; readonly props: number; readonly obscure: number; readonly unkept: number }
	| { readonly _tag: 'category'; readonly base: number; readonly props: number };

export interface ListDef {
	readonly key: string;
	readonly facts: ReadonlyArray<Fact>;
	readonly implied: ReadonlyArray<Fact>;
	readonly set: Bits;
	readonly size: number;
	readonly loaded: boolean;
	readonly prior: number;
	readonly sampling: number;
	readonly ranks: ReadonlyArray<number>;
	readonly parts: ListParts;
	readonly kept: Kept | null;
	readonly kind: Fact | null;
	readonly group: 'kept' | 'mixed' | 'other';
	readonly category?: { readonly title: string; readonly url: string; readonly size: number; readonly unmatched?: number };
	readonly memberIds?: ReadonlySet<ItemId>;
}

export interface SpaceNotes {
	readonly index: number;
	readonly lists: number;
	readonly truncated: boolean;
	readonly untested: number;
	readonly seeds: number;
	readonly large: number;
	readonly kept: number;
	readonly rules: number;
	readonly categories: ReadonlyArray<string>;
}

export interface Space {
	readonly named: ReadonlyArray<ItemId>;
	readonly known: ReadonlyMap<string, Known>;
	readonly shared: ReadonlyArray<Fact>;
	readonly single: ReadonlyMap<Fact, number>;
	readonly index: ReadonlyArray<ItemId>;
	readonly at: ReadonlyMap<ItemId, number>;
	readonly fame: ReadonlyMap<string, number>;
	readonly has: ReadonlyMap<Fact, Bits>;
	readonly usable: ReadonlyArray<Fact>;
	readonly lists: ReadonlyArray<ListDef>;
	readonly kinds: ReadonlyArray<Fact>;
	readonly cost: (f: Fact) => number;
	readonly natural?: (f: Fact) => number;
	readonly notes: Readonly<Partial<SpaceNotes>>;
	/** Unanswered reads. An empty set says nothing about coverage of the source itself. */
	readonly gaps: ReadonlyArray<Gap>;
}

export interface ProvisionalList {
	readonly key: string;
	readonly facts: ReadonlyArray<Fact>;
	readonly size: number;
	readonly kind: ItemFact | null;
	readonly kept: null;
	readonly score: number;
}

export type Progress =
	| { readonly _tag: 'start' }
	| { readonly _tag: 'things'; readonly known: ReadonlyMap<string, Known> }
	| { readonly _tag: 'shared'; readonly known: ReadonlyMap<string, Known>; readonly shared: ReadonlyArray<Fact> }
	| {
		readonly _tag: 'loading';
		readonly known: ReadonlyMap<string, Known>;
		readonly shared: ReadonlyArray<Fact>;
		readonly single: ReadonlyMap<Fact, number>;
		readonly provisional: () => ReadonlyArray<ProvisionalList>;
		readonly seeds: number;
	}
	| {
		readonly _tag: 'testing';
		readonly known: ReadonlyMap<string, Known>;
		readonly shared: ReadonlyArray<Fact>;
		readonly single: ReadonlyMap<Fact, number>;
		readonly provisional: () => ReadonlyArray<ProvisionalList>;
		readonly seeds: number;
		readonly things: number;
		readonly index: ReadonlyArray<ItemId>;
		readonly fame: ReadonlyMap<string, number>;
	};

export type OnProgress = (progress: Progress) => Effect.Effect<void>;

type Extent = Pick<ListDef, 'facts' | 'implied' | 'set' | 'size' | 'loaded'>;
interface KeptBy {
	readonly rule: KeptList;
	readonly leads: ReadonlyArray<Fact>;
	readonly set: Bits;
	readonly conditionLeads: ReadonlyArray<Fact>;
	readonly conditionFacts: ReadonlyArray<ItemFact>;
}

export const DEFAULTS = {
	// A space is read in about six round trips of batched, bounded queries. Facts with more than factCap members are never
	// counted or loaded, since a list that large is never the one a person names two things from.
	// a fact with at most this many members can be loaded whole
	factCap: 3000,
	// at most this many things are loaded in all
	universeCap: 1500,
	// at most this many candidate lists are kept
	readingCap: 3000,
	// The prior favors lists people keep on Wikipedia. A list costs what it takes to state it (its kind, how many
	// conditions, and each condition), less a bonus when people made such a list: keptBits when a Wikipedia list or
	// category states its rule, mixedBits when each of its conditions appears in some such rule (an intersection of two
	// categories, as in QUEST). The costs are then made into chances that sum to one over all lists, so "something else"
	// has a fixed share beside them.
	keptBits: 3,
	mixedBits: 2,
	// how strongly a property's use in Wikipedia's rules decides the cost of a condition
	alpha: 0.1,
	// bits for a condition the named things reach only through a hierarchy, e.g. an award's superclass
	generalized: 2,
	// bits for a condition too common to count, e.g. "award received: concrete object"
	vagueBits: 0,
	// for loading order only: bits taken off a fact that some kept rule uses
	keptBonus: 8,
	// How named things are drawn from a list: mostly the best-known members first, the r-th best known with weight 1/r,
	// and with a small share (uniformShare) drawn uniformly. So two famous films are as likely from 40 films as from 8, as
	// long as they are among the best known of each, which is what people do when they name a few things (D4).
	uniformShare: 0.1,
	// the cost of stating a category's rule, beyond its kind and one condition
	categoryBits: 2,
	// charged to a list with only one member beyond the named things
	tinyBits: 3,
	// charged for each condition that no kept rule names, beside unkeptBits
	obscureBits: 0,
	// charged for each condition that no Wikipedia list or category states as a rule
	unkeptBits: 1,
	// charged for each condition on a content rating property (static.js RATING_PROPS)
	ratingBits: 20,
};

export interface BuildSpaceOptions {
	readonly looks?: WikidataReader['looks'];
	readonly onProgress?: OnProgress;
}

export const buildSpace = Effect.fnUntraced(function*(named: ReadonlyArray<ItemId>, options: BuildSpaceOptions = {}): Effect.fn.Return<Space, Failure, Wikidata> {
	const read = yield* Wikidata;
	const readLooks = options.looks ?? read.looks;
	const onProgress = options.onProgress ?? (() => Effect.void);
	// What no service answered for, though reading again might bring it. Each read below says what it lacks.
	const gaps: Array<Gap> = [];
	const take = <T>(brought: Brought<T>): T => {
		gaps.push(...brought.gaps);
		return brought.got;
	};
	const lookedFiber = yield* Effect.forkChild(readLooks(named), { startImmediately: true });
	const looked = Fiber.join(lookedFiber);
	// Lists also come from the Wikipedia categories all named things share.
	const categoriesFiber = yield* Effect.forkChild(Effect.flatMap(looked, (l) =>
		read.sharedCategories(named, 1000, new Map(Arr.getSomes(Function.pipe(named, Arr.map((id) => {
			const title = l.got.get(id)?.title;
			return title === undefined || title === null || title === '' ? Option.none() : Option.some([id, title] as const);
		})))))
	), { startImmediately: true });
	const categories = Fiber.join(categoriesFiber);
	// Without the named things' statements, lists still come from categories that hold more than the named things.
	const loaded = yield* read.things(named).pipe(Effect.catch((failure) => Effect.gen(function*() {
		const categoryRead = yield* categories;
		if (!Arr.some(categoryRead.got, (category) => category.members.length > named.length)) return yield* failure;
		gaps.push({ what: 'facts', of: named, reason: failure });
		return new Map<string, Known>();
	})));
	const yes = [...loaded.values()];
	yield* onProgress({ _tag: 'things', known: loaded });
	const values = new Set(Function.pipe(yes, Arr.flatMap((thing) => Function.pipe([...thing.items.values()], Arr.flatMap((s) => [...s])))));
	const ancBrought = yield* read.ancestorsAll([...values]);
	const anc = take(ancBrought);
	const shared = sharedFacts(yes, anc);
	yield* onProgress({ _tag: 'shared', known: loaded, shared });
	// An empty intersection of statements says nothing about shared editorial categories.
	const outright = (f: Fact) => f._tag === 'item' && Arr.every(yes, (thing) => thing.items.get(f.p)?.has(f.v) === true);
	const singleBrought = yield* read.cappedCounts(shared, DEFAULTS.factCap, outright);
	const single = take(singleBrought);
	const rulesLater = yield* Effect.forkChild(read.keptLists(Function.pipe(shared, Arr.flatMap((f) =>
		f._tag === 'item' && f.p !== INSTANCE_OF && (outright(f) || Number.isFinite(single.get(f))) ? [{ p: f.p, v: f.v }] : []
	))), { startImmediately: true });
	const facts = { shared, single, outright };
	const plan = planReads(facts);
	yield* onProgress({ _tag: 'loading', known: loaded, shared, single, provisional: plan.provisional, seeds: plan.seeds.length });
	const membersBrought = yield* read.membersMany(plan.seeds, DEFAULTS.factCap + 1);
	const { members: seedMembers, fame: quickFame } = take(membersBrought);
	const shelvesBrought = yield* categories;
	const shelves = take(shelvesBrought);
	const index = [...new Set([...named, ...Arr.flatten(seedMembers), ...Arr.flatMap(shelves, (c) => c.members)])].sort();
	const at = new Map(Arr.map(index, (id, i) => [id, i] as const));
	yield* onProgress({ _tag: 'testing', provisional: plan.provisional, seeds: plan.seeds.length, known: loaded, shared, single, things: index.length, index, fame: quickFame });

	const looksBrought = yield* looked;
	const namedLooks = take(looksBrought);
	// A thing the service answered for without a look is a gap too, unless the read already said it lacks that thing.
	const unlooked = Arr.filter(named, (id) => !namedLooks.has(id) && !Arr.some(gaps, (gap) => gap.what === 'looks' && Arr.contains(gap.of, id)));
	if (unlooked.length > 0) gaps.push({ what: 'looks', of: unlooked, reason: InvalidAnswer.make({ message: 'Missing entity look' }) });
	const [tested, rest] = yield* Effect.all([
		read.testFromThings(shared, index, at, anc, index.length),
		read.fameOf(Arr.filter(index, (id) => !quickFame.has(id) && !namedLooks.has(id))),
	], { concurrency: 'unbounded' });
	const fame = new Map([...take(rest), ...quickFame, ...Arr.map([...namedLooks], ([id, l]) => [id, l.fame] as const)]);
	const firstFailed = Arr.head(Arr.fromIterable(tested.failed.values()));
	if (Option.isSome(firstFailed)) gaps.push({ what: 'facts', of: Arr.map([...tested.failed.keys()], (x) => keyOf(x)), reason: firstFailed.value });
	const rulesBrought = yield* Fiber.join(rulesLater);
	const rules = take(rulesBrought);
	return assembleSpace({ ...facts, named, known: loaded, index, at, fame, gaps, anc, tested, rules, shelves }, plan);
});

interface SharedFacts extends Pick<Space, 'shared' | 'single'> { readonly outright: (fact: Fact) => boolean }
const listed = new Map(Rec.toEntries(STATIC_WEIGHTS));
const COUNT_BITS: ReadonlyArray<number> = [1.2, 1.3, 3.1, 5, 7, 9, 11, 13];

function factCost(yes: ReadonlyArray<Known>, anc: Ancestors, span: Tested['span']) {
	const byProperty = new Map<string, Set<string>>();
	const offer = (p: string, k: string) => {
		const existing = byProperty.get(p);
		if (existing === undefined) byProperty.set(p, new Set([k]));
		else existing.add(k);
	};
	for (const thing of yes) {
		for (const [k, f] of factsOf(thing, anc)) offer(f.p, k);
		for (const p of thing.years.keys()) offer(p, p);
	}
	const mass = Arr.reduce([...byProperty.keys()], 0, (sum, p) => sum + (listed.get(p) ?? 0) + 1);
	const nameBits = (f: Fact) => Math.log2(mass / ((listed.get(f.p) ?? 0) + 1)) + Math.log2(byProperty.get(f.p)?.size ?? 1);
	return (f: Fact) => Match.value(f).pipe(
		Match.tagsExhaustive({
			item: (item) => nameBits(item),
			year: (year) => {
				const [lo, hi] = span.get(year) ?? [year.lo, year.hi];
				const y = hi - lo + 1;
				return nameBits(year) + Math.log2(Math.max(2, (y * (y + 1)) / 2));
			}
		})
	);
}

function rankFacts({ shared, single, outright }: SharedFacts, span: Tested['span'], keptValues: ReadonlySet<string>) {
	const sizeOfFact = (f: Fact) => single.get(f) ?? Infinity;
	const isKeptValue = (f: Fact) => f._tag === 'item' && keptValues.has(f.p + '=' + f.v);
	const totalUses = Arr.reduce([...listed], 0, (sum, [p, n]) => sum + (p === INSTANCE_OF ? 0 : n));
	const conditionUses = totalUses === 0 ? 1 : totalUses;
	const perProperty = new Map<string, number>();
	for (const f of shared) perProperty.set(f.p, (perProperty.get(f.p) ?? 0) + 1);
	const sharedClassCount = Arr.filter(shared, (f) => f._tag === 'item' && f.p === INSTANCE_OF).length;
	const kindCost = Math.log2(Math.max(2, sharedClassCount));
	const conditionParts = (f: Fact) => {
		const uses = f.p === INSTANCE_OF ? 1500 : listed.get(f.p) ?? 0;
		let rest = Math.log2(Math.max(1, perProperty.get(f.p) ?? 1)) + Match.value(f).pipe(
			Match.tagsExhaustive({
				year: (year) => {
					const [lo, hi] = span.get(year) ?? [year.lo, year.hi];
					const y = hi - lo + 1;
					return Math.log2(Math.max(2, (y * (y + 1)) / 2));
				},
				item: (item) => (outright(item) ? 0 : DEFAULTS.generalized)
			})
		);
		if (!Number.isFinite(sizeOfFact(f))) rest += DEFAULTS.vagueBits;
		if (RATINGS.has(f.p)) rest += DEFAULTS.ratingBits;
		return { props: Math.log2(conditionUses / (uses + 1)), rest };
	};
	const conditionCost = (f: Fact) => {
		const c = conditionParts(f);
		return DEFAULTS.alpha * c.props + c.rest;
	};
	const natural = (f: Fact) => (f._tag === 'item' && f.p === INSTANCE_OF ? kindCost : conditionCost(f) - (isKeptValue(f) ? DEFAULTS.keptBonus : 0));

	return { sizeOfFact, natural, kindCost, conditionParts, isKeptValue };
}

export interface ReadPlan {
	readonly seeds: ReadonlyArray<ReadonlyArray<Fact>>;
	readonly rareFirst: ReadonlyArray<Fact>;
	readonly large: ReadonlyArray<Fact>;
	readonly counted: ReadonlyArray<Fact>;
	readonly provisional: () => ReadonlyArray<ProvisionalList>;
}

export function planReads(facts: SharedFacts): ReadPlan {
	const { shared, single } = facts;
	const { sizeOfFact, natural } = rankFacts(facts, new Map(), new Set());
	const loadFirst = Arr.sort(shared, Order.make((a: Fact, b: Fact) => {
		const diff = natural(a) - natural(b) || sizeOfFact(a) - sizeOfFact(b);
		return diff === 0 ? order(keyOf(a), keyOf(b)) : diff < 0 ? -1 : 1;
	}));
	const rareFirst = Arr.sort(shared, Order.mapInput(Order.Number, sizeOfFact));
	let room = DEFAULTS.universeCap;
	const seeds: Array<ReadonlyArray<Fact>> = [];
	for (const f of loadFirst) {
		const n = sizeOfFact(f);
		if (n <= DEFAULTS.factCap && n <= room) {
			seeds.push([f]);
			room -= n;
		}
	}
	const large = Arr.filter(rareFirst, (f) => !Arr.some(seeds, (s) => s[0] === f));
	const counted = Arr.filter(large, (f) => Number.isFinite(sizeOfFact(f)));
	return { seeds, rareFirst, large, counted, provisional: () => provisional(shared, single, natural) };
}

interface Evidence extends SharedFacts, Pick<Space, 'named' | 'known' | 'index' | 'at' | 'fame' | 'gaps'> {
	readonly anc: Ancestors;
	readonly tested: Tested;
	readonly rules: ReadonlyArray<KeptList>;
	readonly shelves: ReadonlyArray<Category>;
}

const byFactKey = (a: Fact, b: Fact): -1 | 0 | 1 => order(keyOf(a), keyOf(b));

export const assembleSpace: {
	(plan: ReadPlan): (evidence: Evidence) => Space;
	(evidence: Evidence, plan: ReadPlan): Space;
} = Function.dual(2, (evidence: Evidence, { seeds, rareFirst, large, counted }: ReadPlan): Space => {
	const { named, known: loaded, shared, single, outright, index, at, fame, gaps, anc, tested, rules, shelves } = evidence;
	const { bits: has, span, failed } = tested;
	const emptySet = emptyBits(index.length);
	const bitsOf = (f: Fact): Bits => has.get(f) ?? emptySet;
	const cost = factCost([...loaded.values()], anc, span);
	const keptValues = new Set(Function.pipe(rules, Arr.flatMap((r) => Arr.map(r.conditions, (c) => c.p + '=' + c.v))));
	const { sizeOfFact, natural, kindCost, conditionParts, isKeptValue } = rankFacts(evidence, span, keptValues);

	const classes = new Map<string, Array<Fact>>();
	for (const f of Arr.filter(rareFirst, (g) => !failed.has(g))) {
		const k = Arr.join(Arr.map([...bitsOf(f)], String), ',');
		const existing = classes.get(k);
		if (existing === undefined) classes.set(k, [f]);
		else existing.push(f);
	}
	const leadIn = (c: ReadonlyArray<Fact>): Option.Option<Fact> => Arr.head(Arr.sort(c, Order.make((x: Fact, y: Fact) => {
		const diff = natural(x) - natural(y) || Number(outright(y)) - Number(outright(x));
		return diff === 0 ? byFactKey(x, y) : diff < 0 ? -1 : 1;
	})));
	const twins = new Map(Arr.getSomes(Function.pipe([...classes.values()], Arr.map((c) => Option.map(leadIn(c), (lead) => [lead, Arr.filter(c, (f) => f !== lead)] as const)))));
	const usable = [...twins.keys()];
	const leadOf = new Map<Fact, Fact>();
	for (const [lead, rest] of twins) for (const f of [lead, ...rest]) leadOf.set(f, lead);
	const liveSeeds = Function.pipe(
		seeds,
		Arr.filter((s) => Arr.every(s, (f) => !failed.has(f))),
		Arr.map((s) => [...new Set(Arr.getSomes(Arr.map(s, (f) => Option.fromUndefinedOr(leadOf.get(f)))))])
	);
	const meet = (facts: ReadonlyArray<Fact>): Bits => {
		const bitsets = Arr.map(facts, bitsOf);
		return Arr.isReadonlyArrayNonEmpty(bitsets) ? Arr.reduce(Arr.tailNonEmpty(bitsets), Arr.headNonEmpty(bitsets), (acc, next) => and(acc, next)) : emptySet;
	};

	const buckets = new Map<number, Array<Bits>>();
	const extents: Array<Bits> = [];
	const admit = (e: Bits) => {
		const h = hash(e);
		const bucket = buckets.get(h) ?? [];
		if (!buckets.has(h)) buckets.set(h, bucket);
		if (Arr.some(bucket, (x) => same(x, e))) return true;
		if (extents.length >= DEFAULTS.readingCap) return false;
		const copy = e.slice();
		bucket.push(copy);
		extents.push(copy);
		return true;
	};
	let truncated = false;
	for (const s of liveSeeds) admit(meet(s));
	const scratch = new Uint32Array(Math.ceil(index.length / 32) || 1);
	const sortedUsable = Arr.sort(usable, Order.mapInput(Order.Number, natural));
	grow: for (const f of sortedUsable) {
		const m = bitsOf(f);
		for (let i = 0, n = extents.length; i < n; i++) {
			const e = extents[i];
			if (e === undefined) continue;
			let any = 0;
			let whole = true;
			for (let w = 0; w < e.length; w++) {
				const ew = e[w] ?? 0;
				const v = ew & (m[w] ?? 0);
				scratch[w] = v;
				any |= v;
				if (v !== ew) whole = false;
			}
			if (any === 0 || whole) continue;
			if (!admit(scratch)) {
				truncated = true;
				break grow;
			}
		}
	}

	const costlyFirst = Arr.sort(usable, Order.mapInput(Order.flip(Order.Number), natural));
	const reaches = (facts: ReadonlyArray<Fact>, skip: Fact, e: Bits) => {
		let run: Bits | null = null;
		for (const g of facts) {
			if (g === skip) continue;
			run = run === null ? bitsOf(g) : and(run, bitsOf(g));
			if (same(run, e)) return true;
		}
		return false;
	};
	const exact: ReadonlyArray<Extent> = Arr.map(extents, (e) => {
		const intent = Arr.filter(usable, (f) => subset(e, bitsOf(f)));
		let facts: ReadonlyArray<Fact> = intent;
		for (const f of costlyFirst) {
			if (!Arr.contains(facts, f) || facts.length === 1) continue;
			const rest = Arr.filter(facts, (g) => g !== f);
			if (Arr.some(liveSeeds, (s) => Arr.every(s, (g) => Arr.contains(rest, g))) && reaches(facts, f, e)) facts = rest;
		}
		return { facts, implied: Arr.filter(intent, (f) => !Arr.contains(facts, f)), set: e, size: sizeOf(e), loaded: true };
	});
	const coarse: ReadonlyArray<Extent> = Function.pipe(
		counted,
		Arr.filter((f) => Arr.contains(usable, f)),
		Arr.map((f): Extent => ({ facts: [f], implied: [], set: bitsOf(f), size: sizeOfFact(f), loaded: false }))
	);

	const sharedClasses = Function.pipe(
		shared,
		Arr.filter((f): f is ItemFact => f._tag === 'item' && f.p === INSTANCE_OF && !failed.has(f)),
		Arr.sort(Order.mapInput(Order.Number, cost))
	);
	const classesOf = (set: Bits) => Arr.filter(sharedClasses, (k) => subset(set, bitsOf(k)));
	const ofOneKind = (set: Bits) => sharedClasses.length === 0 || classesOf(set).length > 0;
	const kindOf = (r: Extent): Fact | null =>
		Option.getOrNull(Arr.findFirst(r.facts, (f) => f._tag === 'item' && f.p === INSTANCE_OF))
		?? Option.getOrNull(Arr.head(classesOf(r.set)));

	const factFor = (p: string, v: string): Option.Option<ItemFact> => {
		const fromUsable = Arr.findFirst(usable, (f): f is ItemFact => f._tag === 'item' && f.p === p && f.v === v);
		if (Option.isSome(fromUsable)) return fromUsable;
		return Arr.findFirst(shared, (f): f is ItemFact => f._tag === 'item' && f.p === p && f.v === v && leadOf.has(f));
	};
	const kindFor = (v: string): Option.Option<ItemFact> => {
		const exactKind = factFor(INSTANCE_OF, v);
		if (Option.isSome(exactKind)) return exactKind;
		return Arr.findFirst(shared, (f): f is ItemFact => f._tag === 'item' && f.v === v && leadOf.has(f));
	};
	const keptBy: Array<KeptBy> = [];
	for (const rule of rules) {
		const kindPart = kindFor(rule.kind);
		const condParts = Arr.map(rule.conditions, (c) => factFor(c.p, c.v));
		if (Option.isNone(kindPart) || !Arr.every(condParts, Option.isSome)) continue;
		const conditionFacts = Arr.getSomes(condParts);
		const allFacts: ReadonlyArray<ItemFact> = [kindPart.value, ...conditionFacts];
		const leads = [...new Set(Arr.getSomes(Arr.map(allFacts, (f) => Option.fromUndefinedOr(leadOf.get(f)))))];
		const conditionLeads = [...new Set(Arr.getSomes(Arr.map(conditionFacts, (f) => Option.fromUndefinedOr(leadOf.get(f)))))];
		keptBy.push({ rule, leads, set: meet(leads), conditionLeads, conditionFacts });
	}
	const statesAll = (k: KeptBy, r: Extent) => {
		const conditions = Arr.filter(r.facts, (f) => !(f._tag === 'item' && f.p === INSTANCE_OF));
		if (conditions.length === 0) return k.rule.conditions.length === 0 && Arr.some(r.facts, (f) => f._tag === 'item' && f.p === INSTANCE_OF && f.v === k.rule.kind);
		return Arr.every(conditions, (f) => f._tag === 'item' && Arr.some(k.conditionFacts, (g) => g === f || (g.p === f.p && g.v === f.v)));
	};
	const keptFor = (r: Extent): Kept | null => {
		const hits = Arr.sort(
			Arr.filter(keptBy, (k) => (r.loaded
				? same(k.set, r.set) && statesAll(k, r)
				: r.facts.length === 1 && k.conditionLeads.length === 1 && k.conditionLeads[0] === r.facts[0] && subset(r.set, k.set))),
			Order.make((a: KeptBy, b: KeptBy) => {
				const urlDiff = Number(b.rule.url !== null && b.rule.url !== '') - Number(a.rule.url !== null && a.rule.url !== '');
				if (urlDiff !== 0) return urlDiff < 0 ? -1 : 1;
				const listDiff = Number(/^list of/iu.test(b.rule.label)) - Number(/^list of/iu.test(a.rule.label));
				if (listDiff !== 0) return listDiff < 0 ? -1 : 1;
				return order(a.rule.item, b.rule.item);
			})
		);
		return Option.match(Arr.head(hits), {
			onNone: () => null,
			onSome: (best) => ({ label: best.rule.label, url: best.rule.url, conditions: best.conditionFacts })
		});
	};

	const better = Arr.map(named, (id) => {
		const f = fame.get(id) ?? 0;
		const w = builder(index.length);
		for (let i = 0; i < index.length; i++) {
			const otherId = index[i];
			if (otherId !== undefined && (fame.get(otherId) ?? 0) > f) w.set(i);
		}
		return w.bits();
	});
	const ranksOf = (r: Extent) => Arr.map(better, (b) => {
		const rank = 1 + sizeOf(and(r.set, b));
		return !r.loaded && rank > 40 ? Math.max(41, r.size / 2) : rank;
	});
	// a list that holds nothing beyond the named things is left out
	const enough = named.length + 1;

	const obscure = (f: Fact) => f._tag === 'item' && f.p !== INSTANCE_OF && !isKeptValue(f);
	const partsOf = (conditions: ReadonlyArray<Fact>): ListParts => {
		let dim = 0;
		let props = 0;
		let rest = 0;
		let unkept = 0;
		for (const f of conditions) {
			const c = conditionParts(f);
			props += c.props;
			rest += c.rest;
			if (obscure(f)) dim++;
			if (f._tag === 'item' && f.p !== INSTANCE_OF && !isKeptValue(f)) unkept++;
		}
		const countBits = COUNT_BITS[Math.min(conditions.length, COUNT_BITS.length - 1)] ?? 0;
		return { _tag: 'rule', base: kindCost + countBits + rest, props, obscure: dim, unkept };
	};
	const statedConditions = (r: { readonly facts: ReadonlyArray<Fact> }) => {
		const firstKind = Arr.findFirst(r.facts, (f) => f._tag === 'item' && f.p === INSTANCE_OF);
		return Arr.filter(r.facts, (f) => !Option.exists(firstKind, (k) => k === f));
	};
	const seen = new Set<string>();
	const lists: Array<ListDef> = [];
	for (const r of [...exact, ...coarse]) {
		if (r.size < enough || !ofOneKind(r.set)) continue;
		const key = keyOfList(r.facts);
		if (seen.has(key)) continue;
		seen.add(key);
		const kept = keptFor(r);
		const conditions = Arr.filter(r.facts, (f) => !(f._tag === 'item' && f.p === INSTANCE_OF));
		const group = kept === null ? (conditions.length > 0 && Arr.every(conditions, isKeptValue) ? 'mixed' : 'other') : 'kept';
		const parts = partsOf(kept?.conditions ?? statedConditions(r));
		lists.push({ key, facts: r.facts, implied: r.implied, set: r.set, size: r.size, loaded: r.loaded, prior: 0, sampling: 0, ranks: ranksOf(r), parts, kept, kind: kindOf(r), group });
	}
	const narrowest = Option.getOrNull(Arr.head(Arr.sort(sharedClasses, Order.mapInput(Order.Number, sizeOfFact))));
	for (const c of shelves) {
		const w = builder(index.length);
		for (const id of c.members) {
			const pos = at.get(id);
			if (pos !== undefined) w.set(pos);
		}
		const set = w.bits();
		let best: Fact | null = null;
		let bestHeld = 0;
		for (const k of sharedClasses) {
			const held = sizeOf(and(set, bitsOf(k)));
			if (held > bestHeld || (held === bestHeld && best !== null && sizeOfFact(k) < sizeOfFact(best))) {
				best = k;
				bestHeld = held;
			}
		}
		const size = sizeOf(set);
		if (size < enough) continue;
		const shelf = {
			title: c.title,
			url: c.url,
			size: c.members.length,
			...(c.unmatched === undefined ? {} : { unmatched: c.unmatched })
		};
		const related = best === null ? set : and(set, bitsOf(best));
		// A broader topic (e.g. discoveries by Galileo) adds little evidence when a
		// category already names exactly the objects of this kind (the Galilean moons).
		const broader = best !== null && bestHeld < size && Arr.some(shelves, (other) =>
			other.members.length === bestHeld && Arr.every(other.members, (id) => {
				const pos = at.get(id);
				return pos !== undefined && getBit(related, pos) === 1;
			})
		);
		// Overlap is evidence for a rule, not permission to give it the category’s name or members.
		for (let i = 0; i < lists.length; i++) {
			const list = lists[i];
			if (list === undefined || !list.loaded || list.memberIds !== undefined) continue;
			const both = sizeOf(and(list.set, set));
			if (both / (list.size + size - both) >= 0.9) lists[i] = { ...list, group: 'kept' };
		}
		const twinIndex = Arr.findFirstIndex(lists, (l) => l.loaded && l.memberIds === undefined && same(l.set, set));
		if (Option.isSome(twinIndex)) {
			const twin = lists[twinIndex.value];
			if (twin !== undefined) {
				lists[twinIndex.value] = {
					...twin,
					category: shelf,
					kept: twin.kept ?? { label: c.title, url: c.url, conditions: statedConditions(twin) },
					group: 'kept'
				};
			}
			continue;
		}
		const r: Extent = { facts: [], implied: [], set, size, loaded: true };
		lists.push({
			key: 'cat:' + c.title,
			facts: [],
			implied: [],
			set,
			size,
			loaded: true,
			kept: { label: c.title, url: c.url },
			kind: best ?? narrowest,
			group: broader ? 'other' : 'kept',
			category: shelf,
			memberIds: new Set(c.members),
			prior: 0,
			sampling: 0,
			ranks: ranksOf(r),
			parts: { _tag: 'category', base: kindCost + (COUNT_BITS[1] ?? 0), props: 0 },
		});
	}
	let more = false;
	for (const l of lists) {
		if (l.category === undefined || l.memberIds !== undefined) continue;
		for (const f of statedConditions(l)) {
			if (f._tag === 'item' && !isKeptValue(f)) {
				keptValues.add(f.p + '=' + f.v);
				more = true;
			}
		}
	}
	const updatedLists = more ? Arr.map(lists, (l): ListDef => {
		if (l.memberIds !== undefined) return l;
		const conditions = Arr.filter(l.facts, (f) => !(f._tag === 'item' && f.p === INSTANCE_OF));
		const group = l.group === 'kept' ? 'kept' : conditions.length > 0 && Arr.every(conditions, isKeptValue) ? 'mixed' : 'other';
		const parts = partsOf(l.kept?.conditions ?? statedConditions(l));
		return { ...l, group, parts };
	}) : lists;
	const priced = price(updatedLists);
	const shownCost = (f: Fact) => {
		if (f._tag === 'item' && f.p === INSTANCE_OF) return kindCost;
		const c = conditionParts(f);
		return c.props + c.rest + (obscure(f) ? 3 : 0);
	};
	return {
		named,
		known: loaded,
		shared,
		single,
		index,
		at,
		fame,
		has,
		usable,
		lists: priced,
		kinds: sharedClasses,
		cost,
		natural: shownCost,
		gaps,
		notes: {
			index: index.length,
			lists: priced.length,
			truncated,
			untested: failed.size,
			seeds: seeds.length,
			large: large.length,
			kept: keptBy.length,
			rules: rules.length,
			categories: Arr.map(shelves, (c) => c.title),
		},
	};
});
// particular", "concrete object" and "endurant". Two things always share them, and no one means them as a list.
const UPPER_ONTOLOGY = new Set([
	'Q35120', 'Q223557', 'Q4406616', 'Q123139280', 'Q132907471', 'Q103940464', 'Q141183644', 'Q141493485', 'Q141681465', 'Q141159271',
	'Q141158817', 'Q53617489', 'Q53617407', 'Q142645406', 'Q67518978', 'Q58415929', 'Q35459920', 'Q1970309', 'Q142207230', 'Q142293661',
	'Q142364219', 'Q142342718', 'Q111360549', 'Q125598382', 'Q141222018',
]);

function sharedFacts(yes: ReadonlyArray<Known>, anc: Ancestors): ReadonlyArray<Fact> {
	const firstThing = yes[0];
	if (firstThing === undefined) return [];
	const perThing = Arr.map(yes, (thing) => factsOf(thing, anc));
	const firstFacts = perThing[0];
	if (firstFacts === undefined) return [];
	const initial = Arr.filter([...firstFacts.values()], (f) =>
		Arr.every(perThing, (m) => m.has(keyOf(f)))
		&& !(f.p === INSTANCE_OF && f.t !== 'P279')
		&& !UPPER_ONTOLOGY.has(f.v)
	);
	const isAbove = (t: string, low: string, high: string) => anc.get(t)?.get(low)?.has(high) === true;
	const shared = Arr.filter(initial, (f) => !Arr.some(initial, (g) => g !== f && g.p === f.p && g.t === f.t && isAbove(g.t, g.v, f.v) && !isAbove(g.t, f.v, g.v)));
	const all: Array<Fact> = [...shared];
	for (const p of Arr.filter([...firstThing.years.keys()], (q) => Arr.every(yes, (thing) => thing.years.has(q)))) {
		const years = Arr.flatMap(yes, (thing) => thing.years.get(p) ?? []);
		if (!Arr.isReadonlyArrayNonEmpty(years)) continue;
		all.push({ _tag: 'year', p, lo: Arr.min(years, Num.Order), hi: Arr.max(years, Num.Order) });
	}
	return Arr.sort(all, Order.make((f: Fact, g: Fact) => order(keyOf(f), keyOf(g))));
}

/** Omit unresolved lists. A single known counterexample settles a conjunction even if another fact failed. */
export const membershipOf = Effect.fnUntraced(function*(
	space: { readonly usable: ReadonlyArray<Fact>; readonly lists: ReadonlyArray<Pick<ListDef, 'key' | 'facts' | 'memberIds'>> },
	id: ItemId
): Effect.fn.Return<Map<string, boolean>, never, Wikidata> {
	const read = yield* Wikidata;
	const at = new Map<ItemId, number>([[id, 0]]);
	const { bits, failed } = yield* read.test(space.usable, [id], at);
	const known = new Map<string, boolean>();
	for (const { key, memberIds, facts } of space.lists) {
		if (memberIds !== undefined) known.set(key, memberIds.has(id));
		else if (Arr.some(facts, (f) => {
			if (failed.has(f)) return false;
			const set = bits.get(f);
			return set !== undefined && getBit(set, 0) === 0;
		})) known.set(key, false);
		else if (!Arr.some(facts, (f) => failed.has(f))) known.set(key, true);
	}
	return known;
});

export function price(lists: ReadonlyArray<ListDef>): ReadonlyArray<ListDef> {
	if (lists.length === 0) return lists;
	const n = lists[0]?.ranks.length ?? 2;
	const rawPriors = Arr.map(lists, (l) => {
		const partsBits = Match.value(l.parts).pipe(
			Match.tagsExhaustive({
				rule: (parts) => parts.base + DEFAULTS.alpha * parts.props + DEFAULTS.obscureBits * parts.obscure + DEFAULTS.unkeptBits * parts.unkept,
				category: (parts) => parts.base + DEFAULTS.alpha * parts.props + DEFAULTS.categoryBits
			})
		);
		const base = partsBits - (l.group === 'kept' ? DEFAULTS.keptBits : l.group === 'mixed' ? DEFAULTS.mixedBits : 0);
		return l.size <= n + 1 ? base + DEFAULTS.tinyBits : base;
	});
	if (!Arr.isReadonlyArrayNonEmpty(rawPriors)) return lists;
	const low = Arr.min(rawPriors, Num.Order);
	const z = Math.log2(Arr.reduce(rawPriors, 0, (sum, prior) => sum + 2 ** (low - prior)));
	const harmonic = (size: number) => (size < 1 ? 1 : Math.log(size) + 0.5772 + 1 / (2 * size));
	return Arr.map(lists, (l, index): ListDef => {
		const prior = (rawPriors[index] ?? low) - low + z;
		const sampling = Arr.reduce(l.ranks, 0, (sum, rank) => sum - Math.log2(DEFAULTS.uniformShare / l.size + (1 - DEFAULTS.uniformShare) / (rank * harmonic(l.size))));
		return { ...l, prior, sampling };
	});
}

function provisional(shared: ReadonlyArray<Fact>, single: ReadonlyMap<Fact, number>, natural: (f: Fact) => number): ReadonlyArray<ProvisionalList> {
	const kinds = Arr.filter(shared, (f): f is ItemFact => f._tag === 'item' && f.p === INSTANCE_OF);
	const kind = Option.getOrNull(Arr.head(Arr.sort(kinds, Order.mapInput(Order.Number, (f: Fact) => single.get(f) ?? Infinity))));
	return Function.pipe(
		shared,
		Arr.map((f): Option.Option<ProvisionalList> => {
			const size = single.get(f);
			if (size === undefined || !Number.isFinite(size) || size <= 2 || size > DEFAULTS.factCap) return Option.none();
			return Option.some({ key: keyOfList([f]), facts: [f], size, kind, kept: null, score: natural(f) + 2 * Math.log2(size) });
		}),
		Arr.getSomes,
		Arr.sort(Order.mapInput(Order.Number, (item: ProvisionalList) => item.score)),
		Arr.take(6)
	);
}
