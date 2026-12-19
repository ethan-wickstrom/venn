import { getBit } from './bits.ts';
import { jaccard, known, positionsOf } from './belief.ts';
import type { Belief, ListClass } from './belief.ts';
import type { Space } from './space.ts';

export type Choice = { kind: 'thing'; id: string; score: number } | { kind: 'rule'; key: string; score: number };

export const ASKING = {
	minScore: 0.01, // stop asking when no question is expected to remove this much confusion between tables
	ruleKnown: 0.75, // the chance a person recognizes their list from its rule
	ruleWeight: 0.8, // rule questions take longer to answer than thing questions (Cakmak and Thomaz)
	pool: 80, // how many things are weighed as questions
	rules: true, // ask rule questions
	weighted: true, // weigh the confusion between two tables by how different they are
	// 'tables': the expected drop in the confusion between tables (EC2). 'rows': the expected number of rows a question
	// puts right, as the drop in the summed uncertainty of the rows, min(chance, 1 - chance) for each.
	criterion: 'rows',
	minRows: 0.5, // with 'rows', stop asking when no question is expected to put this many rows right
};

/**
 * @param closed  things the person already answered, named or removed
 * @param ruled  lists the person already answered a rule question about
 */
export function choose(space: Space, belief: Belief, classes: ListClass[], closed: Set<string>, ruled: Set<string>, tuning: Partial<typeof ASKING> = {}): Choice | null {
	const t = { ...ASKING, ...tuning };
	if (!classes.length) return null;
	classes = classes.slice(0, 40);
	const masses = classes.map((c) => c.mass);
	const other = belief.other;
	const K = classes.length, far = new Float64Array(K * K);
	for (let a = 0; a < K; a++) for (let b = a + 1; b < K; b++) far[a * K + b] = t.weighted ? 1 - jaccard(space.lists[classes[a].lead], space.lists[classes[b].lead]) : 1;
	const gini = (ms: number[], o: number) => {
		let z = o; for (const m of ms) z += m;
		if (z <= 0) return 0;
		let s = 0, all = 0;
		for (let a = 0; a < K; a++) { all += ms[a]; for (let b = a + 1; b < K; b++) s += ms[a] * ms[b] * far[a * K + b]; }
		return (2 * s + 2 * o * all) / (z * z);
	};
	const now = gini(masses, other);
	if (now < 1e-4) return null;

	const pool = new Set<number>();
	const fameOf = (i: number) => space.fame.get(space.index[i]) ?? 0;
	const open = [];
	for (let i = 0; i < space.index.length; i++) {
		const c = belief.chance[i];
		if (c > 0.002 && c < 0.998 && !closed.has(space.index[i]) && (space.fame.get(space.index[i]) ?? 0) > 0) open.push(i);
	}
	open.sort((a, b) => known(fameOf(b)) * Math.min(belief.chance[b], 1 - belief.chance[b]) - known(fameOf(a)) * Math.min(belief.chance[a], 1 - belief.chance[a]) || fameOf(b) - fameOf(a));
	for (const i of open.slice(0, t.pool)) pool.add(i);
	const leads = classes.slice(0, 5).map((c) => space.lists[c.lead]);
	for (const a of leads) for (const b of leads) {
		if (a === b) continue;
		let best = -1;
		for (const i of positionsOf(a)) if (!getBit(b.set, i) && !closed.has(space.index[i]) && fameOf(i) > 0 && (best < 0 || fameOf(i) > fameOf(best))) best = i;
		if (best >= 0) pool.add(best);
	}

	if (t.criterion === 'rows') return byRows(space, belief, classes, closed, ruled, t, pool);

	let choice: Choice | null = null;
	for (const i of pool) {
		const e = belief.eps(space.index[i]);
		const inside = classes.map((c) => { let m = 0; for (const k of c.members) if (getBit(space.lists[k].set, i)) m += belief.p[k]; return m; });
		const yes = classes.map((c, j) => (1 - e) * inside[j] + e * (c.mass - inside[j]));
		const no = classes.map((c, j) => e * inside[j] + (1 - e) * (c.mass - inside[j]));
		const zy = yes.reduce((a, b) => a + b, 0) + other / 2, zn = no.reduce((a, b) => a + b, 0) + other / 2, z = zy + zn;
		const gain = now - (zy / z) * gini(yes, other / 2) - (zn / z) * gini(no, other / 2);
		const score = known(fameOf(i)) * gain;
		if (!choice || score > choice.score) choice = { kind: 'thing', id: space.index[i], score };
	}
	if (t.rules) {
		for (const [j, c] of classes.slice(0, 4).entries()) {
			const lead = space.lists[c.lead];
			if (ruled.has(lead.key) || c.mass < 0.02) continue;
			if (j === 0 && c.mass >= 0.9) continue;
			const e = 0.05;
			const yes = classes.map((d, k) => (k === j ? (1 - e) : e) * d.mass), no = classes.map((d, k) => (k === j ? e : 1 - e) * d.mass);
			const zy = yes.reduce((a, b) => a + b, 0) + e * other, zn = no.reduce((a, b) => a + b, 0) + (1 - e) * other, z = zy + zn;
			const gain = now - (zy / z) * gini(yes, e * other) - (zn / z) * gini(no, (1 - e) * other);
			const score = t.ruleKnown * t.ruleWeight * gain;
			if (!choice || score > choice.score) choice = { kind: 'rule', key: lead.key, score };
		}
	}
	return choice && choice.score >= t.minScore ? choice : null;
}

