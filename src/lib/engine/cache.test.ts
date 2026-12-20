import { expect, it } from '@effect/vitest';
import * as Cause from 'effect/Cause';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Scope from 'effect/Scope';
import { cache } from './cache.ts';

/** A read that doubles every key, and the keys of each call to it. */
const doubling = () => {
	const asked: Array<ReadonlyArray<number>> = [];
	const read = (missing: ReadonlyArray<number>) => Effect.sync(() => {
		asked.push(missing);
		return (key: number) => key * 2;
	});
	return { asked, read };
};

it.effect('the cache reads each key once, however many ask and whatever else they ask for with it', () => Effect.gen(function*() {
	const { asked, read } = doubling();
	const scope = yield* Effect.scope;
	const numbers = cache<number, number>(scope);
	const hold = yield* Deferred.make<void>();
	const held = (missing: ReadonlyArray<number>) => read(missing).pipe(Effect.tap(() => Deferred.await(hold)));
	const first = yield* Effect.forkChild(numbers.load([1, 2, 2], held), { startImmediately: true });
	const second = yield* Effect.forkChild(numbers.load([2, 3], read), { startImmediately: true });
	expect(numbers.get(2)).toBeUndefined();
	expect(numbers.get(3)).toBe(6);
	yield* Deferred.done(hold, Exit.void);
	yield* Fiber.join(second);
	expect([numbers.get(2), numbers.get(3)]).toEqual([4, 6]);
	yield* Fiber.join(first);
	yield* numbers.load([3, 1], read);
	expect(asked).toEqual([[1, 2], [3]]);
}));

it.effect('the cache settles a load only when every key it was given has arrived, also one that an earlier load is reading', () => Effect.gen(function*() {
	const scope = yield* Effect.scope;
	const numbers = cache<number, number>(scope);
	const arrive = yield* Deferred.make<void>();
	const slow = yield* Effect.forkChild(numbers.load([1], () => Deferred.await(arrive).pipe(Effect.as((key: number) => key * 2))), { startImmediately: true });
	const waiting = yield* Effect.forkChild(numbers.load([1, 2], () => Effect.succeed((key: number) => key * 2)), { startImmediately: true });
	yield* Effect.yieldNow;
	expect(waiting.pollUnsafe()).toBeUndefined();
	expect([numbers.get(2), numbers.get(1)]).toEqual([4, undefined]);
	yield* Deferred.done(arrive, Exit.void);
	yield* Fiber.join(slow);
	yield* Fiber.join(waiting);
	expect(numbers.get(1)).toBe(2);
}));

it.effect('the cache releases every key in a rejected batch after sharing the rejection', () => Effect.gen(function*() {
	const { asked, read } = doubling();
	const scope = yield* Effect.scope;
	const numbers = cache<number, number>(scope);
	const failure = new Error('batch failed');
	const fail = yield* Deferred.make<void>();
	const first = yield* Effect.forkChild(numbers.load([1, 2], () => Deferred.await(fail).pipe(Effect.andThen(Effect.die(failure)))), { startImmediately: true });
	const second = yield* Effect.forkChild(numbers.load([2], read), { startImmediately: true });
	yield* Deferred.done(fail, Exit.void);
	const firstCause = yield* Fiber.join(first).pipe(Effect.sandbox, Effect.flip);
	const secondCause = yield* Fiber.join(second).pipe(Effect.sandbox, Effect.flip);
	expect(Cause.squash(firstCause)).toBe(failure);
	expect(Cause.squash(secondCause)).toBe(failure);
	yield* numbers.load([1, 2], read);
	expect(asked).toEqual([[1, 2]]);
	expect([numbers.get(1), numbers.get(2)]).toEqual([2, 4]);
}));

it.effect('the cache reads again a key its read brought no value for, and not the keys that arrived with it', () => Effect.gen(function*() {
	const { asked, read } = doubling();
	const scope = yield* Effect.scope;
	const numbers = cache<number, number>(scope);
	const onlyEven = (missing: ReadonlyArray<number>) => read(missing).pipe(Effect.map((double) => (key: number) => (key % 2 === 1 ? undefined : double(key))));
	yield* numbers.load([1, 2], onlyEven);
	expect([numbers.get(1), numbers.get(2)]).toEqual([undefined, 4]);
	yield* numbers.load([1, 2], read);
	expect([numbers.get(1), asked]).toEqual([2, [[1, 2], [1]]]);
}));

it.effect('the cache releases keys on synchronous failure and does not retain closed-scope fibers', () => Effect.gen(function*() {
	const { asked, read } = doubling();
	const scope = yield* Effect.scope;
	const numbers = cache<number, number, string>(scope);
	const failed = yield* Effect.flip(numbers.load([1], () => Effect.fail('boom')));
	expect(failed).toBe('boom');
	yield* numbers.load([1], read);
	expect([numbers.get(1), asked]).toEqual([2, [[1]]]);

	const closed = yield* Scope.make();
	yield* Scope.close(closed, Exit.void);
	const stale = cache<number, number>(closed);
	const exit = yield* Effect.exit(stale.load([9], read));
	expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
	expect(stale.get(9)).toBeUndefined();
}));
