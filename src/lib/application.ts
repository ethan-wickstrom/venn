import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as FiberMap from 'effect/FiberMap';
import * as Queue from 'effect/Queue';
import type { Scope } from 'effect/Scope';
import type { Command, ItemId, Suggestion, View } from './contract.ts';
import type { EngineSession } from './engine/index.ts';

export interface Connection {
	session(commands: Command[], view: (view: View, done: boolean) => void, error: (message: string) => void, retry?: boolean): void;
	preview(commands: Command[], view: (view: View) => void): void;
	cancel(kind: 'session' | 'preview'): void;
	search(text: string, named: ItemId[], items: (items: Suggestion[]) => void, error: (message: string) => void): void;
	close(): void;
}

type Slot = 'session' | 'preview' | 'search';
type Work = (session: EngineSession, current: () => boolean) => Effect.Effect<void, Error, Scope>;

function show(commands: Command[], retry: boolean, receive: (view: View, done: boolean) => void): Work {
	return (session, current) => Effect.gen(function*() {
		let held: View | undefined;
		yield* session.run(commands, retry, view => Effect.sync(() => {
			if (held && current()) receive(held, false);
			if (view.status.phase === 'reading') {
				if (current()) receive(view, false);
				held = undefined;
			} else held = view;
		}));
		if (!held) return yield* Effect.fail(new Error('The engine gave no view.'));
		if (current()) receive(held, true);
	});
}

/** The page owns shared reads. Each slot owns only its current subscriber. */
export function application(make: Effect.Effect<EngineSession, never, Scope>) {
	const latest = new Map<Slot, (ready: Effect.Effect<EngineSession>) => Effect.Effect<void>>();
	const changed = new Set<Slot>();
	let wake: (() => void) | undefined;
	let closed = false;
	const notify = (slot: Slot) => {
		changed.add(slot);
		wake?.();
	};
	const run = (slot: Slot, work: Work, failed: (message: string) => void) => {
		if (closed) return;
		const current = (): boolean => latest.get(slot) === task;
		const task = (ready: Effect.Effect<EngineSession>) => Effect.gen(function*() {
			const result = yield* Effect.exit(Effect.scoped(Effect.flatMap(ready, session => work(session, current))));
			if (!current()) return;
			latest.delete(slot);
			if (result._tag === 'Failure' && !Cause.hasInterruptsOnly(result.cause)) {
				const error = Cause.squash(result.cause);
				failed(error instanceof Error ? error.message : String(error));
			}
		});
		latest.set(slot, task);
		notify(slot);
	};
	const connection: Connection = {
		session: (commands, receive, failed, retry = false) => run('session', show(commands, retry, receive), failed),
		preview: (commands, receive) => run('preview', show(commands, false, (view, done) => { if (done) receive(view); }), () => {}),
		search: (text, named, receive, failed) => run('search', (session, current) => Effect.gen(function*() {
			const items = yield* session.search(text, named);
			if (current()) receive(items);
		}), failed),
		cancel(slot) { if (latest.delete(slot)) notify(slot); },
		close() {
			closed = true;
			latest.clear();
			wake?.();
		}
	};
	const program = Effect.scoped(Effect.gen(function*() {
		const updates = yield* Queue.dropping<void>(1);
		wake = () => { Queue.offerUnsafe(updates, undefined); };
		yield* Effect.addFinalizer(() => Effect.sync(() => {
			wake = undefined;
			connection.close();
		}));
		const ready = Fiber.join(yield* Effect.forkScoped(make));
		const running = yield* FiberMap.make<Slot>();
		while (!closed) {
			for (const slot of changed) {
				changed.delete(slot);
				yield* FiberMap.remove(running, slot);
				if (changed.has(slot)) continue;
				const task = latest.get(slot);
				if (task) yield* FiberMap.run(running, slot, task(ready));
			}
			if (!closed) yield* Queue.take(updates);
		}
	}));
	return { connection, program };
}
