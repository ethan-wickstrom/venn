import type { Machine } from '#lib/machine.ts';
import { READ_STAGES, type ReadStage } from '#lib/contract.ts';

export interface Done {
	key: ReadStage;
	text: string;
	ms: number; // after reading began
}

/** `things` is the last count the engine reported; it carries over to the next reading. */
export type State =
	| { t: 'idle'; things: number }
	| { t: 'reading'; things: number; began: number; reached: number; stage: ReadStage; log: Done[] };

/** `stage` is null when the site is not reading. */
export type Event = { t: 'status'; stage: ReadStage | null; things: number; now: number; names: string; facts: number };

export type Effect = { t: 'summary'; text: string };

function done(stage: ReadStage, names: string, facts: number, things: number): string {
	switch (stage) {
		case 'start':
			return `Read Wikidata’s entries for ${names}`;
		case 'things':
			return facts > 0 ? `Found ${facts === 1 ? 'one fact' : `${facts} facts`} they share` : '';
		case 'loading':
			return things > 0 ? `Gathered ${things.toLocaleString('en')} things on the likeliest lists` : '';
		case 'shared':
		case 'counted':
		case 'testing':
			return '';
	}
}

function step(state: State, event: Event): [State, Effect[]] {
	if (event.stage === null) {
		if (state.t === 'idle') return [state, []];
		const idle: State = { t: 'idle', things: state.things };
		if (state.log.length === 0) return [idle, []];
		const seconds = ((event.now - state.began) / 1000).toFixed(1);
		const text = state.things > 0 ? `Checked ${state.things.toLocaleString('en')} things in ${seconds} s` : `Read in ${seconds} s`;
		return [idle, [{ t: 'summary', text }]];
	}
	const things = event.things > 0 ? event.things : state.things;
	const was = state.t === 'reading' ? state : { began: event.now, reached: 0, log: [] };
	const index = READ_STAGES.indexOf(event.stage);
	const log = [...was.log];
	for (let at = was.reached; at < index; at++) {
		const text = done(READ_STAGES[at], event.names, event.facts, things);
		if (text) log.push({ key: READ_STAGES[at], text, ms: event.now - was.began });
	}
	const next: State = { t: 'reading', things, began: was.began, reached: Math.max(was.reached, index), stage: event.stage, log };
	return [next, state.t === 'reading' ? [] : [{ t: 'summary', text: '' }]];
}

export const work: Machine<State, Event, Effect> = { initial: { t: 'idle', things: 0 }, step };
