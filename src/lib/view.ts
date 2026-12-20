import * as Arr from 'effect/Array';
import * as Fn from 'effect/Function';
import * as Option from 'effect/Option';
import * as Str from 'effect/String';
import type { List, Row, View } from './contract.ts';

export const emptyView: View = {
	status: { phase: 'empty', note: '' },
	named: [],
	shared: [],
	lists: [],
	other: 1,
	guess: null,
	question: null,
	table: { columns: [], rows: [], offered: [], more: 0 },
	change: null,
	query: null
};

export const guessOf = (view: View): List | undefined =>
	Option.getOrUndefined(Arr.findFirst(view.lists, (list) => list.key === view.guess));

/** What a View, and the one it replaces, call their things and lists, by id or key. */
export const labelsIn: {
	(before: View): (view: View) => Record<string, string>;
	(view: View, before: View): Record<string, string>;
} = Fn.dual(2, (view: View, before: View): Record<string, string> => {
	const labels: Record<string, string> = {};
	for (const thing of [...view.named, ...view.table.rows, ...before.table.rows]) labels[thing.id] = thing.label;
	if (before.question?._tag === 'thing') labels[before.question.thing.id] = before.question.thing.label;
	for (const list of [...view.lists, ...before.lists]) labels[list.key] = list.title;
	return labels;
});

export const accepted = (view: View): boolean => view.status.phase === 'guessed' && view.question === null;

export const kept = <R extends Row>(rows: ReadonlyArray<R>): Array<R> => Fn.pipe(rows, Arr.filter((row) => row.zone !== 'out' && row.exception !== 'dropped'));

export const initial = (label: string): string =>
	Str.toUpperCase(Fn.pipe(
		Str.replace(label, /^(the|a|an)\s+/iu, ''),
		Str.match(/[\p{L}\p{N}]/u),
		Option.match({ onNone: () => '·', onSome: (found) => found[0] })
	));
