import * as BrowserRuntime from '@effect/platform-browser/BrowserRuntime';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { connect, Connection, type PageConnection } from './application.ts';
import { Transport } from './engine/errors.ts';
import { Session } from './engine/tag.ts';

const loadModule = <A>(load: () => Promise<A>) => Effect.tryPromise({
	try: () => load(),
	catch: (cause) => Transport.make({ message: 'Could not load the lookup engine.', cause })
});

/** The engine on the live network. Its modules load when the first request arrives, so they stay out of the first bundle. */
const live = () => Session.lazy(Layer.unwrap(Effect.gen(function*() {
	const [engine, net, data] = yield* Effect.all([
		loadModule(() => import('./engine/index.ts')),
		loadModule(() => import('./engine/net.ts')),
		loadModule(() => import('./data/titles.ts'))
	], { concurrency: 'unbounded' });
	return engine.layer.pipe(
		Layer.provide(engine.Wikidata.layer),
		Layer.provide(net.Network.live),
		Layer.provide(engine.wordingLayer(data))
	);
})));

/** The recorded engine that a build made with VITE_FIXTURES=1 replays. */
const fixture = () => loadModule(() => import('./fixtures/session.ts')).pipe(
	Effect.map((module) => module.layer()),
	Layer.unwrap,
	Session.lazy
);

/** The page's requests on the engine this build chose. */
export const root: Layer.Layer<Connection> = Connection.layer.pipe(Layer.provide(import.meta.env.VITE_FIXTURES === '1' ? fixture() : live()));

/** Starts the one program, when the page first needs the engine, and gives the page its handle on it. */
export function start(app: Layer.Layer<Connection> = root): PageConnection {
	const { connection, program } = connect();
	BrowserRuntime.runMain(Effect.provide(program, app));
	return connection;
}
