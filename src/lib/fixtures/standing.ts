import * as Arr from 'effect/Array';
import * as Fn from 'effect/Function';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import type { ItemId } from '../contract.ts';
import type { Example, RecordedList, RecordedState, RecordedThing } from './examples.ts';
import type { Folded } from './fold.ts';

const CODE: Readonly<Record<'yes' | 'no', 'y' | 'n'>> = { yes: 'y', no: 'n' };

/** Where the person's answers lead through the recorded states, and the answers that were not the recorded question. */
export interface Walk {
	readonly path: string;
	readonly state: RecordedState;
	readonly unsure: boolean;
	readonly confirmed: ReadonlyArray<ItemId>;
	readonly denied: ReadonlyArray<ItemId>;
}

const walk = (example: Example, answers: Folded['answers']): Walk =>
	Arr.reduce(answers, { path: '', state: example.states[''], unsure: false, confirmed: [], denied: [] }, (at: Walk, answer): Walk => {
		if (at.state.ask !== answer.thing) {
			if (answer.value === 'yes') return { ...at, confirmed: [...at.confirmed, answer.thing] };
			return answer.value === 'no' ? { ...at, denied: [...at.denied, answer.thing] } : at;
		}
		if (answer.value === 'unsure') return { ...at, unsure: true };
		const path = at.path + CODE[answer.value];
		const next = example.states[path];
		return next === undefined ? at : { ...at, path, state: next, unsure: false };
	});

/** Everything a View is computed from, once the named things share an example and a candidate list is left. */
export interface Standing {
	readonly example: Example;
	readonly folded: Folded;
	readonly named: Arr.NonEmptyReadonlyArray<RecordedThing>;
	readonly walked: Walk;
	/** The candidate lists left, the one the person picked or ruled in first. */
	readonly ordered: Arr.NonEmptyReadonlyArray<RecordedList>;
	readonly top: RecordedList;
	readonly lead: Option.Option<RecordedList>;
	/** Whether a pick, a rule or an exclusion moved the lists away from the recorded order. */
	readonly moved: boolean;
	/** Total belief across the remaining recorded lists (1 if zero), used to normalize `other`. */
	readonly kept: number;
	/** Where a list sits in the recorded state, which is how its rows name it. */
	readonly indexOf: (list: RecordedList) => number;
	readonly membersOf: (list: RecordedList) => ReadonlyArray<ItemId>;
	/** How many of a list's members the table can show. */
	readonly loadedOf: (list: RecordedList) => number;
	/** The site's belief in a list, after a pick or a rule moved one list to the front or excluded others. */
	readonly chanceOf: (list: RecordedList) => number;
}

const standing = (example: Example, folded: Folded, named: Arr.NonEmptyReadonlyArray<RecordedThing>, walked: Walk): Result.Result<Standing, Walk> => {
	const left = Fn.pipe(walked.state.lists, Arr.filter((list) => !folded.excluded.includes(list.key)));
	const key = folded.picked ?? folded.forced;
	const lead = key === null ? Option.none() : Fn.pipe(left, Arr.findFirst((list) => list.key === key));
	const ordered = Option.match(lead, { onNone: () => left, onSome: (first) => [first, ...Fn.pipe(left, Arr.filter((list) => list !== first))] });
	if (!Arr.isReadonlyArrayNonEmpty(ordered)) return Result.fail(walked);
	const total = Arr.reduce(left, 0, (sum, list) => sum + list.chance);
	const kept = total === 0 ? 1 : total;
	const moved = Option.isSome(lead) || left.length !== walked.state.lists.length;
	const indexOf = (list: RecordedList): number => walked.state.lists.indexOf(list);
	const membersOf = (list: RecordedList): ReadonlyArray<ItemId> => Fn.pipe(
		walked.state.rows,
		Arr.filter((row) => row.in.includes(indexOf(list))),
		Arr.map((row) => row.id)
	);
	const leadChance = folded.picked === null ? 0.96 : 1;
	const chanceOf = (list: RecordedList): number => Option.match(lead, {
		onNone: () => (moved ? list.chance / (kept + walked.state.other) : list.chance),
		onSome: (first) => {
			if (list === first) return leadChance;
			const rest = 1 - first.chance;
			return ((1 - leadChance) * list.chance) / (rest === 0 ? 1 : rest);
		}
	});
	return Result.succeed({
		example, folded, named, walked, ordered, top: Arr.headNonEmpty(ordered), lead, moved, kept,
		indexOf, membersOf, loadedOf: (list) => (list.whole ? list.size : membersOf(list).length), chanceOf
	});
};

/** How the recorded states stand after the person's answers: a standing to build a View from, or a walk that left no list. */
export const standingOf: {
	(folded: Folded, named: Arr.NonEmptyReadonlyArray<RecordedThing>): (example: Example) => Result.Result<Standing, Walk>;
	(example: Example, folded: Folded, named: Arr.NonEmptyReadonlyArray<RecordedThing>): Result.Result<Standing, Walk>;
} = Fn.dual(3, (example: Example, folded: Folded, named: Arr.NonEmptyReadonlyArray<RecordedThing>): Result.Result<Standing, Walk> =>
	standing(example, folded, named, walk(example, folded.answers)));
