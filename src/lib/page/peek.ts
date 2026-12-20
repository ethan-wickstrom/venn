import * as Match from 'effect/Match';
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

function step<Key, Id, Ask>(state: Readonly<State<Key, Id>>, event: Readonly<Event<Key, Id, Ask>>): [State<Key, Id>, Array<Effect<Key, Ask>>] {
	return Match.value(event).pipe(
		Match.withReturnType<[State<Key, Id>, Array<Effect<Key, Ask>>]>(),
		Match.tag('pointed', (event) => [{ _tag: 'asking', list: event.list, size: event.size }, [{ _tag: 'cancel' }, { _tag: 'ask', list: event.list, ask: event.ask }]]),
		Match.tag('previewed', (event) => [state._tag === 'asking' && state.list === event.list ? { ...state, _tag: 'shown', ids: event.ids } : state, []]),
		Match.tag('left', () => state._tag === 'away' ? [state, []] : [{ _tag: 'away' }, [{ _tag: 'cancel' }]]),
		Match.exhaustive
	);
}

export const peek = <Key, Id, Ask>(): Machine<State<Key, Id>, Event<Key, Id, Ask>, Effect<Key, Ask>> => ({ initial: { _tag: 'away' }, step });
