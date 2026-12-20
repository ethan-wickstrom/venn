import * as Match from 'effect/Match';
import type { Machine } from '#lib/machine.ts';

/* The message beside the control that copied or saved something */
const NOTICE = {
	/** ms it stays */
	stay: 2400
};

const REFUSED = 'I couldn’t copy here. Select the text and copy it by hand.';

export interface State {
	readonly text: string;
	/** Counts the messages, so a message leaves only when its own time is up. */
	readonly turn: number;
}

export type Event =
	| { readonly _tag: 'told'; readonly message: string }
	| { readonly _tag: 'copying'; readonly text: string; readonly done: string }
	| { readonly _tag: 'refused' }
	| { readonly _tag: 'stayed'; readonly turn: number };

export type Effect =
	| { readonly _tag: 'say'; readonly message: string }
	| { readonly _tag: 'copy'; readonly text: string; readonly done: string }
	| { readonly _tag: 'stay'; readonly ms: number; readonly turn: number };

function step(state: State, event: Event): [State, Array<Effect>] {
	return Match.value(event).pipe(
		Match.withReturnType<[State, Array<Effect>]>(),
		Match.tag('told', ({ message }) => {
			const turn = state.turn + 1;
			return [{ text: message, turn }, [{ _tag: 'say', message }, { _tag: 'stay', ms: NOTICE.stay, turn }]];
		}),
		Match.tag('copying', ({ text, done }) => [state, [{ _tag: 'copy', text, done }]]),
		Match.tag('refused', () => step(state, { _tag: 'told', message: REFUSED })),
		Match.tag('stayed', ({ turn }) => [turn === state.turn ? { ...state, text: '' } : state, []]),
		Match.exhaustive
	);
}

export const notice: Machine<State, Event, Effect> = { initial: { text: '', turn: 0 }, step };
