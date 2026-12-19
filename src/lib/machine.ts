/**
 * A state machine as data: its first state and one pure function from a state and an event to the next state and
 * the effects it asks for. A machine performs nothing and knows no other machine. `step` answers every event in
 * every state.
 */
export interface Machine<State, Event, Effect> {
	readonly initial: State;
	step(state: State, event: Event): readonly [State, readonly Effect[]];
}

export interface Actor<State, Event> {
	state(): State;
	send(event: Event): void;
}

/**
 * Runs a machine. Each event is taken to completion before the next: the state changes, `changed` hears of it, and
 * the step's effects are performed in order. An event sent meanwhile, e.g. by one of those effects, waits its turn.
 */
export function actor<State, Event, Effect>(
	machine: Machine<State, Event, Effect>,
	perform: (effect: Effect, send: (event: Event) => void) => void,
	changed: (state: State) => void = () => {}
): Actor<State, Event> {
	let state = machine.initial;
	const mail: Event[] = [];
	let busy = false;

	const send = (event: Event): void => {
		mail.push(event);
		if (busy) return;
		busy = true;
		try {
			for (let at = 0; at < mail.length; at++) {
				const [next, effects] = machine.step(state, mail[at]);
				if (next !== state) {
					state = next;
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

/** The state a machine reaches from its first state through these events, with no effect performed. */
export const replay = <State, Event, Effect>(machine: Machine<State, Event, Effect>, events: readonly Event[]): State =>
	events.reduce((state, event) => machine.step(state, event)[0], machine.initial);
