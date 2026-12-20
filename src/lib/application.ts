import * as Cause from 'effect/Cause';
import * as Context from 'effect/Context';
import * as Deferred from 'effect/Deferred';
import type * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as FiberMap from 'effect/FiberMap';
import * as Layer from 'effect/Layer';
import * as Match from 'effect/Match';
import type { Command, ItemId, Suggestion, View } from './contract.ts';
import type { Failure } from './engine/errors.ts';
import { Session, type EngineSession } from './engine/tag.ts';

type Slot = 'session' | 'preview' | 'search';

/** What the page asks the engine. Each slot runs one request; the next one in the same slot replaces it. */
export interface Requests {
	readonly session: (commands: ReadonlyArray<Command>, view: (view: View, done: boolean) => void, error: (message: string) => void, retry?: boolean) => void;
	/** Calls `then` after `delay` unless a session request, a cancel of the session or a close comes first. */
	readonly after: (delay: Duration.Duration, then: () => void) => void;
	readonly preview: (commands: ReadonlyArray<Command>, view: (view: View) => void, failed?: () => void) => void;
	readonly search: (text: string, named: ReadonlyArray<ItemId>, items: (items: ReadonlyArray<Suggestion>) => void, error: (message: string) => void) => void;
	readonly cancel: (slot: Slot) => void;
}

/** The page's handle on the program's Connection. Closing it ends the program, and with its scope every request. */
export interface PageConnection extends Requests {
	readonly close: () => void;
	readonly closed?: () => boolean;
}

type Work = (engine: Readonly<EngineSession>) => Effect.Effect<void, Failure>;

const CLOSED = 'The engine connection is closed.';

/** Hands a result to the page. Delivery is an interruption point, so a replaced, cancelled or closed request cannot call back. */
const deliver = (act: () => void): Effect.Effect<void> => Effect.interruptible(Effect.sync(act));

const session = Effect.fn('Connection.session')(function*(
	engine: Readonly<EngineSession>,
	commands: ReadonlyArray<Command>,
	retry: boolean,
	receive: (view: View, done: boolean) => void
): Effect.fn.Return<void, Failure> {
	const final = yield* engine.run([...commands], retry, (view) => deliver(() => { receive(view, false); }));
	yield* deliver(() => { receive(final, true); });
});

const preview = Effect.fn('Connection.preview')(function*(
	engine: Readonly<EngineSession>,
	commands: ReadonlyArray<Command>,
	receive: (view: View) => void
): Effect.fn.Return<void, Failure> {
	const final = yield* engine.run([...commands], false);
	yield* deliver(() => { receive(final); });
});

const search = Effect.fn('Connection.search')(function*(engine: Readonly<EngineSession>, text: string, named: ReadonlyArray<ItemId>, receive: (items: ReadonlyArray<Suggestion>) => void): Effect.fn.Return<void, Failure> {
	const items = yield* engine.search(text, [...named]);
	yield* deliver(() => { receive(items); });
});

const after = Effect.fn('Connection.after')(function*(delay: Duration.Duration, then: () => void) {
	yield* Effect.sleep(delay);
	yield* deliver(then);
});

