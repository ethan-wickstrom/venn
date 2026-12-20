import * as Arr from 'effect/Array';
import * as Function from 'effect/Function';
import * as Option from 'effect/Option';
import type { ItemId } from '../contract.ts';
import { getBit } from './bits.ts';
import { jaccard, known, positionsOf, valueAt, type Belief, type ListClass } from './belief.ts';
import type { ListDef, Space } from './space.ts';

export type Choice =
	| { readonly _tag: 'thing'; readonly id: ItemId; readonly score: number }
	| { readonly _tag: 'rule'; readonly key: string; readonly score: number };

export const ASKING = {
	// the chance a person recognizes their list from its rule
	ruleKnown: 0.75,
	// rule questions take longer to answer than thing questions (Cakmak and Thomaz)
	ruleWeight: 0.8,
	// how many things are weighed as questions
	pool: 80,
	// A question is worth the expected number of rows it puts right: the drop in the summed uncertainty of the rows,
	// min(chance, 1 - chance) for each. Stop asking when no question is expected to put this many rows right.
	minRows: 0.5,
};

/**
 * @param closed  things the person already answered, named or removed
 * @param ruled  lists the person already answered a rule question about
 */
export const choose: {
	(belief: Belief, classes: ReadonlyArray<ListClass>, closed: ReadonlySet<ItemId>, ruled: ReadonlySet<string>): (space: Space) => Choice | null;
	(space: Space, belief: Belief, classes: ReadonlyArray<ListClass>, closed: ReadonlySet<ItemId>, ruled: ReadonlySet<string>): Choice | null;
} = Function.dual(5, (space: Space, belief: Belief, classes: ReadonlyArray<ListClass>, closed: ReadonlySet<ItemId>, ruled: ReadonlySet<string>): Choice | null => {
	if (classes.length === 0) return null;
	const active = Arr.take(classes, 40);
	const masses = Arr.map(active, (c) => c.mass);
	const other = belief.other;
	const count = active.length;
	const far = new Float64Array(count * count);
	const listAt = (index: number): ListDef | undefined => space.lists[index];
	for (let a = 0; a < count; a++) {
		const classA = active[a];
		const listA = classA === undefined ? undefined : listAt(classA.lead);
		if (listA === undefined) continue;
		for (let b = a + 1; b < count; b++) {
			const classB = active[b];
			const listB = classB === undefined ? undefined : listAt(classB.lead);
			if (listB === undefined) continue;
			far[a * count + b] = 1 - jaccard(listA, listB);
		}
	}
	const gini = (ms: ReadonlyArray<number>, o: number) => {
		let z = o;
		for (const m of ms) z += m;
		if (z <= 0) return 0;
		let all = 0;
		let s = 0;
		for (let a = 0; a < count; a++) {
			const ma = ms[a] ?? 0;
			all += ma;
			for (let b = a + 1; b < count; b++) s += ma * (ms[b] ?? 0) * (far[a * count + b] ?? 0);
		}
		return (2 * s + 2 * o * all) / (z * z);
	};
	// No question is asked when the tables are barely confused, each pair weighed by how different they are.
	const now = gini(masses, other);
	if (now < 1e-4) return null;

	const pool = new Set<number>();
	const idAt = (i: number) => space.index[i];
	const fameOf = (i: number) => {
		const id = idAt(i);
		return id === undefined ? 0 : space.fame.get(id) ?? 0;
	};
	const open: Array<number> = [];
	for (let i = 0; i < space.index.length; i++) {
		const id = idAt(i);
		if (id === undefined) continue;
		const c = valueAt(belief.chance, i);
		if (c > 0.002 && c < 0.998 && !closed.has(id) && fameOf(i) > 0) open.push(i);
	}
	open.sort((a, b) => {
		const cb = valueAt(belief.chance, b);
		const ca = valueAt(belief.chance, a);
		return known(fameOf(b)) * Math.min(cb, 1 - cb) - known(fameOf(a)) * Math.min(ca, 1 - ca) || fameOf(b) - fameOf(a);
	});
	for (const i of Arr.take(open, ASKING.pool)) pool.add(i);
	const leads = Arr.getSomes(Function.pipe(Arr.take(active, 5), Arr.map((c) => Option.fromUndefinedOr(listAt(c.lead)))));
	for (const a of leads) for (const b of leads) {
		if (a === b) continue;
		let best = -1;
		for (const i of positionsOf(a)) {
			const id = idAt(i);
			if (id !== undefined && getBit(b.set, i) === 0 && !closed.has(id) && fameOf(i) > 0 && (best < 0 || fameOf(i) > fameOf(best))) best = i;
		}
		if (best >= 0) pool.add(best);
	}

	return byRows(space, belief, active, closed, ruled, pool);
});

