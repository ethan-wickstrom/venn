import * as Match from 'effect/Match';
import type { Machine } from '#lib/machine.ts';
import { READ_STAGES, type ReadStage } from '#lib/contract.ts';

export interface Done {
	key: ReadStage;
	text: string;
	ms: number; // after reading began
}

/** `things` counts candidates beyond the examples in this reading. */
export type State =
	| { _tag: 'idle'; things: number }
	| { _tag: 'reading'; things: number; began: number; reached: number; stage: ReadStage; log: Done[] };

/** `stage` is null when the site is not reading. */
export type Event = { _tag: 'status'; stage: ReadStage | null; things: number; now: number; names: string; facts: number };

export type Effect = { _tag: 'summary'; text: string };

function done(stage: ReadStage, names: string, facts: number, things: number): string {
	return Match.value(stage).pipe(
		Match.when('start', () => `Looked for information about ${names}`),
		Match.when('things', () => facts > 0 ? `Found ${facts === 1 ? 'one clue' : `${facts} clues`} to compare` : ''),
		Match.when('loading', () => things > 0 ? `Found ${things.toLocaleString('en')} more ${things === 1 ? 'entry' : 'entries'} to check` : ''),
		Match.whenOr('shared', 'testing', () => ''),
		Match.exhaustive
	);
}

function step(state: State, event: Event): [State, Effect[]] {
	if (event.stage === null) {
		if (state._tag === 'idle') return [state, []];
		const idle: State = { _tag: 'idle', things: 0 };
		if (state.log.length === 0) return [idle, []];
		const seconds = ((event.now - state.began) / 1000).toFixed(1);
		const text = state.things > 0 ? `Considered ${state.things.toLocaleString('en')} possible ${state.things === 1 ? 'match' : 'matches'} in ${seconds} s` : `Read in ${seconds} s`;
		return [idle, [{ _tag: 'summary', text }]];
	}
	const things = event.things > 0 ? event.things : state.things;
	const was = state._tag === 'reading' ? state : { began: event.now, reached: 0, log: [] };
	const index = READ_STAGES.indexOf(event.stage);
	const log = [...was.log];
	for (let at = was.reached; at < index; at++) {
		const text = done(READ_STAGES[at], event.names, event.facts, things);
		if (text) log.push({ key: READ_STAGES[at], text, ms: event.now - was.began });
	}
	const next: State = { _tag: 'reading', things, began: was.began, reached: Math.max(was.reached, index), stage: event.stage, log };
	return [next, state._tag === 'reading' ? [] : [{ _tag: 'summary', text: '' }]];
}

export const work: Machine<State, Event, Effect> = { initial: { _tag: 'idle', things: 0 }, step };
