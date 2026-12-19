import type { Machine } from '../machine.ts';

/** A look at what one of several lists would hold, while a person points at it. `Ask` is whatever finds that out. */
export type State<Key, Id> =
	| { t: 'away' }
	| { t: 'asking'; list: Key; size: number }
	| { t: 'shown'; list: Key; size: number; ids: ReadonlySet<Id> };

export type Event<Key, Id, Ask> =
	| { t: 'pointed'; list: Key; size: number; ask: Ask }
	| { t: 'previewed'; list: Key; ids: ReadonlySet<Id> }
	| { t: 'left' };

export type Effect<Key, Ask> = { t: 'ask'; list: Key; ask: Ask } | { t: 'cancel' };

function step<Key, Id, Ask>(state: State<Key, Id>, event: Event<Key, Id, Ask>): [State<Key, Id>, Effect<Key, Ask>[]] {
	switch (event.t) {
		case 'pointed':
			return [{ t: 'asking', list: event.list, size: event.size }, [{ t: 'cancel' }, { t: 'ask', list: event.list, ask: event.ask }]];
		case 'previewed':
			return [state.t === 'asking' && state.list === event.list ? { ...state, t: 'shown', ids: event.ids } : state, []];
		case 'left':
			return state.t === 'away' ? [state, []] : [{ t: 'away' }, [{ t: 'cancel' }]];
	}
}

export const peek = <Key, Id, Ask>(): Machine<State<Key, Id>, Event<Key, Id, Ask>, Effect<Key, Ask>> => ({ initial: { t: 'away' }, step });
