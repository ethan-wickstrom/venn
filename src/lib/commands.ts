import * as Arr from 'effect/Array';
import * as Function from 'effect/Function';
import * as Match from 'effect/Match';
import type { Answer, Command, ItemId, ListKey, Question } from './contract.ts';

/** The named things, in the order they were first named. */
export const namedIn = (commands: ReadonlyArray<Command>): Array<ItemId> =>
	Function.pipe(
		commands,
		Arr.reduce(Arr.empty<ItemId>(), (ids, command) =>
			Match.value(command).pipe(
				Match.tag('name', ({ id }) => (Arr.contains(ids, id) ? ids : Arr.append(ids, id))),
				Match.tag('unname', ({ id }) => Function.pipe(ids, Arr.filter((named) => named !== id))),
				Match.tag('answer', 'rule', 'pick', 'missing', 'drop', 'column', 'uncolumn', () => ids),
				Match.exhaustive
			)
		)
	);

export function subjectOf(command: Command): ListKey | null {
	return Match.value(command).pipe(
		Match.tag('name', 'unname', 'missing', 'drop', ({ id }) => id),
		Match.tag('answer', ({ thing }) => thing),
		Match.tag('rule', 'pick', ({ list }) => list),
		Match.tag('column', 'uncolumn', () => null),
		Match.exhaustive
	);
}

export type PastCommand = Extract<Command, { _tag: 'answer' | 'rule' | 'pick' | 'missing' | 'drop' }>;

export interface Past {
	readonly at: number;
	readonly command: PastCommand;
	readonly label: string;
}

function isPast(command: Command): command is PastCommand {
	return Match.value(command).pipe(
		Match.tag('answer', 'rule', 'pick', 'missing', 'drop', () => true),
		Match.tag('name', 'unname', 'column', 'uncolumn', () => false),
		Match.exhaustive
	);
}

function pastLabel(command: PastCommand, labels: Readonly<Record<string, string>>): string {
	return Match.value(command).pipe(
		Match.tag('answer', ({ thing }) => labels[thing] ?? thing),
		Match.tag('rule', 'pick', ({ list }) => labels[list] ?? 'that list'),
		Match.tag('missing', 'drop', ({ id }) => labels[id] ?? id),
		Match.exhaustive
	);
}

/** The answers and picks so far, each with where it stands in the session and how the page names it. */
export const pastOf: {
	(labels: Readonly<Record<string, string>>): (commands: ReadonlyArray<Command>) => Array<Past>;
	(commands: ReadonlyArray<Command>, labels: Readonly<Record<string, string>>): Array<Past>;
} = Function.dual(2, (commands: ReadonlyArray<Command>, labels: Readonly<Record<string, string>>): Array<Past> =>
	Function.pipe(
		commands,
		Arr.flatMap((command, at) => (isPast(command) ? [{ at, command, label: pastLabel(command, labels) }] : []))
	)
);

export const askedIn = (commands: ReadonlyArray<Command>): number =>
	Function.pipe(
		commands,
		Arr.filter((command) => command._tag === 'answer' || command._tag === 'rule')
	).length;

/** The command an answer to this question gives, or null when the answer leaves the session as it is. */
export const answerTo: {
	(value: Answer): (question: Question) => Command | null;
	(question: Question, value: Answer): Command | null;
} = Function.dual(2, (question: Question, value: Answer): Command | null =>
	Match.value(question).pipe(
		Match.withReturnType<Command | null>(),
		Match.tag('thing', ({ thing }) => ({ _tag: 'answer', thing: thing.id, value })),
		Match.tag('rule', ({ list }) => ({ _tag: 'rule', list, value })),
		Match.tag('closing', ({ list }) => {
			if (value === 'yes') return { _tag: 'pick', list };
			return value === 'no' ? { _tag: 'rule', list, value: 'no' } : null;
		}),
		Match.exhaustive
	)
);

/** The command for naming a thing, with the details typed beside it when there are any. */
export const naming: {
	(cells: ReadonlyArray<string>): (id: ItemId) => Command;
	(id: ItemId, cells: ReadonlyArray<string>): Command;
} = Function.dual(2, (id: ItemId, cells: ReadonlyArray<string>): Command =>
	Arr.isReadonlyArrayNonEmpty(cells) ? { _tag: 'name', id, cells: [...cells] } : { _tag: 'name', id }
);

/** The session with this thing answered yes, replacing any earlier answer about it. */
export const confirmed: {
	(thing: ItemId): (commands: ReadonlyArray<Command>) => Array<Command>;
	(commands: ReadonlyArray<Command>, thing: ItemId): Array<Command>;
} = Function.dual(2, (commands: ReadonlyArray<Command>, thing: ItemId): Array<Command> =>
	Function.pipe(
		commands,
		Arr.filter((command) => !(command._tag === 'answer' && command.thing === thing)),
		Arr.append<Command>({ _tag: 'answer', thing, value: 'yes' })
	)
);

/** The session with one more detail typed beside a named thing. */
export const detailed: {
	(id: ItemId, text: string): (commands: ReadonlyArray<Command>) => Array<Command>;
	(commands: ReadonlyArray<Command>, id: ItemId, text: string): Array<Command>;
} = Function.dual(3, (commands: ReadonlyArray<Command>, id: ItemId, text: string): Array<Command> =>
	Function.pipe(
		commands,
		Arr.map((command): Command => (command._tag === 'name' && command.id === id ? { ...command, cells: [...(command.cells ?? []), text] } : command))
	)
);

/** The session without the person's removal of this row. */
export const undropped: {
	(id: ItemId): (commands: ReadonlyArray<Command>) => Array<Command>;
	(commands: ReadonlyArray<Command>, id: ItemId): Array<Command>;
} = Function.dual(2, (commands: ReadonlyArray<Command>, id: ItemId): Array<Command> =>
	Function.pipe(
		commands,
		Arr.filter((command) => !(command._tag === 'drop' && command.id === id))
	)
);

/**
 * The session with the answer at `at` changed to `value`, or removed when `value` is null. Null when nothing stands
 * at `at`, or when a value is given for a command that is not an answer.
 */
export const revised: {
	(at: number, value: Answer | null): (commands: ReadonlyArray<Command>) => Array<Command> | null;
	(commands: ReadonlyArray<Command>, at: number, value: Answer | null): Array<Command> | null;
} = Function.dual(3, (commands: ReadonlyArray<Command>, at: number, value: Answer | null): Array<Command> | null => {
	const command = commands[at];
	if (command === undefined) return null;
	if (value === null) return Function.pipe(commands, Arr.filter((_, index) => index !== at));
	if (command._tag !== 'answer' && command._tag !== 'rule') return null;
	return Function.pipe(
		commands,
		Arr.map((other, index): Command => (index === at ? { ...command, value } : other))
	);
});
