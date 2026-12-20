import * as Match from 'effect/Match';
import type { Machine } from '../machine.ts';

/** A look at what one of several lists would hold, while a person points at it. `Ask` is whatever finds that out. */
export type State<Key, Id> =
	| { readonly _tag: 'away' }
	| { readonly _tag: 'asking'; readonly list: Key; readonly size: number }
	| { readonly _tag: 'shown'; readonly list: Key; readonly size: number; readonly ids: ReadonlySet<Id> };

export type Event<Key, Id, Ask> =
	| { readonly _tag: 'pointed'; readonly list: Key; readonly size: number; readonly ask: Ask }
	| { readonly _tag: 'previewed'; readonly list: Key; readonly ids: ReadonlySet<Id> }
	| { readonly _tag: 'failed'; readonly list: Key }
	| { readonly _tag: 'left' };

export type Effect<Key, Ask> = { readonly _tag: 'ask'; readonly list: Key; readonly ask: Ask } | { readonly _tag: 'cancel' };

function step<Key, Id, Ask>(state: Readonly<State<Key, Id>>, event: Readonly<Event<Key, Id, Ask>>): [State<Key, Id>, Array<Effect<Key, Ask>>] {
	return Match.value(event).pipe(
		Match.withReturnType<[State<Key, Id>, Array<Effect<Key, Ask>>]>(),
		Match.tag('pointed', (event) => [{ _tag: 'asking', list: event.list, size: event.size }, [{ _tag: 'cancel' }, { _tag: 'ask', list: event.list, ask: event.ask }]]),
		Match.tag('previewed', (event) => [state._tag === 'asking' && state.list === event.list ? { ...state, _tag: 'shown', ids: event.ids } : state, []]),
		Match.tag('failed', (event) => [state._tag === 'asking' && state.list === event.list ? { _tag: 'away' } : state, []]),
		Match.tag('left', () => state._tag === 'away' ? [state, []] : [{ _tag: 'away' }, [{ _tag: 'cancel' }]]),
		Match.exhaustive
	);
}

export const peek = <Key, Id, Ask>(): Machine<State<Key, Id>, Event<Key, Id, Ask>, Effect<Key, Ask>> => ({ initial: { _tag: 'away' }, step });