/** The page's requests, one fiber per slot, owned by the layer's scope. */
export class Connection extends Context.Service<Connection, Requests>()('site/lib/application/Connection') {
	static readonly layer = Layer.effect(Connection, Effect.gen(function*() {
		const engine = yield* Session;
		const slots = yield* FiberMap.make<Slot>();
		const services = yield* Effect.context();
		const runFork = Effect.runForkWith(services);
		// Register this fiber in `slots` (interrupting any predecessor) as its first synchronous step so synchronous
		// engines observe starts/cancels immediately and re-entrant callbacks can interrupt or replace the active slot.
		const start = (slot: Slot, effect: Effect.Effect<void>): void => {
			runFork(
				Effect.withFiber((fiber) => {
					FiberMap.setUnsafe(slots, slot, fiber);
					return Effect.void;
				}).pipe(Effect.andThen(effect))
			);
		};
		/** Tells the page each failure in its own words. A defect is told in full; an interruption is not told at all. */
		const request = (slot: Slot, work: Work, failed: (message: string) => void): void => {
			const tell = (failure: { readonly message: string }) => deliver(() => { failed(failure.message); });
			start(slot, work(engine).pipe(
				Effect.catchTags({ Transport: tell, TooSlow: tell, InvalidAnswer: tell, Paused: tell }),
				Effect.catchCauseIf((cause) => !Cause.hasInterruptsOnly(cause), (cause) => deliver(() => { failed(Cause.pretty(cause)); }))
			));
		};
		return Connection.of({
			session: (commands, receive, failed, retry = false) => { request('session', (engine) => session(engine, commands, retry, receive), failed); },
			after: (delay, then) => { start('session', after(delay, then)); },
			preview: (commands, receive, failed) => {
				const notifyFailed = failed === undefined ? Effect.void : deliver(() => { failed(); });
				start('preview', preview(engine, commands, receive).pipe(
					Effect.catchTags({
						Transport: () => notifyFailed,
						TooSlow: () => notifyFailed,
						InvalidAnswer: () => notifyFailed,
						Paused: () => notifyFailed
					}),
					Effect.catchCauseIf(
						(cause) => !Cause.hasInterruptsOnly(cause),
						(cause) => Effect.logError('Preview failed', cause).pipe(Effect.andThen(notifyFailed))
					)
				));
			},
			search: (text, named, receive, failed) => { request('search', (engine) => search(engine, text, named, receive), failed); },
			cancel: (slot) => { start(slot, Effect.void); }
		});
	}));
}

/** Requests wait by slot, the last in each, until the program has built its Connection. */
type Lifetime =
	| { readonly _tag: 'waiting'; readonly queued: Map<Slot, (requests: Requests) => void> }
	| { readonly _tag: 'running'; readonly requests: Requests; readonly ended: Deferred.Deferred<void> }
	| { readonly _tag: 'closed' };

/**
 * Gives the page a handle at once and the program that requires a Connection. Closing the handle ends the program
 * and its scope; ending the program, as a pagehide does, closes the handle.
 */
export function connect(): { readonly connection: PageConnection; readonly program: Effect.Effect<void, never, Connection> } {
	let lifetime: Lifetime = { _tag: 'waiting', queued: new Map() };
	const send = (slot: Slot, ask: (requests: Requests) => void, onClosed?: () => void): void => {
		Match.exhaustive(Match.value(lifetime).pipe(
			Match.tag('waiting', ({ queued }) => { queued.set(slot, ask); }),
			Match.tag('running', ({ requests }) => { ask(requests); }),
			Match.tag('closed', () => { onClosed?.(); })
		));
	};
	const connection: PageConnection = {
		session: (commands, receive, failed, retry) => { send('session', (requests) => { requests.session(commands, receive, failed, retry); }, () => { failed(CLOSED); }); },
		after: (delay, then) => { send('session', (requests) => { requests.after(delay, then); }); },
		preview: (commands, receive, failed) => { send('preview', (requests) => { requests.preview(commands, receive, failed); }, () => { failed?.(); }); },
		search: (text, named, receive, failed) => { send('search', (requests) => { requests.search(text, named, receive, failed); }, () => { failed(CLOSED); }); },
		cancel: (slot) => { send(slot, (requests) => { requests.cancel(slot); }); },
		close: () => {
			const was = lifetime;
			lifetime = { _tag: 'closed' };
			Match.exhaustive(Match.value(was).pipe(
				Match.tag('running', ({ requests, ended }) => {
					requests.cancel('session');
					requests.cancel('preview');
					requests.cancel('search');
					Deferred.doneUnsafe(ended, Effect.void);
				}),
				Match.tag('waiting', 'closed', () => {})
			));
		},
		closed: () => lifetime._tag === 'closed'
	};
	const serve = Effect.gen(function*() {
		const requests = yield* Connection;
		const ended = yield* Deferred.make<void>();
		if (lifetime._tag !== 'waiting') return;
		const { queued } = lifetime;
		lifetime = { _tag: 'running', requests, ended };
		for (const [slot, ask] of queued) send(slot, ask);
		yield* Deferred.await(ended);
	});
	const program: Effect.Effect<void, never, Connection> = Effect.suspend(() => lifetime._tag === 'waiting'
		? serve.pipe(Effect.ensuring(Effect.sync(() => { connection.close(); })))
		: Effect.void);
	return { connection, program };
}
