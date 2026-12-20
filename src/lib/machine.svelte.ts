import { actor, type Machine } from './machine.ts';

/** A running machine whose state the page can read reactively. */
export class Live<State, Event, Effect> {
	state: State;
	readonly send: (event: Event) => void;

	constructor(machine: Machine<State, Event, Effect>, perform: (effect: Effect, send: (event: Event) => void) => void) {
		this.state = $state.raw(machine.initial);
		this.send = actor(machine, perform, (state) => { this.state = state; }).send;
	}
}
