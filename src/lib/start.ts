import * as BrowserRuntime from '@effect/platform-browser/BrowserRuntime';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { connect, Connection, type PageConnection } from './application.ts';
import { Session } from './engine/tag.ts';

/** The engine on the live network. Its modules load when the program starts, so they stay out of the first bundle. */
const live = () => Session.loading(Effect.gen(function*() {
	const [engine, net, data] = yield* Effect.all([
		Effect.promise(() => import('./engine/index.ts')),
		Effect.promise(() => import('./engine/net.ts')),
		Effect.promise(() => import('./data/titles.ts'))
	], { concurrency: 'unbounded' });
	// The session and its network belong to the page's scope, so their reads and pauses end with the page.
	const services = yield* Layer.build(
		Layer.mergeAll(
			engine.Wikidata.layer.pipe(Layer.provideMerge(net.Network.live)),
			engine.wordingLayer(data)
		)
	);
	return yield* Effect.provide(engine.createSession(), services);
}));

/** The recorded engine that a build made with VITE_FIXTURES=1 replays. */
const fixture = () => Session.loading(Effect.map(Effect.promise(() => import('./fixtures/session.ts')), (module) => module.createSession()));

/** The page's requests on the engine this build chose. */
export const root: Layer.Layer<Connection> = Connection.layer.pipe(Layer.provide(import.meta.env.VITE_FIXTURES === '1' ? fixture() : live()));

/** Starts the one program, when the page first needs the engine, and gives the page its handle on it. */
export function start(app: Layer.Layer<Connection> = root): PageConnection {
	const { connection, program } = connect();
	BrowserRuntime.runMain(Effect.provide(program, app));
	return connection;
}
