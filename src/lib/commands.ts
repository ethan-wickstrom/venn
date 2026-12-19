import * as Match from 'effect/Match';
import type { Answer, Command, ItemId, ListKey, Question } from './contract.ts';

/** The named things, in the order they were first named. */
export function namedIn(commands: readonly Command[]): ItemId[] {
	const ids: ItemId[] = [];
	for (const command of commands) {
		Match.value(command).pipe(
			Match.tag('name', (command) => {
				if (!ids.includes(command.id)) ids.push(command.id);
			}),
			Match.tag('unname', (command) => {
				if (ids.includes(command.id)) ids.splice(ids.indexOf(command.id), 1);
			}),
			Match.tag('answer', 'rule', 'pick', 'missing', 'drop', 'column', 'uncolumn', () => {}),
			Match.exhaustive
		);
	}
	return ids;
}

export function subjectOf(command: Command): ItemId | ListKey | null {
	return Match.value(command).pipe(
		Match.tag('name', 'unname', 'missing', 'drop', (command) => command.id),
		Match.tag('answer', (command) => command.thing),
		Match.tag('rule', 'pick', (command) => command.list),
		Match.tag('column', 'uncolumn', () => null),
		Match.exhaustive
	);
}

export type PastCommand = Extract<Command, { _tag: 'answer' | 'rule' | 'pick' | 'missing' | 'drop' }>;

export interface Past {
	at: number;
	command: PastCommand;
	label: string;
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
		Match.tag('answer', (command) => labels[command.thing] ?? command.thing),
		Match.tag('rule', 'pick', (command) => labels[command.list] ?? 'that list'),
		Match.tag('missing', 'drop', (command) => labels[command.id] ?? command.id),
		Match.exhaustive
	);
}

export const pastOf = (commands: readonly Command[], labels: Readonly<Record<string, string>>): Past[] =>
	commands.flatMap((command, at) => (isPast(command) ? [{ at, command, label: pastLabel(command, labels) }] : []));

export const askedIn = (commands: readonly Command[]): number =>
	commands.filter((command) => command._tag === 'answer' || command._tag === 'rule').length;

export function answerTo(question: Question, value: Answer): Command | null {
	return Match.value(question).pipe(
		Match.withReturnType<Command | null>(),
		Match.tag('thing', (question) => {
			return { _tag: 'answer', thing: question.thing.id, value };
		}),
		Match.tag('rule', (question) => {
			return { _tag: 'rule', list: question.list, value };
		}),
		Match.tag('closing', (question) => {
			if (value === 'yes') return { _tag: 'pick', list: question.list };
			return value === 'no' ? { _tag: 'rule', list: question.list, value: 'no' } : null;
		}),
		Match.exhaustive
	);
}

export const naming = (id: ItemId, cells: string[]): Command => (cells.length > 0 ? { _tag: 'name', id, cells } : { _tag: 'name', id });

export const confirmed = (commands: readonly Command[], thing: ItemId): Command[] => [
	...commands.filter((command) => !(command._tag === 'answer' && command.thing === thing)),
	{ _tag: 'answer', thing, value: 'yes' }
];

export const detailed = (commands: readonly Command[], id: ItemId, text: string): Command[] =>
	commands.map((command) => (command._tag === 'name' && command.id === id ? { ...command, cells: [...(command.cells ?? []), text] } : command));

export const undropped = (commands: readonly Command[], id: ItemId): Command[] =>
	commands.filter((command) => !(command._tag === 'drop' && command.id === id));

export function revised(commands: readonly Command[], at: number, value: Answer | null): Command[] | null {
	const command = commands[at];
	if (!command) return null;
	if (value === null) return commands.filter((_, index) => index !== at);
	if (command._tag !== 'answer' && command._tag !== 'rule') return null;
	return commands.map((other, index) => (index === at ? { ...command, value } : other));
}
