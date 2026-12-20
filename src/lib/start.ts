import * as BrowserRuntime from '@effect/platform-browser/BrowserRuntime';
import * as Clipboard from '@effect/platform-browser/Clipboard';
import * as Arr from 'effect/Array';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as FiberHandle from 'effect/FiberHandle';
import * as FiberMap from 'effect/FiberMap';
import * as FiberSet from 'effect/FiberSet';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Queue from 'effect/Queue';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import { connect, Connection, type PageConnection } from './application.ts';
import { Transport } from './engine/errors.ts';
import { Session } from './engine/tag.ts';
import type { Address } from './page.svelte.ts';

const CSV_REVOKE_DELAY = Duration.seconds(10);

export class AddressWriteError extends Schema.TaggedError<AddressWriteError, { readonly brand: unique symbol }>()('AddressWriteError', {
	cause: Schema.Defect()
}) {}

export interface HostPlatform {
	readonly readAddress: () => string;
	readonly hrefAddress: () => string;
	readonly writeAddress: (fragment: string) => Effect.Effect<void, AddressWriteError>;
	readonly downloadCsv: (filename: string, csv: string) => string;
	readonly revokeUrl: (url: string) => void;
	readonly resolveApp?: () => Layer.Layer<Connection>;
}

export interface PageHost {
	readonly address: Address;
	readonly connect: () => PageConnection;
	readonly saveCsv: (filename: string, csv: string) => void;
	readonly runNotice: (slot: symbol, effect: Effect.Effect<void, never, Clipboard.Clipboard>) => void;
	readonly cancelNotice: (slot: symbol) => void;
	readonly run: (effect: Effect.Effect<void>) => void;
}

export interface RunningPageHost extends PageHost {
	readonly close: () => void;
}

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

/** A closed engine handle for callers that ask before mount or after teardown. */
export const closedConnection = (): PageConnection => {
	const { connection } = connect();
	connection.close();
	return connection;
};

/** Builds the page's single scoped host: coalesced address writes, CSV revokes, per-instance notices, tasks, and lazy child Connection. */
export const makePageHost = Effect.fnUntraced(function*(
	platform: HostPlatform
): Effect.fn.Return<PageHost, never, Scope.Scope | Clipboard.Clipboard> {
	let closed = false;
	const notices = yield* FiberMap.makeRuntime<Clipboard.Clipboard, symbol>();
	const downloads = yield* FiberSet.makeRuntime();
	const tasks = yield* FiberSet.makeRuntime();
	const connections = yield* FiberHandle.makeRuntime<never>();
	const writes = yield* Queue.sliding<string>(1);
	yield* Effect.addFinalizer(() => Effect.sync(() => { closed = true; }));
	yield* Effect.addFinalizer(() => Queue.shutdown(writes));
	yield* Effect.forkScoped(
		Effect.forever(Effect.gen(function*() {
			const fragment = yield* Queue.take(writes);
			yield* platform.writeAddress(fragment).pipe(
				Effect.catch((error) => Effect.logWarning('Address write failed', error))
			);
		})),
		{ startImmediately: true }
	);

	return {
		address: {
			read: () => platform.readAddress(),
			write: (fragment) => {
				Queue.offerUnsafe(writes, fragment);
			},
			href: () => platform.hrefAddress()
		},
		connect: () => {
			if (closed) return closedConnection();
			const app = platform.resolveApp === undefined ? root : platform.resolveApp();
			const { connection, program } = connect();
			connections(Effect.void);
			const fiber = program.pipe(Effect.provide(app), connections);
			if (fiber.pollUnsafe() !== undefined) connection.close();
			return connection;
		},
		saveCsv: (filename, csv) => {
			if (closed) return;
			const url = platform.downloadCsv(filename, csv);
			let revoked = false;
			const revoke = () => {
				if (revoked) return;
				revoked = true;
				platform.revokeUrl(url);
			};
			const cleanup = Effect.sleep(CSV_REVOKE_DELAY).pipe(Effect.ensuring(Effect.sync(revoke)));
			const fiber = downloads(cleanup);
			if (fiber.pollUnsafe() !== undefined) revoke();
		},
		runNotice: (slot, effect) => {
			if (closed) return;
			notices(slot, Effect.void);
			notices(slot, effect);
		},
		cancelNotice: (slot) => {
			notices(slot, Effect.void);
		},
		run: (effect) => {
			if (closed) return;
			tasks(effect);
		}
	};
});

/** Starts the single BrowserRuntime.runMain host root for the page. Call only in browser mount. */
export function startPageHost(platform: HostPlatform): RunningPageHost {
	const started: Array<readonly [PageHost, Deferred.Deferred<void>]> = [];
	const program = Effect.scoped(Effect.gen(function*() {
		const ended = yield* Deferred.make<void>();
		const host = yield* makePageHost(platform);
		started.push([host, ended]);
		yield* Deferred.await(ended);
	})).pipe(Effect.provide(Clipboard.layer));
	BrowserRuntime.runMain(program);
	const running = Arr.head(started);
	if (Option.isNone(running)) {
		throw new Error('PageHost did not start synchronously.');
	}
	const [host, ended] = running.value;
	return {
		...host,
		close: () => {
			Deferred.doneUnsafe(ended, Effect.void);
		}
	};
}
