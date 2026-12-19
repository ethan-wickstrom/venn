import type { Machine } from '../machine.ts';

/** A look at what one of several lists would hold, while a person points at it. `Ask` is whatever finds that out. */
export type State<Key, Id> =
	| { _tag: 'away' }
	| { _tag: 'asking'; list: Key; size: number }
	| { _tag: 'shown'; list: Key; size: number; ids: ReadonlySet<Id> };

export type Event<Key, Id, Ask> =
	| { _tag: 'pointed'; list: Key; size: number; ask: Ask }
	| { _tag: 'previewed'; list: Key; ids: ReadonlySet<Id> }
	| { _tag: 'left' };

export type Effect<Key, Ask> = { _tag: 'ask'; list: Key; ask: Ask } | { _tag: 'cancel' };

function step<Key, Id, Ask>(state: State<Key, Id>, event: Event<Key, Id, Ask>): [State<Key, Id>, Effect<Key, Ask>[]] {
	switch (event._tag) {
		case 'pointed':
			return [{ _tag: 'asking', list: event.list, size: event.size }, [{ _tag: 'cancel' }, { _tag: 'ask', list: event.list, ask: event.ask }]];
		case 'previewed':
			return [state._tag === 'asking' && state.list === event.list ? { ...state, _tag: 'shown', ids: event.ids } : state, []];
		case 'left':
			return state._tag === 'away' ? [state, []] : [{ _tag: 'away' }, [{ _tag: 'cancel' }]];
	}
}

export const peek = <Key, Id, Ask>(): Machine<State<Key, Id>, Event<Key, Id, Ask>, Effect<Key, Ask>> => ({ initial: { _tag: 'away' }, step });
