import * as Arr from 'effect/Array';
import * as Fn from 'effect/Function';
import * as Match from 'effect/Match';
import * as Num from 'effect/Number';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import type { ItemId, Row, Status, View } from '../contract.ts';
import type { Machine } from '../machine.ts';
import { emptyView } from '../view.ts';

const MOST_ROWS_TO_FLASH = 6;

export interface ShownRow extends Row {
	readonly leaving: boolean;
}

export type Work =
	| { readonly _tag: 'idle' }
	| { readonly _tag: 'frozen' }
	| { readonly _tag: 'running'; readonly progress: Status | null };

export interface State {
	readonly view: View;
	/** The table's rows, with the rows the last View ruled out kept for one fold. */
	readonly rows: ReadonlyArray<ShownRow>;
	/** Rows the last View made sure or brought in. */
	readonly fresh: ReadonlySet<ItemId>;
	/** Counts the Views shown whole. */
	readonly beat: number;
	readonly work: Work;
}

/** `Ask` is whatever the engine is to be asked. This machine only hands it on. */
export type Event<Ask> =
	| { readonly _tag: 'asked'; readonly ask: Ask; readonly replace?: boolean }
	| { readonly _tag: 'cleared' }
	| { readonly _tag: 'viewed'; readonly view: View; readonly done: boolean }
	| { readonly _tag: 'repaired'; readonly view: View }
	| { readonly _tag: 'failed'; readonly message: string }
	| { readonly _tag: 'froze'; readonly view: View }
	| { readonly _tag: 'swept' };

/** `ask` replaces whatever was asked before. `cancel` says the last thing asked is no longer wanted. */
export type Effect<Ask> =
	| { readonly _tag: 'ask'; readonly ask: Ask }
	| { readonly _tag: 'cancel' }
	| { readonly _tag: 'showed'; readonly view: View; readonly before: View };

function mergeRowsImpl(shown: ReadonlyArray<ShownRow>, next: ReadonlyArray<Row>): Array<ShownRow> {
	const kept = new Set(Arr.map(next, (row) => row.id));
	const before = new Map(
		Arr.map(
			Arr.filter(shown, (row) => !row.leaving && row.zone === 'doubt'),
			(row, index) => [row.id, index] as const
		)
	);
	const steady = Arr.filter(next, (row) => row.zone === 'doubt' && before.has(row.id));
	const oldOrder: Order.Order<Row> = Order.mapInput(Num.Order, (row: Row) => before.get(row.id) ?? 0);
	const inOldOrder = Arr.sort(steady, oldOrder);
	let turn = 0;
	const ordered = Arr.map(next, (row) => {
		if (row.zone !== 'doubt' || !before.has(row.id)) return row;
		const prior = inOldOrder[turn];
		turn += 1;
		return prior ?? row;
	});
	const merged: Array<ShownRow> = Arr.map(ordered, (row) => ({ ...row, leaving: false }));
	let anchor = -1;
	for (const row of shown) {
		if (row.leaving) continue;
		if (kept.has(row.id)) {
			const fallbackAnchor = anchor;
			anchor = Option.getOrElse(Arr.findFirstIndex(merged, (entry) => entry.id === row.id), () => fallbackAnchor);
			continue;
		}
		merged.splice(anchor + 1, 0, { ...row, leaving: true });
		anchor += 1;
	}
	return merged;
}

export const mergeRows: {
	(next: ReadonlyArray<Row>): (shown: ReadonlyArray<ShownRow>) => Array<ShownRow>;
	(shown: ReadonlyArray<ShownRow>, next: ReadonlyArray<Row>): Array<ShownRow>;
} = Fn.dual(2, mergeRowsImpl);

function freshIn(view: View, before: View): ReadonlySet<ItemId> {
	const had = new Map(Arr.map(before.table.rows, (row) => [row.id, row.zone] as const));
	if (had.size === 0) return new Set();
	const fresh = new Set(
		Arr.map(
			Arr.filter(view.table.rows, (row) => row.zone !== 'doubt' && (had.get(row.id) ?? 'doubt') === 'doubt'),
			(row) => row.id
		)
	);
	return fresh.size <= MOST_ROWS_TO_FLASH ? fresh : new Set();
}

function show<Ask>(state: State, view: View, work: Work): [State, Array<Effect<Ask>>] {
	// A refreshed space recomputes the previous answer too. Its comparison is not with the visible table.
	const shownView = state.view.status.partial !== undefined && view.change !== null ? { ...view, change: null } : view;
	const shown: State = {
		view: shownView,
		rows: mergeRows(state.rows, shownView.table.rows),
		fresh: freshIn(shownView, state.view),
		beat: state.beat + 1,
		work
	};
	return [shown, [{ _tag: 'showed', view: shownView, before: state.view }]];
}

function step<Ask>(state: State, event: Event<Ask>): [State, Array<Effect<Ask>>] {
	return Match.value(event).pipe(
		Match.withReturnType<[State, Array<Effect<Ask>>]>(),
		Match.tag('asked', (event) => {
			const current = event.replace === true ? { ...state, view: emptyView, rows: [], fresh: new Set<ItemId>() } : state;
			return [{ ...current, work: { _tag: 'running', progress: null } }, [{ _tag: 'ask', ask: event.ask }]];
		}),
		Match.tag('cleared', () => {
			const [cleared, effects] = show<Ask>(state, emptyView, { _tag: 'idle' });
			return [cleared, state.work._tag === 'running' ? [{ _tag: 'cancel' }, ...effects] : effects];
		}),
		Match.tag('viewed', (event) => {
			if (state.work._tag !== 'running') return [state, []];
			if (event.done) return show(state, event.view, { _tag: 'idle' });
			if (event.view.status.phase !== 'reading') return [state, []];
			if (state.view.table.rows.length > 0) {
				return [{ ...state, work: { _tag: 'running', progress: event.view.status } }, []];
			}
			return [{ ...state, view: event.view, work: { _tag: 'running', progress: null } }, []];
		}),
		Match.tag('repaired', (event) => {
			// An answer must still refer to the exact card the person saw. The engine keeps
			// the repaired space for the next command even when we cannot replace this view.
			if (
				state.work._tag !== 'idle' ||
				state.view.question !== null ||
				state.view.status.partial === undefined ||
				event.view.status.phase === 'error'
			) {
				return [state, []];
			}
			if (event.view.status.partial !== undefined) {
				const before = state.view.status.gaps;
				const after = event.view.status.gaps ?? [];
				if (before === undefined || event.view.guess !== state.view.guess || event.view.question !== null) return [state, []];
				if (after.length >= before.length || !Arr.every(after, (kind) => Arr.contains(before, kind))) return [state, []];
			}
			return show(state, event.view, state.work);
		}),
		Match.tag('failed', (event) => {
			if (state.work._tag !== 'running') return [state, []];
			return [{ ...state, view: { ...state.view, status: { ...state.view.status, phase: 'error', note: event.message }, question: null }, work: { _tag: 'idle' } }, []];
		}),
		Match.tag('froze', (event) => show(state, event.view, { _tag: 'frozen' })),
		Match.tag('swept', () => [Arr.some(state.rows, (row) => row.leaving) ? { ...state, rows: Arr.filter(state.rows, (row) => !row.leaving) } : state, []]),
		Match.exhaustive
	);
}

export const showing = <Ask>(): Machine<State, Event<Ask>, Effect<Ask>> => ({
	initial: { view: emptyView, rows: [], fresh: new Set(), beat: 0, work: { _tag: 'idle' } },
	step
});
