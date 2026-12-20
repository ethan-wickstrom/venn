import * as Cause from 'effect/Cause';
import * as Context from 'effect/Context';
import * as Deferred from 'effect/Deferred';
import type * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as FiberMap from 'effect/FiberMap';
import * as Layer from 'effect/Layer';
import * as Match from 'effect/Match';
import * as Schema from 'effect/Schema';
import type { Scope } from 'effect/Scope';
import type { Command, ItemId, Suggestion, View } from './contract.ts';
import type { EngineSession } from './engine/index.ts';
import type { Failure } from './engine/net.ts';
import { Session } from './engine/tag.ts';

type Slot = 'session' | 'preview' | 'search';

/** What the page asks the engine. Each slot runs one request; the next one in the same slot replaces it. */
export interface Requests {
	session(commands: Command[], view: (view: View, done: boolean) => void, error: (message: string) => void, retry?: boolean): void;
	/** Calls `then` after `delay` unless a session request, a cancel of the session or a close comes first. */
	after(delay: Duration.Duration, then: () => void): void;
	preview(commands: Command[], view: (view: View) => void): void;
	search(text: string, named: ItemId[], items: (items: Suggestion[]) => void, error: (message: string) => void): void;
	cancel(slot: 'session' | 'preview'): void;
}

/** The page's handle on the program's Connection. Closing it ends the program, and with its scope every request. */
export interface PageConnection extends Requests {
	close(): void;
}

/** The engine ended a run without a View, which its contract forbids. */
export class NoView extends Schema.TaggedError<NoView>()('NoView', { message: Schema.String }) {}

type Work = (engine: EngineSession) => Effect.Effect<void, Failure | NoView, Scope>;

/** Hands a result to the page. Delivery is an interruption point, so a replaced, cancelled or closed request cannot call back. */
const deliver = (act: () => void): Effect.Effect<void> => Effect.interruptible(Effect.sync(act));

const showing = (name: string) => Effect.fn(name)(function*(engine: EngineSession, commands: Command[], retry: boolean, receive: (view: View, done: boolean) => void): Effect.fn.Return<void, Failure | NoView, Scope> {
	let held: View | undefined;
	yield* engine.run(commands, retry, (view) => Effect.gen(function*() {
		const before = held;
		if (before) yield* deliver(() => receive(before, false));
		if (view.status.phase === 'reading') {
			yield* deliver(() => receive(view, false));
			held = undefined;
		} else held = view;
	}));
	const last = held;
	if (!last) return yield* new NoView({ message: 'The engine gave no view.' });
	yield* deliver(() => receive(last, true));
});
const session = showing('Connection.session');
const preview = showing('Connection.preview');
const search = Effect.fn('Connection.search')(function*(engine: EngineSession, text: string, named: ItemId[], receive: (items: Suggestion[]) => void): Effect.fn.Return<void, Failure> {
	const items = yield* engine.search(text, named);
	yield* deliver(() => receive(items));
});
const after = Effect.fn('Connection.after')(function*(delay: Duration.Duration, then: () => void) {
	yield* Effect.sleep(delay);
	yield* deliver(then);
});

/** The page's requests, one fiber per slot, owned by the layer's scope. */
export class Connection extends Context.Service<Connection, Requests>()('venn/Connection') {
	static readonly layer = Layer.effect(Connection, Effect.gen(function*() {
		const engine = yield* Session;
		const run = yield* FiberMap.makeRuntime<never, Slot>();
		/** Tells the page each failure in its own words. A defect is told in full; an interruption is not told at all. */
		const request = (slot: Slot, work: Work, failed: (message: string) => void): void => {
			const tell = (failure: { readonly message: string }) => deliver(() => failed(failure.message));
			run(slot, Effect.scoped(work(engine)).pipe(
				Effect.catchTags({ Transport: tell, TooSlow: tell, InvalidAnswer: tell, Paused: tell, NoView: tell }),
				Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : deliver(() => failed(Cause.pretty(cause))))
			));
		};
		return Connection.of({
			session: (commands, receive, failed, retry = false) => request('session', (engine) => session(engine, commands, retry, receive), failed),
			after: (delay, then) => { run('session', after(delay, then)); },
			preview: (commands, receive) => request('preview', (engine) => preview(engine, commands, false, (view, done) => { if (done) receive(view); }), () => {}),
			search: (text, named, receive, failed) => request('search', (engine) => search(engine, text, named, receive), failed),
			cancel: (slot) => { run(slot, Effect.void); }
		});
	}));
}

/** Requests wait by slot, the last in each, until the program has built its Connection. */
type Lifetime =
	| { readonly _tag: 'waiting'; readonly queued: Map<Slot, (requests: Requests) => void> }
	| { readonly _tag: 'running'; readonly requests: Requests; readonly ended: Deferred.Deferred<void> }
	| { readonly _tag: 'closed' };

/**
 * Gives the page a handle at once and the program that builds `root` behind it. Closing the handle ends the program
 * and its scope; ending the program, as a pagehide does, closes the handle.
 */
export function connect(root: Layer.Layer<Connection>): { connection: PageConnection; program: Effect.Effect<void> } {
	let lifetime: Lifetime = { _tag: 'waiting', queued: new Map() };
	const send = (slot: Slot, ask: (requests: Requests) => void): void => {
		Match.value(lifetime).pipe(
			Match.tag('waiting', ({ queued }) => { queued.set(slot, ask); }),
			Match.tag('running', ({ requests }) => { ask(requests); }),
			Match.tag('closed', () => {}),
			Match.exhaustive
		);
	};
	const connection: PageConnection = {
		session: (commands, receive, failed, retry) => send('session', (requests) => requests.session(commands, receive, failed, retry)),
		after: (delay, then) => send('session', (requests) => requests.after(delay, then)),
		preview: (commands, receive) => send('preview', (requests) => requests.preview(commands, receive)),
		search: (text, named, receive, failed) => send('search', (requests) => requests.search(text, named, receive, failed)),
		cancel: (slot) => send(slot, (requests) => requests.cancel(slot)),
		close() {
			const was = lifetime;
			lifetime = { _tag: 'closed' };
			Match.value(was).pipe(
				Match.tag('running', ({ ended }) => { Deferred.doneUnsafe(ended, Effect.void); }),
				Match.tag('waiting', 'closed', () => {}),
				Match.exhaustive
			);
		}
	};
	const serve = Effect.gen(function*() {
		if (lifetime._tag !== 'waiting') return;
		const { queued } = lifetime;
		const requests = yield* Connection;
		const ended = yield* Deferred.make<void>();
		lifetime = { _tag: 'running', requests, ended };
		for (const [slot, ask] of queued) send(slot, ask);
		yield* Deferred.await(ended);
	});
	const program = Effect.suspend(() => lifetime._tag === 'waiting'
		? serve.pipe(Effect.ensuring(Effect.sync(() => connection.close())), Effect.provide(root))
		: Effect.void);
	return { connection, program };
}
