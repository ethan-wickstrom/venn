import * as Arr from 'effect/Array';
import * as Function from 'effect/Function';
import * as Predicate from 'effect/Predicate';

/**
 * A state machine as data: its first state and one pure function from a state and an event to the next state and
 * the effects it asks for. A machine performs nothing and knows no other machine. `step` answers every event in
 * every state.
 */
export interface Machine<State, Event, Effect> {
	readonly initial: State;
	readonly step: (state: State, event: Event) => readonly [State, ReadonlyArray<Effect>];
}

export interface Actor<State, Event> {
	readonly state: () => State;
	readonly send: (event: Event) => void;
}

type Perform<Event, Effect> = (effect: Effect, send: (event: Event) => void) => void;

/**
 * Runs a machine. Each event is taken to completion before the next: the state changes, `changed` hears of it, and
 * the step's effects are performed in order. An event sent meanwhile, e.g. by one of those effects, waits its turn.
 */
export const actor: {
	<State, Event, Effect>(perform: Perform<Event, Effect>, changed?: (state: State) => void): (machine: Machine<State, Event, Effect>) => Actor<State, Event>;
	<State, Event, Effect>(machine: Machine<State, Event, Effect>, perform: Perform<Event, Effect>, changed?: (state: State) => void): Actor<State, Event>;
} = Function.dual(
	(args: ArrayLike<unknown>) => !Predicate.isFunction(args[0]),
	<State, Event, Effect>(machine: Machine<State, Event, Effect>, perform: Perform<Event, Effect>, changed: (state: State) => void = () => {}): Actor<State, Event> => {
		let state = machine.initial;
		const mail: Array<Event> = [];
		let busy = false;

		const send = (event: Event): void => {
			mail.push(event);
			if (busy) return;
			busy = true;
			try {
				// The iterator reads the array's length on every step, so events sent meanwhile are taken in turn.
				for (const next of mail) {
					const [after, effects] = machine.step(state, next);
					if (after !== state) {
						state = after;
						changed(state);
					}
					for (const effect of effects) perform(effect, send);
				}
			} finally {
				mail.length = 0;
				busy = false;
			}
		};

		return { state: () => state, send };
	}
);

/** The state a machine reaches from its first state through these events, with no effect performed. */
export const replay: {
	<Event>(events: ReadonlyArray<Event>): <State, Effect>(machine: Machine<State, Event, Effect>) => State;
	<State, Event, Effect>(machine: Machine<State, Event, Effect>, events: ReadonlyArray<Event>): State;
} = Function.dual(2, <State, Event, Effect>(machine: Machine<State, Event, Effect>, events: ReadonlyArray<Event>): State =>
	Arr.reduce(events, machine.initial, (state, event) => machine.step(state, event)[0]));
