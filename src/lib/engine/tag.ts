import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import type * as Scope from 'effect/Scope';
import type { EngineSession } from './session.ts';

/** The engine's session. It lives apart from session.ts so the page can require it without loading the engine. */
export class Session extends Context.Service<Session, EngineSession>()('site/lib/engine/tag/Session') {
	/**
	 * A session whose engine `load` brings in when the layer is built, so the engine stays out of the first bundle.
	 * Each call waits for the load, and a failed load fails the call, so the page's own retry and error apply.
	 */
	static readonly loading = (load: Effect.Effect<EngineSession, never, Scope.Scope>) => Layer.effect(Session, Effect.gen(function*() {
		const loaded = yield* Effect.forkScoped(load);
		const ready = Fiber.join(loaded);
		return Session.of({
			run: (commands, retry, emit) => Effect.flatMap(ready, (session) => session.run(commands, retry, emit)),
			search: (text, named) => Effect.flatMap(ready, (session) => session.search(text, named))
		});
	}));
}
