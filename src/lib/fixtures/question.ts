import * as Arr from 'effect/Array';
import * as Fn from 'effect/Function';
import * as Option from 'effect/Option';
import type { Answer, ItemId, Outcome, Question, Row } from '../contract.ts';
import { phrase } from '../words.ts';
import { asThing, things, type RecordedList, type RecordedState, type RecordedThing } from './examples.ts';
import type { Standing } from './standing.ts';

/** The table's rows, and the ids of those it keeps. */
export interface Shown {
	readonly rows: ReadonlyArray<Row>;
	readonly ids: ReadonlyArray<ItemId>;
}

/** How many of `after`'s ids would join the table, and how many of its ids would leave. */
const shift = (ids: ReadonlyArray<ItemId>, after: ReadonlyArray<ItemId>): Pick<Outcome, 'rowsIn' | 'rowsOut'> => ({
	rowsIn: Fn.pipe(after, Arr.filter((id) => !ids.includes(id))).length,
	rowsOut: Fn.pipe(ids, Arr.filter((id) => !after.includes(id))).length
});

/** An answer that moves to no recorded state keeps the current guess. */
const staying = ({ top, chanceOf }: Standing): Outcome =>
	({ guess: top.key, guessTitle: top.title, guessSize: top.size, chance: chanceOf(top), rowsIn: 0, rowsOut: 0, done: false });

/** What an answer leads to: the recorded state it moves to, or the current guess when it moves nowhere recorded. */
const outcomeAt = (standing: Standing, { ids }: Shown, target: RecordedState | undefined): Outcome => Fn.pipe(
	Option.fromNullishOr(target),
	Option.flatMap((state) => Option.map(Arr.head(state.lists), (next) => ({ state, next }))),
	Option.match({
		onNone: () => staying(standing),
		onSome: ({ state, next }) => ({
			guess: next.key, guessTitle: next.title, guessSize: next.size, chance: next.chance,
			...shift(ids, Arr.dedupe(Fn.pipe(state.rows, Arr.map((row) => row.id)))),
			done: state.ask === null
		})
	})
);

/** What accepting or refusing a list's rule leads to. Refusing the last list empties the whole table. */
const memberOutcome = (standing: Standing, { ids, rows }: Shown, list: RecordedList | undefined, chance: number): Outcome => {
	if (list === undefined) return { guess: null, guessTitle: '', guessSize: 0, chance: 0, rowsIn: 0, rowsOut: rows.length, done: true };
	return { guess: list.key, guessTitle: list.title, guessSize: list.size, chance, ...shift(ids, Arr.dedupe(standing.membersOf(list))), done: true };
};

/** The question about a recorded thing, with why its answer matters. */
const thingQuestion = (standing: Standing, shown: Shown, asked: RecordedThing): Question => {
	const { example, ordered, walked, indexOf } = standing;
	const row = Fn.pipe(walked.state.rows, Arr.findFirst((entry) => entry.id === asked.id));
	const holds = (list: RecordedList): boolean => Option.exists(row, (found) => found.in.includes(indexOf(list)));
	const why = Option.match(
		Option.all([Fn.pipe(ordered, Arr.findFirst((list) => holds(list))), Fn.pipe(ordered, Arr.findFirst((list) => !holds(list)))]),
		{
			onNone: () => 'It is the best known thing I am unsure of.',
			onSome: ([held, lacked]) => `Your answer tells ${phrase(held.title)} apart from ${phrase(lacked.title)}.`
		}
	);
	return {
		_tag: 'thing',
		thing: asThing(asked),
		why,
		outcomes: {
			yes: outcomeAt(standing, shown, example.states[`${walked.path}y`]),
			no: outcomeAt(standing, shown, example.states[`${walked.path}n`]),
			unsure: staying(standing)
		}
	};
};

/** The question the recording asks next, or null once the person picked a list. */
export const questionOf: {
	(shown: Shown): (standing: Standing) => Question | null;
	(standing: Standing, shown: Shown): Question | null;
} = Fn.dual(2, (standing: Standing, shown: Shown): Question | null => {
	const { folded, moved, walked, ordered, top } = standing;
	if (folded.picked !== null) return null;
	const asked = Fn.pipe(Option.fromNullishOr(walked.state.ask), Option.flatMap((id) => Option.fromNullishOr(things.get(id))));
	if (moved || Option.isNone(asked)) return { _tag: 'closing', list: top.key, text: 'Is this your whole list?' };
	if (!walked.unsure) return thingQuestion(standing, shown, asked.value.thing);
	const outcomes: Record<Answer, Outcome> = {
		yes: memberOutcome(standing, shown, top, 0.96),
		no: memberOutcome(standing, shown, ordered[1], 0.8),
		unsure: staying(standing)
	};
	return { _tag: 'rule', list: top.key, text: `Is your list “${top.title}”?`, outcomes };
});
