import type { List, Row, View } from './contract.ts';
import type { Folded } from './engine/fold.ts';

/** Display provenance is independent of the engine's membership scores and row actions. */
export function resultGroups(view: View, { named, evidence }: Folded) {
	const groups = new Map<string, string>();
	for (const row of view.table.rows) {
		const answer = evidence.answers.get(row.id);
		const label = row.zone === 'out' ? 'Removed'
			: named.includes(row.id) ? 'Your examples'
			: answer?.how === 'missing' ? 'You added'
			: answer?.value === 'yes' ? 'You confirmed'
			: row.zone === 'doubt' ? 'Possible matches' : 'Suggested matches';
		groups.set(row.id, label);
	}
	return groups;
}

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
	if (before.question?.kind === 'thing') labels[before.question.thing.id] = before.question.thing.label;
	for (const list of [...view.lists, ...before.lists]) labels[list.key] = list.title;
	return labels;
}

export const accepted = (view: View): boolean => view.status.phase === 'guessed' && view.question === null;

export const kept = <R extends Row>(rows: readonly R[]): R[] => rows.filter((row) => row.zone !== 'out' && row.exception !== 'dropped');

/**
 * A Commons thumbnail address at another standard width. Commons serves only standard widths, so the page asks
 * for 60 px and, on dense screens, 120 px, and never for a width in between.
 */
export const thumbnail = (url: string, width: 60 | 120 | 250): string => url.replace(/\/\d+px-/, `/${width}px-`);

export function filePage(url: string): string | null {
	const match = /\/commons\/thumb\/[0-9a-f]\/[0-9a-f]{2}\/([^/]+)\//.exec(url);
	return match ? `https://commons.wikimedia.org/wiki/File:${match[1]}` : null;
}

export const author = (name: string): string => name.replace(/^(.+?)\1$/, '$1').replace(/\.\s*$/, '').trim();
