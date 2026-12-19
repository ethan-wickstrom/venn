import * as Match from 'effect/Match';
import type { Machine } from '#lib/machine.ts';

export interface Answer<Item> {
	query: string;
	items: Item[];
}

export interface State<Item> {
	text: string;
	closed: boolean;
	answer: Answer<Item> | { query: string; failed: true } | null;
	markedAt: number;
}

export type Event<Item> =
	| { _tag: 'typed'; text: string }
	| { _tag: 'found'; query: string; items: Item[] }
	| { _tag: 'failed'; query: string }
	| { _tag: 'retry' }
	| { _tag: 'focused' }
	| { _tag: 'blurred' }
	| { _tag: 'stepped'; by: 1 | -1 }
	| { _tag: 'pointed'; at: number }
	| { _tag: 'picked'; item: Item }
	| { _tag: 'dismissed' };

export type Effect<Item> =
	| { _tag: 'search'; query: string }
	| { _tag: 'unsearch' }
	| { _tag: 'reveal'; at: number }
	| { _tag: 'pick'; item: Item; cells: string[] };

export const queryOf = (text: string): string => text.split(',')[0]?.trim() ?? '';

export const cellsOf = (text: string): string[] =>
	text
		.split(',')
		.slice(1)
		.map((part) => part.trim())
		.filter((part) => part !== '');

export const shown = <Item>(box: State<Item>): Answer<Item> | null =>
	box.closed || !box.answer || 'failed' in box.answer ? null : box.answer;

export function arrowStep({ key, isComposing }: Pick<KeyboardEvent, 'key' | 'isComposing'>, open: boolean) {
	if (isComposing) return null;
	if (key === 'ArrowDown') return { by: 1, cancel: open } as const;
	if (key === 'ArrowUp') return { by: -1, cancel: open } as const;
	return null;
}

function step<Item>(box: State<Item>, event: Event<Item>): [State<Item>, Effect<Item>[]] {
	return Match.value(event).pipe(
		Match.withReturnType<[State<Item>, Effect<Item>[]]>(),
		Match.tag('typed', (event) => {
			const next = { ...box, text: event.text, closed: false };
			const query = queryOf(event.text);
			if (query === queryOf(box.text)) return [next, []];
			if (query === '') return [{ ...next, answer: null }, [{ _tag: 'unsearch' }]];
			return [{ ...next, answer: null }, [{ _tag: 'unsearch' }, { _tag: 'search', query }]];
		}),
		Match.tag('failed', (event) => {
			if (event.query !== queryOf(box.text)) return [box, []];
			return [{ ...box, answer: { query: event.query, failed: true } }, []];
		}),
		Match.tag('retry', () => {
			if (!box.answer || !('failed' in box.answer)) return [box, []];
			return [{ ...box, answer: null, closed: false }, [{ _tag: 'search', query: box.answer.query }]];
		}),
		Match.tag('found', (event) => {
			if (event.query !== queryOf(box.text)) return [box, []];
			return [{ ...box, answer: { query: event.query, items: event.items }, markedAt: 0 }, []];
		}),
		Match.tag('focused', () => [{ ...box, closed: false }, []]),
		Match.tag('blurred', () => [{ ...box, closed: true }, []]),
		Match.tag('stepped', (event) => {
			const list = shown(box);
			if (!list) return [event.by === 1 && box.answer ? { ...box, closed: false } : box, []];
			const count = Math.max(1, list.items.length);
			const markedAt = (box.markedAt + event.by + count) % count;
			return [{ ...box, markedAt }, [{ _tag: 'reveal', at: markedAt }]];
		}),
		Match.tag('pointed', (event) => [{ ...box, markedAt: event.at }, []]),
		Match.tag('picked', (event) => {
			if (!shown(box)?.items.includes(event.item)) return [box, []];
			return [{ ...box, text: '', answer: null }, [{ _tag: 'unsearch' }, { _tag: 'pick', item: event.item, cells: cellsOf(box.text) }]];
		}),
		Match.tag('dismissed', () => shown(box) ? [{ ...box, closed: true }, []] : step(box, { _tag: 'typed', text: '' })),
		Match.exhaustive
	);
}

export const combobox = <Item>(): Machine<State<Item>, Event<Item>, Effect<Item>> => ({
	initial: { text: '', closed: false, answer: null, markedAt: 0 },
	step
});