/**
 * The first engine's rule, for comparison: the thing with the most uncertain chance times its Wikipedia editions, asked
 * only when its chance is between 10% and 90%.
 */
export function chooseLikeFirstEngine(space: Space, belief: Belief, closed: Set<string>): Choice | null {
	let best: { i: number; gain: number; fame: number } | null = null;
	const entropy = (p: number) => (p <= 0 || p >= 1 ? 0 : -(p * Math.log2(p) + (1 - p) * Math.log2(1 - p)));
	for (let i = 0; i < space.index.length; i++) {
		const id = space.index[i];
		if (closed.has(id)) continue;
		const gain = entropy(belief.chance[i]);
		if (gain <= 1e-6) continue;
		const fame = space.fame.get(id) ?? 0;
		if (!best || gain * fame > best.gain * best.fame || (gain * fame === best.gain * best.fame && gain > best.gain)) best = { i, gain, fame };
	}
	if (!best) return null;
	const c = belief.chance[best.i];
	return c >= 0.1 && c < 0.9 ? { kind: 'thing', id: space.index[best.i], score: best.gain } : null;
}

function byRows(space: Space, belief: Belief, classes: ListClass[], closed: Set<string>, ruled: Set<string>, t: typeof ASKING, pool: Set<number>): Choice | null {
	const n = space.index.length, other = belief.other, scale = other < 0.99 ? 1 / (1 - other) : 1;
	const chance = scale === 1 ? belief.chance : belief.chance.map((c) => c * scale);
	const live = [];
	for (const k of belief.order) { if (belief.p[k] < 1e-6) break; live.push(k); }
	const field: number[] = [];
	for (let i = 0; i < n; i++) if (chance[i] > 1e-6 && !closed.has(space.index[i])) field.push(i);
	const wrong = (c: number) => (c < 0.5 ? c : 1 - c);
	let now = 0;
	for (const i of field) now += wrong(chance[i]);
	if (now < t.minRows) return null;
	const listMass = 1;
	const inside = new Float64Array(n);
	const after = (favored: number[], e: number, asked: number) => {
		inside.fill(0);
		let m = 0;
		for (const k of favored) { const pk = belief.p[k] * scale; m += pk; for (const i of positionsOf(space.lists[k])) inside[i] += pk; }
		const zy = (1 - e) * m + e * (listMass - m), zn = e * m + (1 - e) * (listMass - m);
		let wy = 0, wn = 0;
		for (const i of field) {
			if (i === asked) continue;
			const a = inside[i], rest = chance[i] - a;
			wy += wrong(((1 - e) * a + e * rest) / zy);
			wn += wrong((e * a + (1 - e) * rest) / zn);
		}
		const z = zy + zn;
		return (zy / z) * wy + (zn / z) * wn;
	};
	let choice: Choice | null = null;
	for (const i of pool) {
		const favored = live.filter((k) => getBit(space.lists[k].set, i));
		const gain = now - after(favored, belief.eps(space.index[i]), i);
		const score = known(space.fame.get(space.index[i]) ?? 0) * gain;
		if (!choice || score > choice.score) choice = { kind: 'thing', id: space.index[i], score };
	}
	if (t.rules) {
		for (const [j, c] of classes.slice(0, 4).entries()) {
			const lead = space.lists[c.lead];
			if (ruled.has(lead.key) || c.mass < 0.02 || (j === 0 && c.mass >= 0.9)) continue;
			const gain = now - after(c.members.filter((k) => belief.p[k] >= 1e-6), 0.05, -1);
			const score = t.ruleKnown * t.ruleWeight * gain;
			if (!choice || score > choice.score) choice = { kind: 'rule', key: lead.key, score };
		}
	}
	return choice && choice.score >= t.minRows ? choice : null;
}
