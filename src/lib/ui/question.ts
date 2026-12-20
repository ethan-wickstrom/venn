import * as Match from 'effect/Match';
import type { Machine } from '#lib/machine.ts';
import type { Answer, Question } from '#lib/contract.ts';

export interface Timing {
	/** ms after an answer before the next question may arrive */
	readonly questionIn: number;
	/** ms after an answer before a line says what the engine is doing */
	readonly working: number;
}

/** `pressed` dims the pressed button until the next question arrives. */
export type Card =
	| { readonly _tag: 'empty' }
	| { readonly _tag: 'open'; readonly question: Question; readonly pressed: number | null }
	| { readonly _tag: 'answered'; readonly question: Question; readonly pressed: number | null; readonly working: boolean; readonly late: number };

export interface State {
	readonly card: Card;
	readonly answeredAt: number;
	/** arrives when its swap timer is due */
	readonly next: { readonly question: Question | null; readonly ticket: number } | null;
	readonly tickets: number;
}

type Timer = 'swap' | 'late';

export type Event =
	| { readonly _tag: 'changed'; readonly question: Question | null; readonly now: number; readonly smooth: boolean }
	| { readonly _tag: 'pressed'; readonly index: number; readonly current: Question | null; readonly pending: boolean }
	| { readonly _tag: 'answered'; readonly value: Answer; readonly now: number }
	| { readonly _tag: 'due'; readonly timer: Timer; readonly ticket: number; readonly pending: boolean };

export type Effect =
	| { readonly _tag: 'wait'; readonly timer: Timer; readonly ms: number; readonly ticket: number }
	| { readonly _tag: 'revealed'; readonly question: Question | null }
	| { readonly _tag: 'choose'; readonly index: number }
	| { readonly _tag: 'answer'; readonly question: Question; readonly value: Answer };

type Step = [State, Array<Effect>];

const shownOf = (card: Card): Question | null => (card._tag === 'empty' ? null : card.question);

const reveal = (state: State, question: Question | null): Step => [
	{ ...state, card: question === null ? { _tag: 'empty' } : { _tag: 'open', question, pressed: null }, next: null },
	[{ _tag: 'revealed', question }]
];

export const questionCard = (timing: Timing): Machine<State, Event, Effect> => ({
	initial: { card: { _tag: 'empty' }, answeredAt: -Infinity, next: null, tickets: 0 },
	step(state, event): Step {
		const { card } = state;
		return Match.value(event).pipe(
			Match.withReturnType<Step>(),
			Match.tag('changed', (event) => {
				const wait = event.smooth ? Math.max(0, timing.questionIn - (event.now - state.answeredAt)) : 0;
				if (wait === 0 || card._tag === 'empty') return reveal(state, event.question);
				const ticket = state.tickets + 1;
				return [
					{ ...state, next: { question: event.question, ticket }, tickets: ticket },
					[{ _tag: 'wait', timer: 'swap', ms: wait, ticket }]
				];
			}),
			Match.tag('pressed', (event) => {
				if (event.pending) return [state, []];
				if (shownOf(card) !== event.current) return reveal(state, event.current);
				if (card._tag !== 'open') return [state, []];
				const pressed = card.question._tag === 'closing' && event.index !== 0 ? null : event.index;
				return [
					card.pressed === pressed ? state : { ...state, card: { ...card, pressed } },
					[{ _tag: 'choose', index: event.index }]
				];
			}),
			Match.tag('answered', (event) => {
				if (card._tag === 'empty') return [state, []];
				const ticket = state.tickets + 1;
				const working = card._tag === 'answered' && card.working;
				return [
					{
						...state,
						card: { _tag: 'answered', question: card.question, pressed: card.pressed, working, late: ticket },
						answeredAt: event.now,
						tickets: ticket
					},
					[
						{ _tag: 'wait', timer: 'late', ms: timing.working, ticket },
						{ _tag: 'answer', question: card.question, value: event.value }
					]
				];
			}),
			Match.tag('due', (event) => {
				if (event.timer === 'swap')
					return state.next?.ticket === event.ticket ? reveal(state, state.next.question) : [state, []];
				if (card._tag !== 'answered' || card.late !== event.ticket) return [state, []];
				return [{ ...state, card: { ...card, working: event.pending } }, []];
			}),
			Match.exhaustive
		);
	}
});
