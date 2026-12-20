import * as Arr from 'effect/Array';
import * as Function from 'effect/Function';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Str from 'effect/String';

export interface ItemFact { readonly _tag: 'item'; readonly p: string; readonly t: string; readonly v: string; readonly stated?: boolean }
export interface YearFact { readonly _tag: 'year'; readonly p: string; readonly lo: number; readonly hi: number }
export type Fact = ItemFact | YearFact;
export type FactGroup =
	| { readonly _tag: 'items'; readonly p: string; readonly t: string; readonly facts: Arr.NonEmptyReadonlyArray<ItemFact> }
	| { readonly _tag: 'year'; readonly fact: YearFact };
export interface Known {
	readonly id: string;
	readonly items: ReadonlyMap<string, ReadonlySet<string>>;
	readonly years: ReadonlyMap<string, ReadonlyArray<number>>;
}
/** Hierarchy -> value -> the values above it. */
export type Ancestry = ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>>;

export const INSTANCE_OF = 'P31';
export const SUBCLASS_OF = 'P279';

/** Strings by UTF-16 code units, as `<` compares them. */
export const order: Order.Order<string> = Order.String;
/** Consecutive groups of `n`, the last one shorter. */
export const chunk = Arr.chunksOf;
export const idOf = (uri: string): string => Option.match(Str.lastIndexOf(uri, '/'), {
	onNone: () => uri,
	onSome: (at) => Str.slice(uri, at + 1)
});
export const wd = (ids: ReadonlyArray<string>): string => Function.pipe(ids, Arr.map((id: string) => 'wd:' + id), Arr.join(' '));

/** A Wikidata time's year, signed: the digits before its first `-` after the sign. */
const YEAR = /^[+-]?\d+/u;
export const yearOf = (time: string): number => {
	const year = YEAR.exec(time);
	return year === null ? Number.NaN : Number(year[0]);
};

export const keyOf = (f: Fact): string => Match.value(f).pipe(
	Match.tagsExhaustive({
		item: (item) => `${item.p}/${item.t}*=${item.v}`,
		year: (year) => `${year.p}:${year.lo}..${year.hi}`
	})
);

// Both bounds are whole years, not instants at midnight on January 1.
const condition = (subject: string, f: Fact): string => Match.value(f).pipe(
	Match.tagsExhaustive({
		item: (item) => `${subject} wdt:${item.p}/wdt:${item.t}* wd:${item.v} .`,
		year: (year) => `${subject} wdt:${year.p} ?d${year.p} . FILTER(YEAR(?d${year.p}) >= ${year.lo} && YEAR(?d${year.p}) <= ${year.hi})`
	})
);

export const where: {
	(subject?: string): (facts: ReadonlyArray<Fact>) => string;
	(facts: ReadonlyArray<Fact>, subject?: string): string;
} = Function.dual(
	(args) => Arr.isArray(args[0]),
	(facts: ReadonlyArray<Fact>, subject: string = '?x'): string => Function.pipe(facts, Arr.map((f: Fact) => condition(subject, f)), Arr.join('\n'))
);

export const keyOfList = (facts: ReadonlyArray<Fact>): string =>
	Function.pipe(facts, Arr.map((f: Fact) => keyOf(f)), Arr.sort(Order.String), Arr.join(' & '));

export const groupsOf = (facts: ReadonlyArray<Fact>): ReadonlyArray<FactGroup> => {
	const groups = new Map<string, FactGroup>();
	for (const f of facts) {
		const [key, entry] = Match.value(f).pipe(
			Match.tagsExhaustive({
				item: (item): readonly [string, FactGroup] => {
					const k = `item:${item.p}/${item.t}`;
					const existing = groups.get(k);
					return [
						k,
						existing !== undefined && existing._tag === 'items'
							? { ...existing, facts: Arr.append(existing.facts, item) }
							: { _tag: 'items', p: item.p, t: item.t, facts: [item] }
					];
				},
				year: (year): readonly [string, FactGroup] => [
					`year:${keyOf(year)}`,
					{ _tag: 'year', fact: year }
				]
			})
		);
		groups.set(key, entry);
	}
	return [...groups.values()];
};

/**
 * Every item fact a thing satisfies: each stated value, and each value above it in a hierarchy.
 * A value is stated once, in the most converging hierarchy where it has a parent (subclass-of when it has none).
 */
export const factsOf: {
	(anc: Ancestry): (thing: Known) => ReadonlyMap<string, ItemFact>;
	(thing: Known, anc: Ancestry): ReadonlyMap<string, ItemFact>;
} = Function.dual(2, (thing: Known, anc: Ancestry): ReadonlyMap<string, ItemFact> => {
	const facts = new Map<string, ItemFact>();
	const add = (f: ItemFact) => facts.set(keyOf(f), f);
	const hierarchies = [...anc.keys()];
	for (const [p, values] of thing.items) for (const v of values) {
		const stated = Option.getOrElse(Arr.findFirst(hierarchies, (t) => anc.get(t)?.has(v) === true), () => SUBCLASS_OF);
		add({ _tag: 'item', p, t: stated, v, stated: true });
		for (const [t, above] of anc) for (const a of above.get(v) ?? []) add({ _tag: 'item', p, t, v: a });
	}
	return facts;
});
