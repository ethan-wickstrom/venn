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

export const guessOf = (view: View): List | undefined => view.lists.find((list) => list.key === view.guess);

/** What a View, and the one it replaces, call their things and lists, by id or key. */
export function labelsIn(view: View, before: View): Record<string, string> {
	const labels: Record<string, string> = {};
	for (const thing of [...view.named, ...view.table.rows, ...before.table.rows]) labels[thing.id] = thing.label;
	if (before.question?._tag === 'thing') labels[before.question.thing.id] = before.question.thing.label;
	for (const list of [...view.lists, ...before.lists]) labels[list.key] = list.title;
	return labels;
}

export const accepted = (view: View): boolean => view.status.phase === 'guessed' && view.question === null;

export const kept = <R extends Row>(rows: readonly R[]): R[] => rows.filter((row) => row.zone !== 'out' && row.exception !== 'dropped');

export const initial = (label: string) => (label.replace(/^(the|a|an)\s+/i, '').match(/[\p{L}\p{N}]/u)?.[0] ?? '·').toUpperCase();
