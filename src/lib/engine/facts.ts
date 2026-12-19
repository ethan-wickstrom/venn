export interface ItemFact { kind: 'item'; p: string; t: string; v: string; stated?: boolean }
export interface YearFact { kind: 'year'; p: string; lo: number; hi: number }
export type Fact = ItemFact | YearFact;
export interface Known { id: string; items: Map<string, Set<string>>; years: Map<string, number[]> }

export const INSTANCE_OF = 'P31';
export const SUBCLASS_OF = 'P279';

export const order = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1);
export const chunk = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
export const idOf = (uri: string) => uri.slice(uri.lastIndexOf('/') + 1);
export const wd = (ids: string[]) => ids.map((id) => 'wd:' + id).join(' ');
export const yearOf = (time: string) => parseInt(time.slice(0, time.indexOf('-', 1)), 10);

export const keyOf = (f: Fact) => (f.kind === 'item' ? `${f.p}/${f.t}*=${f.v}` : `${f.p}:${f.lo}..${f.hi}`);

// Both bounds are whole years, not instants at midnight on January 1.
export const where = (facts: Fact[], subject = '?x') => facts.map((f) => f.kind === 'item'
	? `${subject} wdt:${f.p}/wdt:${f.t}* wd:${f.v} .`
	: `${subject} wdt:${f.p} ?d${f.p} . FILTER(YEAR(?d${f.p}) >= ${f.lo} && YEAR(?d${f.p}) <= ${f.hi})`).join('\n');

export const keyOfList = (facts: Fact[]) => facts.map(x => keyOf(x)).sort().join(' & ');

export const groupsOf = (facts: Fact[]) => {
	const groups = new Map<string, Fact[]>();
	for (const f of facts) { const k = f.kind === 'item' ? f.p + '/' + f.t : keyOf(f); (groups.get(k) ?? groups.set(k, []).get(k)!).push(f); }
	return [...groups.values()];
};

/**
 * Every item fact a thing satisfies: each stated value, and each value above it in a hierarchy.
 * A value is stated once, in the most converging hierarchy where it has a parent (subclass-of when it has none).
 * @param anc hierarchy -> value -> values above it
 */
export function factsOf(thing: Known, anc: Map<string, Map<string, Set<string>>>): Map<string, ItemFact> {
	const facts = new Map<string, ItemFact>();
	const add = (f: ItemFact) => facts.set(keyOf(f), f);
	const props = [...anc.keys()];
	for (const [p, values] of thing.items) for (const v of values) {
		add({ kind: 'item', p, t: props.find((t) => anc.get(t)!.has(v)) ?? SUBCLASS_OF, v, stated: true });
		for (const t of props) for (const a of anc.get(t)!.get(v) ?? []) add({ kind: 'item', p, t, v: a });
	}
	return facts;
}
