import { getBit, members } from './bits.ts';
import type { Space, ListDef } from './space.ts';
import type { Answer } from '../contract.ts';

export interface Evidence {
	answers: Map<string, { value: Answer; how: 'answer' | 'missing' | 'drop' }>;
	rules: Map<string, Answer>;
	picked: string | null;
}

export interface Belief { p: Float64Array; other: number; chance: Float64Array; order: number[]; empty: boolean; eps: (id: string) => number }

export interface ListClass { lead: number; members: number[]; mass: number }

export const TUNING = {
	epsilon: 0.05, // the chance that an answer about a well-known thing is wrong; 0 removes contradicted lists outright
	obscureEpsilon: 0.15, // added to epsilon for a thing nobody knows, scaled by how unknown it is
	other: true, // keep a chance for "something else"
	otherBits: 5, // the prior odds against "something else", in bits: 5 bits is about a 1 in 33 share, as the lists' priors sum to one
	otherSize: 1000, // the size of a typical list the space does not hold, for the named things' likelihood
	otherSeedBits: 3, // when set, the bits each named thing costs under "something else", in place of log2(otherSize)
	same: 0.9, // two lists whose Jaccard index is at least this give the same table to a person
	recordEpsilon: 0.25, // how often a 'missing' or 'drop' correction is about the record rather than the list (3 to 1)
};

const log2 = Math.log2;

interface RuleList { list: ListDef; v: Answer }

export const known = (fame: number) => Math.min(1, Math.max(0.15, log2(fame + 1) / log2(129)));

const memberCache = new WeakMap<ListDef, number[]>();
export const positionsOf = (list: ListDef): number[] => { let m = memberCache.get(list); if (!m) { m = members(list.set); memberCache.set(list, m); } return m; };

/**
 * Jaccard index of two lists: exact for loaded lists, a lower bound when a list is too large to load.
 */
export function jaccard(a: ListDef, b: ListDef) {
	if (a === b) return 1;
	let both = 0;
	for (let i = 0; i < a.set.length; i++) { let w = a.set[i] & b.set[i]; w -= (w >>> 1) & 0x55555555; w = (w & 0x33333333) + ((w >>> 2) & 0x33333333); both += (((w + (w >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; }
	return both / (a.size + b.size - both || 1);
}

/**
 * @param extra  for things outside the loaded ones: list key -> member
 */
export function believe(space: Space, evidence: Evidence, extra: Map<string, Map<string, boolean>>, tuning: Partial<typeof TUNING> = {}): Belief {
	const t = { ...TUNING, ...tuning };
	const lists = space.lists;
	const n = space.named.length;
	const eps = (id: string) => (t.epsilon === 0 ? 0 : Math.min(0.45, t.epsilon + t.obscureEpsilon * (1 - known(space.fame.get(id) ?? 0)) / 0.85));
	const lg = (x: number) => (x <= 0 ? -Infinity : log2(x));

	const w = new Float64Array(lists.length).fill(-Infinity);
	const ruleLists = [...evidence.rules].filter(([, v]) => v !== 'unsure').map(([key, v]) => ({ list: lists.find((l) => l.key === key), v })).filter((r) => r.list) as RuleList[];
	const picked = evidence.picked ? lists.find((l) => l.key === evidence.picked) ?? null : null;
	const otherW = otherWeight(t, n, evidence, ruleLists, picked);
	let best = otherW;
	const said = [];
	for (const [id, a] of evidence.answers) {
		if (a.value === 'unsure') continue;
		const e = a.how === 'answer' ? eps(id) : Math.max(eps(id), t.recordEpsilon), yes = a.value === 'yes';
		said.push({ id, at: space.at.get(id) ?? -1, holds: yes ? lg(1 - e) : lg(e), lacks: yes ? lg(e) : lg(1 - e) });
	}
	for (const k of byStart(space)) {
		const L = lists[k];
		let s = -L.prior - L.sampling;
		if (s < best - 40) break;
		for (const a of said) {
			const inside = a.at >= 0 ? (L.set[a.at >>> 5] >>> (a.at & 31)) & 1 : extra.get(a.id)?.get(L.key) ? 1 : 0;
			s += inside ? a.holds : a.lacks;
		}
		for (const r of ruleLists) { const e = t.epsilon === 0 ? 0 : t.epsilon; const fits = jaccard(L, r.list) >= t.same; s += (r.v === 'yes') === fits ? lg(1 - e) : lg(e); }
		if (picked) s += jaccard(L, picked) >= t.same ? 0 : -40;
		w[k] = s;
		if (s > best) best = s;
	}
	let top = otherW;
	for (const x of w) if (x > top) top = x;
	const p = new Float64Array(lists.length);
	let total = 0;
	if (top === -Infinity) return { p, other: lists.length ? 0 : 1, chance: new Float64Array(space.index.length), order: [], empty: true, eps };
	const visible = [];
	for (let k = 0; k < lists.length; k++) if (w[k] > top - 40) { p[k] = 2 ** (w[k] - top); total += p[k]; visible.push(k); }
	const o = otherW === -Infinity ? 0 : 2 ** (otherW - top);
	total += o;
	for (let k = 0; k < lists.length; k++) p[k] /= total;
	const other = o / total;
	const order = visible.filter((k) => p[k] > 1e-12).sort((a, b) => p[b] - p[a]);
	const chance = rowChances(space, p, order);
	return { p, other, chance, order, empty: order.length === 0, eps };
}

function otherWeight(t: typeof TUNING, n: number, evidence: Evidence, ruleLists: RuleList[], picked: ListDef | null) {
	if (!t.other) return -Infinity;
	let w = -t.otherBits - n * (t.otherSeedBits ?? log2(t.otherSize));
	for (const [, a] of evidence.answers) if (a.value !== 'unsure') w -= 1;
	for (const r of ruleLists) w += r.v === 'yes' ? log2(t.epsilon || 1e-9) : log2(1 - t.epsilon);
	if (picked) w -= 40;
	return w;
}

const starts = new WeakMap<Space, number[]>();
function byStart(space: Space) {
	let order = starts.get(space);
	if (!order) { order = [...space.lists.keys()].sort((a, b) => (space.lists[a].prior + space.lists[a].sampling) - (space.lists[b].prior + space.lists[b].sampling)); starts.set(space, order); }
	return order;
}

export function rowChances(space: Space, p: Float64Array, order: number[]) {
	const chance = new Float64Array(space.index.length);
	for (const k of order) { if (p[k] < 1e-7) break; const pk = p[k]; for (const i of positionsOf(space.lists[k])) chance[i] += pk; }
	return chance;
}

/**
 * Lists that give the same table to a person (Jaccard at least `same`) form one class. The page shows one list per
 * class, with the class's chance, and questions only try to tell classes apart.
 */
export function classesOf(space: Space, belief: { p: Float64Array; order: number[] }, same = TUNING.same, floor = 1e-5, most = 150): ListClass[] {
	const classes: ListClass[] = [];
	for (const k of belief.order) {
		if (belief.p[k] < floor || classes.length >= most) break;
		const L = space.lists[k];
		const home = classes.find((c) => jaccard(space.lists[c.lead], L) >= same);
		if (home) { home.members.push(k); home.mass += belief.p[k]; } else classes.push({ lead: k, members: [k], mass: belief.p[k] });
	}
	return classes.sort((a, b) => b.mass - a.mass);
}
