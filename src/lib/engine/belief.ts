import * as Arr from 'effect/Array';
import * as Function from 'effect/Function';
import * as Num from 'effect/Number';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Predicate from 'effect/Predicate';
import type { Answer, ItemId } from '../contract.ts';
import { getBit, members } from './bits.ts';
import type { ListDef, Space } from './space.ts';

/** One answer about a thing, and how the person gave it. */
export interface Said { readonly value: Answer; readonly how: 'answer' | 'missing' | 'drop' }

export interface Evidence {
	readonly answers: ReadonlyMap<ItemId, Said>;
	readonly rules: ReadonlyMap<string, Answer>;
	readonly picked: string | null;
}

/** For things outside the loaded ones: thing -> list key -> member. */
export type Extra = ReadonlyMap<ItemId, ReadonlyMap<string, boolean>>;

export interface Belief {
	readonly p: Readonly<Float64Array>;
	readonly other: number;
	readonly chance: Readonly<Float64Array>;
	readonly order: ReadonlyArray<number>;
	readonly empty: boolean;
	readonly eps: (id: string) => number;
}

export interface ListClass { readonly lead: number; readonly members: ReadonlyArray<number>; readonly mass: number }

export const TUNING = {
	/** The chance that an answer about a well-known thing is wrong. */
	epsilon: 0.05,
	/** Added to epsilon for a thing nobody knows, scaled by how unknown it is. */
	obscureEpsilon: 0.15,
	/**
	 * "Something else" always keeps a chance beside the lists. The prior odds against it, in bits: 5 bits is about a
	 * 1 in 33 share, as the lists' priors sum to one.
	 */
	otherBits: 5,
	/** The bits each named thing costs under "something else". */
	otherSeedBits: 3,
	/** Two lists whose Jaccard index is at least this give the same table to a person. */
	same: 0.9,
	/** How often a 'missing' or 'drop' correction is about the record rather than the list (3 to 1). */
	recordEpsilon: 0.25
};

const log2 = Math.log2;
const lg = (x: number): number => (x <= 0 ? -Infinity : log2(x));

interface RuleList { readonly list: ListDef; readonly v: Answer }

/** The value at `i`, which the caller's own indexing guarantees is in range. */
export const valueAt: {
	(i: number): (values: Readonly<Float64Array>) => number;
	(values: Readonly<Float64Array>, i: number): number;
} = Function.dual(2, (values: Readonly<Float64Array>, i: number): number => {
	const value = values[i];
	if (value === undefined) throw new RangeError(`index ${i} is outside ${values.length} values`);
	return value;
});

export const known = (fame: number): number => Num.clamp(log2(fame + 1) / log2(129), { minimum: 0.15, maximum: 1 });

const memberCache = new WeakMap<ListDef, ReadonlyArray<number>>();
export const positionsOf = (list: ListDef): ReadonlyArray<number> => {
	const cached = memberCache.get(list);
	if (cached !== undefined) return cached;
	const positions = members(list.set);
	memberCache.set(list, positions);
	return positions;
};

/**
 * Jaccard index of two lists: exact for loaded lists, a lower bound when a list is too large to load.
 */
