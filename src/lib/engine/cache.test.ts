import { describe, expect, it } from '@effect/vitest';
import * as Cause from 'effect/Cause';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import { cache } from './cache.ts';

describe('the cache', () => {
	const doubled = (asked: number[][]) => (missing: number[]) => Effect.sync(() => {
		asked.push(missing);
		return (key: number) => key * 2;
	});

	it.effect('reads each key once, however many ask and whatever else they ask for with it', () => Effect.gen(function*() {
		const asked: number[][] = [];
		const numbers = cache<number, number>(yield* Effect.scope);
		const hold = yield* Deferred.make<void>();
		const held = (missing: number[]) => Effect.flatMap(doubled(asked)(missing), (valueOf) => Effect.as(Deferred.await(hold), valueOf));
		const first = yield* Effect.forkChild(numbers.load([1, 2, 2], held), { startImmediately: true });
		const second = yield* Effect.forkChild(numbers.load([2, 3], doubled(asked)), { startImmediately: true });
		expect(numbers.get(2)).toBeUndefined();
		expect(numbers.get(3)).toBe(6);
		yield* Deferred.succeed(hold, undefined);
		yield* Fiber.join(second);
		expect([numbers.get(2), numbers.get(3)]).toEqual([4, 6]);
		yield* Fiber.join(first);
		yield* numbers.load([3, 1], doubled(asked));
		expect(asked).toEqual([[1, 2], [3]]);
	}));

	it.effect('settles a load only when every key it was given has arrived, also one that an earlier load is reading', () => Effect.gen(function*() {
		const numbers = cache<number, number>(yield* Effect.scope);
		const arrive = yield* Deferred.make<void>();
		const slow = yield* Effect.forkChild(numbers.load([1], () => Effect.as(Deferred.await(arrive), (key: number) => key * 2)), { startImmediately: true });
		const waiting = yield* Effect.forkChild(numbers.load([1, 2], () => Effect.succeed((key: number) => key * 2)), { startImmediately: true });
		yield* Effect.yieldNow;
		expect(waiting.pollUnsafe()).toBeUndefined();
		expect([numbers.get(2), numbers.get(1)]).toEqual([4, undefined]);
		yield* Deferred.succeed(arrive, undefined);
		yield* Fiber.join(slow);
		yield* Fiber.join(waiting);
		expect(numbers.get(1)).toBe(2);
	}));

	it.effect('releases every key in a rejected batch after sharing the rejection', () => Effect.gen(function*() {
		const numbers = cache<number, number>(yield* Effect.scope);
		const failure = new Error('batch failed');
		const asked: number[][] = [];
		const fail = yield* Deferred.make<void>();
		const first = yield* Effect.forkChild(numbers.load([1, 2], () => Effect.andThen(Deferred.await(fail), Effect.die(failure))), { startImmediately: true });
		const second = yield* Effect.forkChild(numbers.load([2], doubled(asked)), { startImmediately: true });
		yield* Deferred.succeed(fail, undefined);
		for (const exit of [yield* Fiber.await(first), yield* Fiber.await(second)]) {
			expect(Exit.isFailure(exit) && Cause.squash(exit.cause) === failure).toBe(true);
		}
		yield* numbers.load([1, 2], doubled(asked));
		expect(asked).toEqual([[1, 2]]);
		expect([numbers.get(1), numbers.get(2)]).toEqual([2, 4]);
	}));

	it.effect('reads again a key its read brought no value for, and not the keys that arrived with it', () => Effect.gen(function*() {
		const asked: number[][] = [];
		const numbers = cache<number, number>(yield* Effect.scope);
		const onlyEven = (missing: number[]) => Effect.sync(() => {
			asked.push(missing);
			return (key: number) => (key % 2 ? undefined : key * 2);
		});
		yield* numbers.load([1, 2], onlyEven);
		expect([numbers.get(1), numbers.get(2)]).toEqual([undefined, 4]);
		yield* numbers.load([1, 2], doubled(asked));
		expect([numbers.get(1), asked]).toEqual([2, [[1, 2], [1]]]);
	}));
});
