import * as Arr from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Function from 'effect/Function';
import * as Option from 'effect/Option';
import type * as Scope from 'effect/Scope';

/**
 * What a session has read, by key. `get` answers at once with a value that has arrived. `load` reads the keys that no
 * read has covered, all in one call, and settles when the read of every key it was given has ended, whoever started
 * it. A key its read brings no value for is not kept, so the next load reads it again. A read that fails keeps
 * nothing, and every load waiting on it fails with it.
 */
export interface Cache<K, V, E = never> {
	get(key: K): V | undefined;
	load(keys: ReadonlyArray<K>, read: (missing: ReadonlyArray<K>) => Effect.Effect<(key: K) => V | undefined, E>): Effect.Effect<void, E>;
}

/** A cache to read from and not to fill. */
export type Reads<K, V> = Pick<Cache<K, V>, 'get'>;

export function cache<K, V, E = never>(owner: Scope.Scope): Cache<K, V, E> {
	const values = new Map<K, V>();
	const reads = new Map<K, Fiber.Fiber<void, E>>();
	return {
		get: (key) => values.get(key),
		load: Effect.fnUntraced(function*(keys: ReadonlyArray<K>, read: (missing: ReadonlyArray<K>) => Effect.Effect<(key: K) => V | undefined, E>) {
			const wanted = [...new Set(keys)];
			const missing = Arr.filter(wanted, (key) => !values.has(key) && !reads.has(key));
			const pending = new Set(Arr.getSomes(Function.pipe(wanted, Arr.map((key) => Option.fromUndefinedOr(reads.get(key))))));
			if (missing.length > 0) {
				const arriving = yield* Effect.forkIn(
					Effect.map(read(missing), (valueOf) => {
						for (const key of missing) {
							const value = valueOf(key);
							if (value !== undefined) values.set(key, value);
						}
					}).pipe(
						Effect.ensuring(Effect.sync(() => {
							for (const key of missing) reads.delete(key);
						}))
					),
					owner,
					{ startImmediately: true }
				);
				pending.add(arriving);
				if (arriving.pollUnsafe() === undefined) for (const key of missing) reads.set(key, arriving);
			}
			for (const fiber of pending) yield* Fiber.join(fiber);
		}),
	};
}
