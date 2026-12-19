import * as Match from 'effect/Match';
import type { Machine } from '../machine.ts';
import type { ItemId, Row, Status, View } from '../contract.ts';
import { emptyView } from '../view.ts';

const MOST_ROWS_TO_FLASH = 6;

export interface ShownRow extends Row {
	leaving: boolean;
}

export type Work = { _tag: 'idle' } | { _tag: 'frozen' } | { _tag: 'running'; progress: Status | null };

export interface State {
	view: View;
	/** The table's rows, with the rows the last View ruled out kept for one fold. */
	rows: ShownRow[];
	/** Rows the last View made sure or brought in. */
	fresh: ReadonlySet<ItemId>;
	/** Counts the Views shown whole. */
	beat: number;
	work: Work;
}

/** `Ask` is whatever the engine is to be asked. This machine only hands it on. */
export type Event<Ask> =
	| { _tag: 'asked'; ask: Ask; replace?: boolean }
	| { _tag: 'cleared' }
	| { _tag: 'viewed'; view: View; done: boolean }
	| { _tag: 'repaired'; view: View }
	| { _tag: 'failed'; message: string }
	| { _tag: 'froze'; view: View }
	| { _tag: 'swept' };

/** `ask` replaces whatever was asked before. `cancel` says the last thing asked is no longer wanted. */
export type Effect<Ask> = { _tag: 'ask'; ask: Ask } | { _tag: 'cancel' } | { _tag: 'showed'; view: View; before: View };

export function mergeRows(shown: ShownRow[], next: Row[]): ShownRow[] {
	const kept = new Set(next.map((row) => row.id));
	const before = new Map(shown.filter((row) => !row.leaving && row.zone === 'doubt').map((row, index) => [row.id, index]));
	const steady = next.filter((row) => row.zone === 'doubt' && before.has(row.id));
	const inOldOrder = [...steady].sort((a, b) => before.get(a.id)! - before.get(b.id)!);
	let turn = 0;
	const ordered = next.map((row) => (row.zone === 'doubt' && before.has(row.id) ? inOldOrder[turn++]! : row));
	const merged: ShownRow[] = ordered.map((row) => ({ ...row, leaving: false }));
	let anchor = -1;
	for (const row of shown) {
		if (row.leaving) continue;
		if (kept.has(row.id)) {
			anchor = merged.findIndex((entry) => entry.id === row.id);
			continue;
		}
		merged.splice(anchor + 1, 0, { ...row, leaving: true });
		anchor += 1;
	}
	return merged;
}

function freshIn(view: View, before: View): ReadonlySet<ItemId> {
	const had = new Map(before.table.rows.map((row) => [row.id, row.zone]));
	if (had.size === 0) return new Set();
	const fresh = new Set(view.table.rows.filter((row) => row.zone !== 'doubt' && (had.get(row.id) ?? 'doubt') === 'doubt').map((row) => row.id));
	return fresh.size <= MOST_ROWS_TO_FLASH ? fresh : new Set();
}

function show<Ask>(state: State, view: View, work: Work): [State, Effect<Ask>[]] {
	// A refreshed space recomputes the previous answer too. Its comparison is not with the visible table.
	if (state.view.status.partial && view.change) view = { ...view, change: null };
	const shown = { view, rows: mergeRows(state.rows, view.table.rows), fresh: freshIn(view, state.view), beat: state.beat + 1, work };
	return [shown, [{ _tag: 'showed', view, before: state.view }]];
}

function step<Ask>(state: State, event: Event<Ask>): [State, Effect<Ask>[]] {
	return Match.value(event).pipe(
		Match.withReturnType<[State, Effect<Ask>[]]>(),
		Match.tag('asked', (event) => {
			const current = event.replace ? { ...state, view: emptyView, rows: [], fresh: new Set<ItemId>() } : state;
			return [{ ...current, work: { _tag: 'running', progress: null } }, [{ _tag: 'ask', ask: event.ask }]];
		}),
		Match.tag('cleared', () => {
			const [cleared, effects] = show<Ask>(state, emptyView, { _tag: 'idle' });
			return [cleared, state.work._tag === 'running' ? [{ _tag: 'cancel' }, ...effects] : effects];
		}),
		Match.tag('viewed', (event) => {
			if (state.work._tag !== 'running') return [state, []];
			if (event.done) return show(state, event.view, { _tag: 'idle' });
			if (state.view.table.rows.length > 0)
				return event.view.status.phase === 'reading'
					? [{ ...state, work: { _tag: 'running', progress: event.view.status } }, []]
					: [state, []];
			return [{ ...state, view: event.view, work: { _tag: 'running', progress: null } }, []];
		}),
		Match.tag('repaired', (event) => {
			// An answer must still refer to the exact card the person saw. The engine keeps
			// the repaired space for the next command even when we cannot replace this view.
			if (state.work._tag !== 'idle' || state.view.question || !state.view.status.partial || event.view.status.phase === 'error') return [state, []];
			if (event.view.status.partial) {
				const before = state.view.status.gaps;
				const after = event.view.status.gaps ?? [];
				if (!before || event.view.guess !== state.view.guess || event.view.question) return [state, []];
				if (after.length >= before.length || !after.every(kind => before.includes(kind))) return [state, []];
			}
			return show(state, event.view, state.work);
		}),
		Match.tag('failed', (event) => {
			if (state.work._tag !== 'running') return [state, []];
			return [{ ...state, view: { ...state.view, status: { ...state.view.status, phase: 'error', note: event.message }, question: null }, work: { _tag: 'idle' } }, []];
		}),
		Match.tag('froze', (event) => show(state, event.view, { _tag: 'frozen' })),
		Match.tag('swept', () => [state.rows.some((row) => row.leaving) ? { ...state, rows: state.rows.filter((row) => !row.leaving) } : state, []]),
		Match.exhaustive
	);
}

export const showing = <Ask>(): Machine<State, Event<Ask>, Effect<Ask>> => ({
	initial: { view: emptyView, rows: [], fresh: new Set(), beat: 0, work: { _tag: 'idle' } },
	step
});
