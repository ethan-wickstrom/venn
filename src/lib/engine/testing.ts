import * as Effect from 'effect/Effect';
import * as Scope from 'effect/Scope';
import * as Exit from 'effect/Exit';
import { createClient as make, recover, type ClientOptions, type Platform } from './net.ts';
import { cache as makeCache } from './cache.ts';
import type { Row } from './responses.ts';
import * as Cause from 'effect/Cause';
import { createSession as describe, type SessionOptions } from './session.ts';
import type { Command, ItemId, View } from '../contract.ts';

// Only tests consume Promises and async iterators. Application requests never enter this adapter.
export function observe<A, E>(task: Effect.Effect<A, E>): Promise<A> {
	return new Promise((resolve, reject) => Effect.runFork(task).addObserver(exit => {
		if (Exit.isSuccess(exit)) resolve(exit.value);
		else reject(Cause.squash(exit.cause));
	}));
}

export function createSession(platform: Platform, options: SessionOptions = {}) {
	const scope = Scope.makeUnsafe();
	const session = Effect.runSync(Scope.provide(describe(platform, options), scope));
	const closed = new AbortController();
	return {
		close() { closed.abort(); return observe(Scope.close(scope, Exit.void)); },
		search: (text: string, named: ItemId[]) => observe(session.search(text, named)),
		async *run(commands: Command[], stop?: AbortSignal, retry = false): AsyncGenerator<View> {
			const signal = stop ? AbortSignal.any([closed.signal, stop]) : closed.signal;
			if (signal.aborted) return;
			type Item = { view: View; resume(): void } | Exit.Exit<void>;
			let next = Promise.withResolvers<Item>();
			const view = Effect.runFork(Effect.scoped(session.run(commands, retry, value => Effect.callback<void>(resume => {
				next.resolve({ view: value, resume: () => resume(Effect.void) });
			}))), { signal });
			view.addObserver(exit => next.resolve(exit));
			try {
				while (!signal.aborted) {
					const item = await next.promise;
					if (Exit.isExit(item)) {
						if (Exit.isFailure(item) && !signal.aborted) throw Cause.squash(item.cause);
						return;
					}
					yield item.view;
					next = Promise.withResolvers<Item>();
					item.resume();
				}
			} finally { view.interruptUnsafe(); }
		}
	};
}

export function createClient(platform: Platform, options?: ClientOptions) {
	const owner = Scope.makeUnsafe();
	const client = Effect.runSync(Scope.provide(make(platform, options), owner));
	return {
		client,
		close: () => observe(Scope.close(owner, Exit.void)),
		sparql: <K extends keyof Row>(query: string, need: readonly K[], limit?: number, optional?: boolean) =>
			observe(recover(client.sparql(query, need, limit, optional))),
		get: <T>(url: string, parse: (body: unknown) => T) => observe(recover(client.get(url, parse))),
		search: <T>(url: string, parse: (body: unknown) => T) => observe(client.search(url, parse)),
		api: <T>(params: Record<string, string>, parse: (body: unknown) => T) => observe(client.api(params, parse))
	};
}

export function cache<K, V extends {}>() {
	const owner = Scope.makeUnsafe();
	const store = makeCache<K, V>(owner);
	return {
		get: store.get,
		load: (keys: K[], read: (missing: K[]) => Promise<(key: K) => V | undefined>) =>
			observe(store.load(keys, missing => Effect.promise(() => read(missing))))
	};
}
