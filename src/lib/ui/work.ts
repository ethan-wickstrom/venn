import * as Arr from 'effect/Array';
import * as Function from 'effect/Function';
import * as Match from 'effect/Match';
import type { Machine } from '#lib/machine.ts';
import { READ_STAGES, type ReadStage } from '#lib/contract.ts';

export interface Done {
	readonly key: ReadStage;
	readonly text: string;
	/** ms after reading began */
	readonly ms: number;
}

/** `things` counts candidates beyond the examples in this reading. */
export type State =
	| { readonly _tag: 'idle'; readonly things: number }
	| { readonly _tag: 'reading'; readonly things: number; readonly began: number; readonly reached: number; readonly stage: ReadStage; readonly log: ReadonlyArray<Done> };

/** `stage` is null when the site is not reading. */
export interface Event {
	readonly _tag: 'status';
	readonly stage: ReadStage | null;
	readonly things: number;
	readonly now: number;
	readonly names: string;
	readonly facts: number;
}

export interface Effect {
	readonly _tag: 'summary';
	readonly text: string;
}

function done(stage: ReadStage, names: string, facts: number, things: number): string {
	return Match.value(stage).pipe(
		Match.when('start', () => `Looked for information about ${names}`),
		Match.when('things', () => facts > 0 ? `Found ${facts === 1 ? 'one clue' : `${facts} clues`} to compare` : ''),
		Match.when('loading', () => things > 0 ? `Found ${things.toLocaleString('en')} more ${things === 1 ? 'entry' : 'entries'} to check` : ''),
		Match.whenOr('shared', 'testing', () => ''),
		Match.exhaustive
	);
}

function step(state: State, event: Event): [State, Array<Effect>] {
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
	const log = [
		...was.log,
		...Function.pipe(
			READ_STAGES.slice(was.reached, Math.max(was.reached, index)),
			Arr.flatMap((key): Array<Done> => {
				const text = done(key, event.names, event.facts, things);
				return text === '' ? [] : [{ key, text, ms: event.now - was.began }];
			})
		)
	];
	const next: State = { _tag: 'reading', things, began: was.began, reached: Math.max(was.reached, index), stage: event.stage, log };
	return [next, state._tag === 'reading' ? [] : [{ _tag: 'summary', text: '' }]];
}

export const work: Machine<State, Event, Effect> = { initial: { _tag: 'idle', things: 0 }, step };
