import * as Arr from 'effect/Array';
import * as Fn from 'effect/Function';
import * as Match from 'effect/Match';
import type { Answer, Command, ItemId, ListKey, PropertyId } from '../contract.ts';

/** What a session's commands add up to, in the order the person gave them. */
export interface Folded {
	readonly named: ReadonlyArray<{ readonly id: ItemId; readonly cells: ReadonlyArray<string> }>;
	readonly answers: ReadonlyArray<{ readonly thing: ItemId; readonly value: Answer }>;
	readonly forced: ListKey | null;
	readonly excluded: ReadonlyArray<ListKey>;
	readonly picked: ListKey | null;
	readonly missing: ReadonlyArray<ItemId>;
	readonly dropped: ReadonlyArray<ItemId>;
	readonly columns: ReadonlyArray<PropertyId>;
	readonly removed: ReadonlyArray<PropertyId>;
}

const start: Folded = {
	named: [],
	answers: [],
	forced: null,
	excluded: [],
	picked: null,
	missing: [],
	dropped: [],
	columns: [],
	removed: []
};

const including = <A>(items: ReadonlyArray<A>, item: A): ReadonlyArray<A> => (Arr.contains(items, item) ? items : [...items, item]);
const without = <A>(items: ReadonlyArray<A>, item: A): ReadonlyArray<A> => Fn.pipe(items, Arr.filter((other) => other !== item));

const refuse = (folded: Folded, list: ListKey): Folded => ({
	...folded,
	excluded: including(folded.excluded, list),
	forced: folded.forced === list ? null : folded.forced,
	picked: folded.picked === list ? null : folded.picked
});

const step = (folded: Folded, command: Command): Folded =>
	Match.value(command).pipe(
		Match.tag('name', (name) =>
			Fn.pipe(folded.named, Arr.some((named) => named.id === name.id))
				? folded
				: { ...folded, named: [...folded.named, { id: name.id, cells: name.cells ?? [] }] }),
		Match.tag('unname', (unname) => ({ ...folded, named: Fn.pipe(folded.named, Arr.filter((named) => named.id !== unname.id)) })),
		Match.tag('answer', (answer) => ({
			...folded,
			answers: [...Fn.pipe(folded.answers, Arr.filter((given) => given.thing !== answer.thing)), { thing: answer.thing, value: answer.value }]
		})),
		Match.tag('rule', (rule) =>
			Match.value(rule.value).pipe(
				Match.when('yes', () => ({ ...folded, forced: rule.list })),
				Match.when('no', () => refuse(folded, rule.list)),
				Match.when('unsure', () => folded),
				Match.exhaustive
			)),
		Match.tag('pick', (pick) => ({ ...folded, picked: pick.list, excluded: without(folded.excluded, pick.list) })),
		Match.tag('missing', (missing) => ({ ...folded, missing: including(folded.missing, missing.id), dropped: without(folded.dropped, missing.id) })),
		Match.tag('drop', (drop) => ({ ...folded, dropped: including(folded.dropped, drop.id), missing: without(folded.missing, drop.id) })),
		Match.tag('column', (column) => ({
			...folded, columns: including(folded.columns, column.property), removed: without(folded.removed, column.property)
		})),
		Match.tag('uncolumn', (uncolumn) => ({
			...folded, columns: without(folded.columns, uncolumn.property), removed: including(folded.removed, uncolumn.property)
		})),
		Match.exhaustive
	);

export const fold = (commands: ReadonlyArray<Command>): Folded => Arr.reduce(commands, start, step);
