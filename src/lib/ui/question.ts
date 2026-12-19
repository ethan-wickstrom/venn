import * as Match from 'effect/Match';
import type { Machine } from '#lib/machine.ts';
import type { Answer, Question } from '#lib/contract.ts';

export interface Timing {
	questionIn: number; // ms after an answer before the next question may arrive
	working: number; // ms after an answer before a line says what the engine is doing
}

/** `pressed` dims the pressed button until the next question arrives. */
export type Card =
	| { _tag: 'empty' }
	| { _tag: 'open'; question: Question; pressed: number | null }
	| { _tag: 'answered'; question: Question; pressed: number | null; working: boolean; late: number };

export interface State {
	card: Card;
	answeredAt: number;
	next: { question: Question | null; ticket: number } | null; // arrives when its swap timer is due
	tickets: number;
}

type Timer = 'swap' | 'late';

export type Event =
	| { _tag: 'changed'; question: Question | null; now: number; smooth: boolean }
	| { _tag: 'pressed'; index: number; current: Question | null; pending: boolean }
	| { _tag: 'answered'; value: Answer; now: number }
	| { _tag: 'due'; timer: Timer; ticket: number; pending: boolean };

export type Effect =
	| { _tag: 'wait'; timer: Timer; ms: number; ticket: number }
	| { _tag: 'revealed'; question: Question | null }
	| { _tag: 'choose'; index: number }
	| { _tag: 'answer'; question: Question; value: Answer };

type Step = [State, Effect[]];

const shownOf = (card: Card): Question | null => (card._tag === 'empty' ? null : card.question);

const reveal = (state: State, question: Question | null): Step => [
	{ ...state, card: question ? { _tag: 'open', question, pressed: null } : { _tag: 'empty' }, next: null },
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
				return [{ ...state, card: { ...card, pressed: event.index } }, [{ _tag: 'choose', index: event.index }]];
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
