import * as Arr from 'effect/Array';
import * as Function from 'effect/Function';
import * as Match from 'effect/Match';
import * as Str from 'effect/String';
import type { Machine } from '#lib/machine.ts';

export interface Answer<Item> {
	readonly query: string;
	readonly items: ReadonlyArray<Item>;
}

type Result<Item> = ({ readonly _tag: 'found' } & Answer<Item>) | { readonly _tag: 'failed'; readonly query: string };

export interface State<Item> {
	readonly text: string;
	readonly closed: boolean;
	readonly answer: Result<Item> | null;
	readonly markedAt: number;
}

export type Event<Item> =
	| { readonly _tag: 'typed'; readonly text: string }
	| Result<Item>
	| { readonly _tag: 'retry' }
	| { readonly _tag: 'focused' }
	| { readonly _tag: 'blurred' }
	| { readonly _tag: 'stepped'; readonly by: 1 | -1 }
	| { readonly _tag: 'pointed'; readonly at: number }
	| { readonly _tag: 'picked'; readonly item: Item }
	| { readonly _tag: 'dismissed' };

export type Effect<Item> =
	| { readonly _tag: 'search'; readonly query: string }
	| { readonly _tag: 'unsearch' }
	| { readonly _tag: 'reveal'; readonly at: number }
	| { readonly _tag: 'pick'; readonly item: Item; readonly cells: Array<string> };

/** The name typed before the first comma, the part that is searched. */
export const queryOf = (text: string): string => Str.trim(Arr.headNonEmpty(Str.split(text, ',')));

/** The details typed after the name, one per comma, without empty ones. */
export const cellsOf = (text: string): Array<string> =>
	Function.pipe(
		Str.split(text, ','),
		Arr.drop(1),
		Arr.map((part) => Str.trim(part)),
		Arr.filter((part) => part !== '')
	);

export function shown<Item>(box: State<Item>): Answer<Item> | null {
	if (box.closed || box.answer === null) return null;
	return Match.value(box.answer).pipe(
		Match.tag('found', ({ query, items }) => ({ query, items })),
		Match.tag('failed', () => null),
		Match.exhaustive
	);
}

/** How far an arrow key moves the mark, and whether the key's own action is cancelled; null for any other key. */
export const arrowStep: {
	(open: boolean): (key: Pick<KeyboardEvent, 'key' | 'isComposing'>) => { by: 1 | -1; cancel: boolean } | null;
	(key: Pick<KeyboardEvent, 'key' | 'isComposing'>, open: boolean): { by: 1 | -1; cancel: boolean } | null;
} = Function.dual(2, ({ key, isComposing }: Pick<KeyboardEvent, 'key' | 'isComposing'>, open: boolean): { by: 1 | -1; cancel: boolean } | null => {
	if (isComposing) return null;
	if (key === 'ArrowDown') return { by: 1, cancel: open };
	if (key === 'ArrowUp') return { by: -1, cancel: open };
	return null;
});

type Step<Item> = [State<Item>, Array<Effect<Item>>];

function step<Item>(box: State<Item>, event: Event<Item>): Step<Item> {
	return Match.value(event).pipe(
		Match.withReturnType<Step<Item>>(),
		Match.tag('typed', ({ text }) => {
			const next = { ...box, text, closed: false };
			const query = queryOf(text);
			if (query === queryOf(box.text)) return [next, []];
			if (query === '') return [{ ...next, answer: null }, [{ _tag: 'unsearch' }]];
			return [{ ...next, answer: null }, [{ _tag: 'unsearch' }, { _tag: 'search', query }]];
		}),
		Match.tag('failed', (failed) => {
			if (failed.query !== queryOf(box.text)) return [box, []];
			return [{ ...box, answer: failed }, []];
		}),
		Match.tag('retry', () => {
			if (box.answer?._tag !== 'failed') return [box, []];
			return [{ ...box, answer: null, closed: false }, [{ _tag: 'search', query: box.answer.query }]];
		}),
		Match.tag('found', (found) => {
			if (found.query !== queryOf(box.text)) return [box, []];
			return [{ ...box, answer: found, markedAt: 0 }, []];
		}),
		Match.tag('focused', () => [{ ...box, closed: false }, []]),
		Match.tag('blurred', () => [{ ...box, closed: true }, []]),
		Match.tag('stepped', ({ by }) => {
			const list = shown(box);
			if (list === null) return [by === 1 && box.answer !== null ? { ...box, closed: false } : box, []];
			const count = Math.max(1, list.items.length);
			const markedAt = (box.markedAt + by + count) % count;
			return [{ ...box, markedAt }, [{ _tag: 'reveal', at: markedAt }]];
		}),
		Match.tag('pointed', ({ at }) => [{ ...box, markedAt: at }, []]),
		Match.tag('picked', ({ item }) => {
			const list = shown(box);
			if (list === null || !list.items.includes(item)) return [box, []];
			return [{ ...box, text: '', answer: null }, [{ _tag: 'unsearch' }, { _tag: 'pick', item, cells: cellsOf(box.text) }]];
		}),
		Match.tag('dismissed', () => (shown(box) === null ? step(box, { _tag: 'typed', text: '' }) : [{ ...box, closed: true }, []])),
		Match.exhaustive
	);
}

export const combobox = <Item>(): Machine<State<Item>, Event<Item>, Effect<Item>> => ({
	initial: { text: '', closed: false, answer: null, markedAt: 0 },
	step
});
