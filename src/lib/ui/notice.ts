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
	| { t: 'told'; message: string }
	| { t: 'copying'; text: string; done: string }
	| { t: 'refused' }
	| { t: 'stayed'; turn: number };

export type Effect =
	| { t: 'say'; message: string }
	| { t: 'copy'; text: string; done: string }
	| { t: 'stay'; ms: number; turn: number };

function step(state: State, event: Event): [State, Effect[]] {
	switch (event.t) {
		case 'told': {
			const turn = state.turn + 1;
			return [{ text: event.message, turn }, [{ t: 'say', message: event.message }, { t: 'stay', ms: NOTICE.stay, turn }]];
		}
		case 'copying':
			return [state, [{ t: 'copy', text: event.text, done: event.done }]];
		case 'refused':
			return step(state, { t: 'told', message: REFUSED });
		case 'stayed':
			return [event.turn === state.turn ? { ...state, text: '' } : state, []];
	}
}

export const notice: Machine<State, Event, Effect> = { initial: { text: '', turn: 0 }, step };
