import * as Match from 'effect/Match';
import type { Answer, Command, ItemId, ListKey, Question } from './contract.ts';

/** The named things, in the order they were first named. */
export function namedIn(commands: readonly Command[]): ItemId[] {
	const ids: ItemId[] = [];
	for (const command of commands) {
		Match.value(command).pipe(
			Match.discriminator('t')('name', (command) => {
				if (!ids.includes(command.id)) ids.push(command.id);
			}),
			Match.discriminator('t')('unname', (command) => {
				if (ids.includes(command.id)) ids.splice(ids.indexOf(command.id), 1);
			}),
			Match.discriminator('t')('answer', 'rule', 'pick', 'missing', 'drop', 'column', 'uncolumn', () => {}),
			Match.exhaustive
		);
	}
	return ids;
}

export function subjectOf(command: Command): ItemId | ListKey | null {
	return Match.value(command).pipe(
		Match.discriminator('t')('name', 'unname', 'missing', 'drop', (command) => command.id),
		Match.discriminator('t')('answer', (command) => command.thing),
		Match.discriminator('t')('rule', 'pick', (command) => command.list),
		Match.discriminator('t')('column', 'uncolumn', () => null),
		Match.exhaustive
	);
}

export type PastCommand = Extract<Command, { t: 'answer' | 'rule' | 'pick' | 'missing' | 'drop' }>;

export interface Past {
	at: number;
	command: PastCommand;
	label: string;
}

function isPast(command: Command): command is PastCommand {
	return Match.value(command).pipe(
		Match.discriminator('t')('answer', 'rule', 'pick', 'missing', 'drop', () => true),
		Match.discriminator('t')('name', 'unname', 'column', 'uncolumn', () => false),
		Match.exhaustive
	);
}

function pastLabel(command: PastCommand, labels: Readonly<Record<string, string>>): string {
	return Match.value(command).pipe(
		Match.discriminator('t')('answer', (command) => labels[command.thing] ?? command.thing),
		Match.discriminator('t')('rule', 'pick', (command) => labels[command.list] ?? 'that list'),
		Match.discriminator('t')('missing', 'drop', (command) => labels[command.id] ?? command.id),
		Match.exhaustive
	);
}

export const pastOf = (commands: readonly Command[], labels: Readonly<Record<string, string>>): Past[] =>
	commands.flatMap((command, at) => (isPast(command) ? [{ at, command, label: pastLabel(command, labels) }] : []));

export const askedIn = (commands: readonly Command[]): number =>
	commands.filter((command) => command.t === 'answer' || command.t === 'rule').length;

export function answerTo(question: Question, value: Answer): Command | null {
	return Match.value(question).pipe(
		Match.withReturnType<Command | null>(),
		Match.discriminator('kind')('thing', (question) => {
			return { t: 'answer', thing: question.thing.id, value };
		}),
		Match.discriminator('kind')('rule', (question) => {
			return { t: 'rule', list: question.list, value };
		}),
		Match.discriminator('kind')('closing', (question) => {
			if (value === 'yes') return { t: 'pick', list: question.list };
			return value === 'no' ? { t: 'rule', list: question.list, value: 'no' } : null;
		}),
		Match.exhaustive
	);
}

export const naming = (id: ItemId, cells: string[]): Command => (cells.length > 0 ? { t: 'name', id, cells } : { t: 'name', id });

export const confirmed = (commands: readonly Command[], thing: ItemId): Command[] => [
	...commands.filter((command) => !(command.t === 'answer' && command.thing === thing)),
	{ t: 'answer', thing, value: 'yes' }
];

export const detailed = (commands: readonly Command[], id: ItemId, text: string): Command[] =>
	commands.map((command) => (command.t === 'name' && command.id === id ? { ...command, cells: [...(command.cells ?? []), text] } : command));

export const undropped = (commands: readonly Command[], id: ItemId): Command[] =>
	commands.filter((command) => !(command.t === 'drop' && command.id === id));

export function revised(commands: readonly Command[], at: number, value: Answer | null): Command[] | null {
	const command = commands[at];
	if (!command) return null;
	if (value === null) return commands.filter((_, index) => index !== at);
	if (command.t !== 'answer' && command.t !== 'rule') return null;
	return commands.map((other, index) => (index === at ? { ...command, value } : other));
}
