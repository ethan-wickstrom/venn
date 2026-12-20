import * as Context from 'effect/Context';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as RcRef from 'effect/RcRef';
import type { Command, ItemId, Suggestion, View } from '../contract.ts';
import type { Failure } from './errors.ts';

export interface EngineSession {
	readonly run: (
		commands: ReadonlyArray<Command>,
		retry?: boolean,
		onProgress?: (view: View) => Effect.Effect<void>
	) => Effect.Effect<View, Failure>;
	readonly search: (text: string, named: ReadonlyArray<ItemId>) => Effect.Effect<ReadonlyArray<Suggestion>, Failure>;
}

/** The engine's session. It lives apart from session.ts so the page can require it without loading the engine. */
export class Session extends Context.Service<Session, EngineSession>()('site/lib/engine/tag/Session') {
	/**
	 * A session whose layer is built on first use and kept alive until this layer's scope closes, so the engine stays
	 * out of the first bundle. A failed load closes partial resources and retries on the next call.
	 */
	static readonly lazy = <R>(layer: Layer.Layer<Session, Failure, R>): Layer.Layer<Session, never, R> =>
		Layer.effect(Session, Effect.gen(function*() {
			const ref = yield* RcRef.make({
				acquire: layer.pipe(Layer.build, Effect.map((built) => Context.get(built, Session))),
				idleTimeToLive: Duration.infinity
			});
			const use = <A>(f: (engine: EngineSession) => Effect.Effect<A, Failure>): Effect.Effect<A, Failure> =>
				ref.pipe(RcRef.get, Effect.flatMap((engine) => f(engine)), Effect.scoped);
			return Session.of({
				run: (commands, retry, onProgress) => use((engine) => engine.run(commands, retry, onProgress)),
				search: (text, named) => use((engine) => engine.search(text, named))
			});
		}));
}
