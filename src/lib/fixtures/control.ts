import * as Arr from 'effect/Array';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Queue from 'effect/Queue';
import { Connection } from '../application.ts';
import type { Command, ItemId, Suggestion, View } from '../contract.ts';
import { Session, type EngineSession } from '../engine/tag.ts';

type Call =
	| { readonly _tag: 'session'; readonly id: number; readonly commands: ReadonlyArray<Command>; readonly retry: boolean }
	| { readonly _tag: 'search'; readonly id: number; readonly text: string; readonly named: ReadonlyArray<ItemId> }
	| { readonly _tag: 'cancel'; readonly id: number };
type Step =
	| { readonly _tag: 'view'; readonly id: number; readonly view: View; readonly done: boolean }
	| { readonly _tag: 'error'; readonly id: number; readonly message: string };
type Reply = Step | { readonly _tag: 'suggestions'; readonly id: number; readonly items: ReadonlyArray<Suggestion> };

/**
 * Puts the page's real Connection on an engine the check answers by hand, and makes it the page's root until
 * `restore`. Call it on a fresh dev page, before the page first connects. Each run and search is a request with an
 * id; `reply` answers the one with that id while it is still running. An `error` is a defect in the engine, the one
 * way a run fails. Previews get no engine: they wait forever, as nothing in the checks answers them. With `answer`,
 * every run gets that View at once and finishes.
 */
export function control(answer?: (commands: ReadonlyArray<Command>) => View) {
	const requests: Array<Call> = [];
	const runs = new Map<number, Queue.Queue<Step>>();
	const searches = new Map<number, Deferred.Deferred<ReadonlyArray<Suggestion>>>();
	const session: EngineSession = {
		run: (commands, retry = false, onProgress) => {
			const id = requests.length + 1;
			return Effect.gen(function*() {
				requests.push({ _tag: 'session', id, commands, retry });
				if (answer !== undefined) return answer(commands);
				const steps = yield* Queue.unbounded<Step>();
				runs.set(id, steps);
				for (;;) {
					const step = yield* Queue.take(steps);
					const finished = yield* Match.value(step).pipe(
						Match.tag('view', (step) => step.done
							? Effect.succeedSome(step.view)
							: Effect.as(onProgress === undefined ? Effect.void : onProgress(step.view), Option.none<View>())),
						Match.tag('error', (step) => Effect.die(new Error(step.message))),
						Match.exhaustive
					);
					if (Option.isSome(finished)) return finished.value;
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
				const items = yield* Deferred.make<ReadonlyArray<Suggestion>>();
				searches.set(id, items);
				const found = yield* Deferred.await(items);
				return Arr.copy(found);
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
			Match.exhaustive(Match.value(data).pipe(
				Match.tag('suggestions', (data) => {
					const items = searches.get(data.id);
					if (items !== undefined) Deferred.doneUnsafe(items, Effect.succeed(data.items));
				}),
				Match.tag('view', 'error', (data) => {
					const steps = runs.get(data.id);
					if (steps !== undefined) Queue.offerUnsafe(steps, data);
				})
			));
		}
	};
}
