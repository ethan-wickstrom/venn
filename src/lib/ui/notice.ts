import type { Machine } from '#lib/machine.ts';

/* The message beside the control that copied or saved something */
const NOTICE = {
	stay: 2400 // ms it stays
};

const REFUSED = 'I couldn’t copy here. Select the text and copy it by hand.';

export interface State {
	text: string;
	/** Counts the messages, so a message leaves only when its own time is up. */
	turn: number;
}

export type Event =
	| { _tag: 'told'; message: string }
	| { _tag: 'copying'; text: string; done: string }
	| { _tag: 'refused' }
	| { _tag: 'stayed'; turn: number };

export type Effect =
	| { _tag: 'say'; message: string }
	| { _tag: 'copy'; text: string; done: string }
	| { _tag: 'stay'; ms: number; turn: number };

function step(state: State, event: Event): [State, Effect[]] {
	switch (event._tag) {
		case 'told': {
			const turn = state.turn + 1;
			return [{ text: event.message, turn }, [{ _tag: 'say', message: event.message }, { _tag: 'stay', ms: NOTICE.stay, turn }]];
		}
		case 'copying':
			return [state, [{ _tag: 'copy', text: event.text, done: event.done }]];
		case 'refused':
			return step(state, { _tag: 'told', message: REFUSED });
		case 'stayed':
			return [event.turn === state.turn ? { ...state, text: '' } : state, []];
	}
}

export const notice: Machine<State, Event, Effect> = { initial: { text: '', turn: 0 }, step };