export const jaccard: {
	(b: ListDef): (a: ListDef) => number;
	(a: ListDef, b: ListDef): number;
} = Function.dual(2, (a: ListDef, b: ListDef): number => {
	if (a === b) return 1;
	let both = 0;
	for (let i = 0; i < a.set.length; i++) {
		let w = (a.set[i] ?? 0) & (b.set[i] ?? 0);
		w -= (w >>> 1) & 0x55555555;
		w = (w & 0x33333333) + ((w >>> 2) & 0x33333333);
		both += (((w + (w >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
	}
	const either = a.size + b.size - both;
	return both / (either === 0 ? 1 : either);
});

const byChance = (p: Readonly<Float64Array>): Order.Order<number> => Order.mapInput(Order.flip(Order.Number), (k: number) => valueAt(p, k));

/** What one answer adds to the log-weight of a list that holds the thing, and of one that lacks it. */
interface Weighed { readonly id: ItemId; readonly at: number; readonly holds: number; readonly lacks: number }

/** Each list's log-weight from its prior and the evidence, -Infinity for lists past the point where none can matter. */
function weighLists(space: Space, said: ReadonlyArray<Weighed>, ruleLists: ReadonlyArray<RuleList>, picked: Option.Option<ListDef>, extra: Extra, otherW: number): Float64Array {
	const w = new Float64Array(space.lists.length).fill(-Infinity);
	let best = otherW;
	for (const k of byStart(space)) {
		const L = Arr.getUnsafe(space.lists, k);
		let s = -L.prior - L.sampling;
		if (s < best - 40) break;
		for (const a of said) {
			const inside = a.at >= 0 ? getBit(L.set, a.at) === 1 : extra.get(a.id)?.get(L.key);
			// Unknown predicts either answer equally, just as otherWeight does.
			if (inside === undefined) s += -1;
			else s += inside ? a.holds : a.lacks;
		}
		for (const r of ruleLists) {
			const e = TUNING.epsilon;
			const fits = jaccard(L, r.list) >= TUNING.same;
			s += (r.v === 'yes') === fits ? lg(1 - e) : lg(e);
		}
		if (Option.isSome(picked)) s += jaccard(L, picked.value) >= TUNING.same ? 0 : -40;
		w[k] = s;
		if (s > best) best = s;
	}
	return w;
}

export const believe: {
	(evidence: Evidence, extra: Extra): (space: Space) => Belief;
	(space: Space, evidence: Evidence, extra: Extra): Belief;
} = Function.dual(3, (space: Space, evidence: Evidence, extra: Extra): Belief => {
	const lists = space.lists;
	const eps = (id: string): number => Math.min(0.45, TUNING.epsilon + TUNING.obscureEpsilon * (1 - known(space.fame.get(id) ?? 0)) / 0.85);
	const ruleLists: Array<RuleList> = [];
	for (const [key, v] of evidence.rules) {
		if (v === 'unsure') continue;
		const list = Arr.findFirst(lists, (l) => l.key === key);
		if (Option.isSome(list)) ruleLists.push({ list: list.value, v });
	}
	const picked = evidence.picked === null ? Option.none<ListDef>() : Arr.findFirst(lists, (l) => l.key === evidence.picked);
	const otherW = otherWeight(space.named.length, evidence, ruleLists, Option.isSome(picked));
	const said: Array<Weighed> = [];
	for (const [id, a] of evidence.answers) {
		if (a.value === 'unsure') continue;
		const e = a.how === 'answer' ? eps(id) : Math.max(eps(id), TUNING.recordEpsilon);
		const yes = a.value === 'yes';
		said.push({ id, at: space.at.get(id) ?? -1, holds: yes ? lg(1 - e) : lg(e), lacks: yes ? lg(e) : lg(1 - e) });
	}
	const w = weighLists(space, said, ruleLists, picked, extra, otherW);
	let top = otherW;
	for (const x of w) if (x > top) top = x;
	const p = new Float64Array(lists.length);
	let total = 0;
	const visible: Array<number> = [];
	for (const [k, x] of w.entries()) {
		if (x > top - 40) {
			const pk = 2 ** (x - top);
			p[k] = pk;
			total += pk;
			visible.push(k);
		}
	}
	const o = 2 ** (otherW - top);
	total += o;
	for (const [k, x] of p.entries()) p[k] = x / total;
	const order = Function.pipe(visible, Arr.filter((k: number) => valueAt(p, k) > 1e-12), Arr.sort(byChance(p)));
	return { p, other: o / total, chance: rowChances(space, p, order), order, empty: order.length === 0, eps };
});

function otherWeight(n: number, evidence: Evidence, ruleLists: ReadonlyArray<RuleList>, picked: boolean): number {
	let w = -TUNING.otherBits - n * TUNING.otherSeedBits;
	for (const [, a] of evidence.answers) if (a.value !== 'unsure') w -= 1;
	for (const r of ruleLists) w += r.v === 'yes' ? log2(TUNING.epsilon) : log2(1 - TUNING.epsilon);
	if (picked) w -= 40;
	return w;
}

/** The lists from the likeliest prior up, which `believe` stops reading once no later list can matter. */
const starts = new WeakMap<Space, ReadonlyArray<number>>();
function byStart(space: Space): ReadonlyArray<number> {
	const cached = starts.get(space);
	if (cached !== undefined) return cached;
	const start = (k: number): number => {
		const list = Arr.getUnsafe(space.lists, k);
		return list.prior + list.sampling;
	};
	const order = Arr.sort(Arr.makeBy(space.lists.length, (k) => k), Order.mapInput(Order.Number, start));
	starts.set(space, order);
	return order;
}

export const rowChances: {
	(p: Readonly<Float64Array>, order: ReadonlyArray<number>): (space: Space) => Float64Array;
	(space: Space, p: Readonly<Float64Array>, order: ReadonlyArray<number>): Float64Array;
} = Function.dual(3, (space: Space, p: Readonly<Float64Array>, order: ReadonlyArray<number>): Float64Array => {
	const chance = new Float64Array(space.index.length);
	for (const k of order) {
		const pk = valueAt(p, k);
		if (pk < 1e-7) break;
		for (const i of positionsOf(Arr.getUnsafe(space.lists, k))) chance[i] = valueAt(chance, i) + pk;
	}
	return chance;
});

type Ranked = Pick<Belief, 'p' | 'order'>;
interface Gathering { readonly lead: number; readonly members: Array<number>; mass: number }

/**
 * Lists that give the same table to a person (Jaccard at least `same`) form one class. The page shows one list per
 * class, with the class's chance, and questions only try to tell classes apart.
 */
export const classesOf: {
	(belief: Ranked, floor?: number, most?: number): (space: Space) => Array<ListClass>;
	(space: Space, belief: Ranked, floor?: number, most?: number): Array<ListClass>;
} = Function.dual(
	(args) => Predicate.hasProperty(args[0], 'lists'),
	(space: Space, belief: Ranked, floor: number = 1e-5, most: number = 150): Array<ListClass> => {
		const classes: Array<Gathering> = [];
		for (const k of belief.order) {
			const pk = valueAt(belief.p, k);
			if (pk < floor || classes.length >= most) break;
			const L = Arr.getUnsafe(space.lists, k);
			const home = Arr.findFirst(classes, (c) => jaccard(Arr.getUnsafe(space.lists, c.lead), L) >= TUNING.same);
			if (Option.isSome(home)) {
				home.value.members.push(k);
				home.value.mass += pk;
			} else classes.push({ lead: k, members: [k], mass: pk });
		}
		return Arr.sort(classes, Order.mapInput(Order.flip(Order.Number), (c: ListClass) => c.mass));
	}
);