function byRows(space: Space, belief: Belief, classes: ReadonlyArray<ListClass>, closed: ReadonlySet<ItemId>, ruled: ReadonlySet<string>, pool: ReadonlySet<number>): Choice | null {
	const n = space.index.length;
	const other = belief.other;
	const scale = other < 0.99 ? 1 / (1 - other) : 1;
	const chance = scale === 1 ? belief.chance : belief.chance.map((c) => c * scale);
	const live: Array<number> = [];
	for (const k of belief.order) {
		if (valueAt(belief.p, k) < 1e-6) break;
		live.push(k);
	}
	const field: Array<number> = [];
	for (let i = 0; i < n; i++) {
		const id = space.index[i];
		if (id !== undefined && valueAt(chance, i) > 1e-6 && !closed.has(id)) field.push(i);
	}
	const wrong = (c: number) => (c < 0.5 ? c : 1 - c);
	let now = 0;
	for (const i of field) now += wrong(valueAt(chance, i));
	if (now < ASKING.minRows) return null;
	const listMass = 1;
	const inside = new Float64Array(n);
	const after = (favored: ReadonlyArray<number>, e: number, asked: number) => {
		inside.fill(0);
		let m = 0;
		for (const k of favored) {
			const list = space.lists[k];
			if (list === undefined) continue;
			const pk = valueAt(belief.p, k) * scale;
			m += pk;
			for (const i of positionsOf(list)) inside[i] = valueAt(inside, i) + pk;
		}
		const zy = (1 - e) * m + e * (listMass - m);
		const zn = e * m + (1 - e) * (listMass - m);
		let wn = 0;
		let wy = 0;
		for (const i of field) {
			if (i === asked) continue;
			const a = valueAt(inside, i);
			const rest = valueAt(chance, i) - a;
			wy += wrong(((1 - e) * a + e * rest) / zy);
			wn += wrong((e * a + (1 - e) * rest) / zn);
		}
		const z = zy + zn;
		return (zy / z) * wy + (zn / z) * wn;
	};
	let choice: Choice | null = null;
	for (const i of pool) {
		const id = space.index[i];
		if (id === undefined) continue;
		const favored = Arr.filter(live, (k) => {
			const list = space.lists[k];
			return list !== undefined && getBit(list.set, i) === 1;
		});
		const gain = now - after(favored, belief.eps(id), i);
		const score = known(space.fame.get(id) ?? 0) * gain;
		if (choice === null || score > choice.score) choice = { _tag: 'thing', id, score };
	}
	for (const [j, c] of Arr.take(classes, 4).entries()) {
		const lead = space.lists[c.lead];
		if (lead === undefined || ruled.has(lead.key) || c.mass < 0.02 || (j === 0 && c.mass >= 0.9)) continue;
		const favored = Arr.filter(c.members, (k) => valueAt(belief.p, k) >= 1e-6);
		const gain = now - after(favored, 0.05, -1);
		const score = ASKING.ruleKnown * ASKING.ruleWeight * gain;
		if (choice === null || score > choice.score) choice = { _tag: 'rule', key: lead.key, score };
	}
	return choice !== null && choice.score >= ASKING.minRows ? choice : null;
}
