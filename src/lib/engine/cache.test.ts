import { describe, expect, it } from 'vitest';
import { cache } from './testing.ts';

describe('the cache', () => {
	const doubled = (asked: number[][]) => async (missing: number[]) => (asked.push(missing), (key: number) => key * 2);

	it('reads each key once, however many ask and whatever else they ask for with it', async () => {
		const asked: number[][] = [];
		const numbers = cache<number, number>();
		const first = numbers.load([1, 2, 2], doubled(asked));
		const second = numbers.load([2, 3], doubled(asked));
		expect(numbers.get(2)).toBeUndefined();
		await second;
		expect([numbers.get(2), numbers.get(3)]).toEqual([4, 6]);
		await first;
		await numbers.load([3, 1], doubled(asked));
		expect(asked).toEqual([[1, 2], [3]]);
	});

	it('settles a load only when every key it was given has arrived, also one that an earlier load is reading', async () => {
		const numbers = cache<number, number>();
		let arrive = () => {};
		const slow = numbers.load([1], () => new Promise((resolve) => (arrive = () => resolve((key) => key * 2))));
		let settled = false;
		const waiting = numbers.load([1, 2], async () => (key) => key * 2).then(() => (settled = true));
		await Promise.resolve();
		await Promise.resolve();
		expect([settled, numbers.get(2), numbers.get(1)]).toEqual([false, 4, undefined]);
		arrive();
		await Promise.all([slow, waiting]);
		expect([settled, numbers.get(1)]).toEqual([true, 2]);
	});

	it('releases every key in a rejected batch after sharing the rejection', async () => {
		const numbers = cache<number, number>();
		const failure = new Error('batch failed');
		const asked: number[][] = [];
		const first = numbers.load([1, 2], async () => { throw failure; });
		const second = numbers.load([2], doubled(asked));
		await Promise.all([expect(first).rejects.toBe(failure), expect(second).rejects.toBe(failure)]);
		await numbers.load([1, 2], doubled(asked));
		expect(asked).toEqual([[1, 2]]);
		expect([numbers.get(1), numbers.get(2)]).toEqual([2, 4]);
	});

	it('reads again a key its read brought no value for, and not the keys that arrived with it', async () => {
		const asked: number[][] = [];
		const numbers = cache<number, number>();
		const onlyEven = async (missing: number[]) => (asked.push(missing), (key: number) => (key % 2 ? undefined : key * 2));
		await numbers.load([1, 2], onlyEven);
		expect([numbers.get(1), numbers.get(2)]).toEqual([undefined, 4]);
		await numbers.load([1, 2], doubled(asked));
		expect([numbers.get(1), asked]).toEqual([2, [[1, 2], [1]]]);
	});
});
