import * as Arr from 'effect/Array';
import * as Fn from 'effect/Function';
import * as Order from 'effect/Order';
import * as Str from 'effect/String';
import type { View } from '../contract.ts';
import type { Example, RecordedState, RecordedThing } from './examples.ts';

type Count = readonly [fact: string, count: number];

/** The facts the named things share: most shared first, then the facts that define a candidate list, then plain ones. */
export const sharedFacts: {
	(named: ReadonlyArray<RecordedThing>, state: RecordedState | null): (example: Example) => View['shared'];
	(example: Example, named: ReadonlyArray<RecordedThing>, state: RecordedState | null): View['shared'];
} = Fn.dual(3, (example: Example, named: ReadonlyArray<RecordedThing>, state: RecordedState | null): View['shared'] => {
	const defining = state === null ? [] : Fn.pipe(state.lists, Arr.flatMap((list) => list.facts));
	const counts = new Map<string, number>();
	for (const thing of named) for (const fact of thing.has) counts.set(fact, (counts.get(fact) ?? 0) + 1);
	const order = Order.combineAll<Count>([
		Order.flip(Order.mapInput(Order.Number, ([, count]: Count) => count)),
		Order.flip(Order.mapInput(Order.Boolean, ([fact]: Count) => defining.includes(fact))),
		Order.mapInput(Order.Boolean, ([fact]: Count) => Str.includes(fact, ': '))
	]);
	return Fn.pipe(
		[...counts],
		Arr.filter(([, count]) => named.length === 1 || count >= 2),
		Arr.sort(order),
		Arr.map(([fact, count]) => ({ label: example.shared[fact] ?? fact, count }))
	);
});
