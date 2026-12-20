import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Match from 'effect/Match';
import * as Queue from 'effect/Queue';
import { Connection } from '../application.ts';
import type { Command, ItemId, Suggestion, View } from '../contract.ts';
import type { EngineSession } from '../engine/index.ts';
import { Session } from '../engine/tag.ts';

type Call =
	| { _tag: 'session'; id: number; commands: Command[]; retry: boolean }
	| { _tag: 'search'; id: number; text: string; named: ItemId[] }
	| { _tag: 'cancel'; id: number };
type Step = { _tag: 'view'; id: number; view: View; done: boolean } | { _tag: 'error'; id: number; message: string };
type Reply = Step | { _tag: 'suggestions'; id: number; items: Suggestion[] };

/**
 * Puts the page's real Connection on an engine the check answers by hand, and makes it the page's root until
 * `restore`. Call it on a fresh dev page, before the page first connects. Each run and search is a request with an
 * id; `reply` answers the one with that id while it is still running. An `error` is a defect in the engine, the one
 * way a run fails. Previews get no engine: they wait forever, as nothing in the checks answers them. With `answer`,
 * every run gets that View at once and finishes.
 */
export function control(answer?: (commands: Command[]) => View) {
	const requests: Call[] = [];
	const runs = new Map<number, Queue.Queue<Step>>();
	const searches = new Map<number, Deferred.Deferred<Suggestion[]>>();
	const session: EngineSession = {
		run: (commands, retry, emit) => {
			const id = requests.length + 1;
			return Effect.gen(function*() {
				requests.push({ _tag: 'session', id, commands, retry });
				if (answer) return yield* emit(answer(commands));
				const steps = yield* Queue.unbounded<Step>();
				runs.set(id, steps);
				let done = false;
				while (!done) {
					const step = yield* Queue.take(steps);
					done = yield* Match.value(step).pipe(
						Match.tag('view', (step) => Effect.as(emit(step.view), step.done)),
						Match.tag('error', (step) => Effect.die(new Error(step.message))),
						Match.exhaustive
					);
				}
			}).pipe(
				Effect.onInterrupt(() => Effect.sync(() => { requests.push({ _tag: 'cancel', id }); })),
				Effect.ensuring(Effect.sync(() => { runs.delete(id); }))
			);
		},
		search: (text, named) => {
			const id = requests.length + 1;
			return Effect.gen(function*() {
				requests.push({ _tag: 'search', id, text, named });
				const items = yield* Deferred.make<Suggestion[]>();
				searches.set(id, items);
				return yield* Deferred.await(items);
			}).pipe(Effect.ensuring(Effect.sync(() => { searches.delete(id); })));
		}
	};
	const page = Layer.effect(Connection, Effect.gen(function*() {
		const connection = yield* Connection;
		return Connection.of({ ...connection, preview: () => {} });
	}));
	window.listEngine = page.pipe(Layer.provide(Connection.layer), Layer.provide(Layer.succeed(Session, session)));
	return {
		requests,
		restore() { delete window.listEngine; },
		reply(data: Reply) {
			Match.value(data).pipe(
				Match.tag('suggestions', (data) => { const items = searches.get(data.id); if (items) Deferred.doneUnsafe(items, Effect.succeed(data.items)); }),
				Match.tag('view', 'error', (data) => { const steps = runs.get(data.id); if (steps) Queue.offerUnsafe(steps, data); }),
				Match.exhaustive
			);
		}
	};
}
