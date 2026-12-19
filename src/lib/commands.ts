import type { Answer, Command, ItemId, ListKey, Question } from './contract.ts';

/** The named things, in the order they were first named. */
export function namedIn(commands: readonly Command[]): ItemId[] {
	const ids: ItemId[] = [];
	for (const command of commands) {
		switch (command.t) {
			case 'name':
				if (!ids.includes(command.id)) ids.push(command.id);
				break;
			case 'unname':
				if (ids.includes(command.id)) ids.splice(ids.indexOf(command.id), 1);
				break;
			case 'answer':
			case 'rule':
			case 'pick':
			case 'missing':
			case 'drop':
			case 'column':
			case 'uncolumn':
				break;
			default:
				command satisfies never;
		}
	}
	return ids;
}

export function subjectOf(command: Command): ItemId | ListKey | null {
	switch (command.t) {
		case 'name':
		case 'unname':
		case 'missing':
		case 'drop':
			return command.id;
		case 'answer':
			return command.thing;
		case 'rule':
		case 'pick':
			return command.list;
		case 'column':
		case 'uncolumn':
			return null;
	}
}

export type PastCommand = Extract<Command, { t: 'answer' | 'rule' | 'pick' | 'missing' | 'drop' }>;

export interface Past {
	at: number;
	command: PastCommand;
	label: string;
}

function isPast(command: Command): command is PastCommand {
	switch (command.t) {
		case 'answer':
		case 'rule':
		case 'pick':
		case 'missing':
		case 'drop':
			return true;
		case 'name':
		case 'unname':
		case 'column':
		case 'uncolumn':
			return false;
	}
}

function pastLabel(command: PastCommand, labels: Readonly<Record<string, string>>): string {
	switch (command.t) {
		case 'answer':
			return labels[command.thing] ?? command.thing;
		case 'rule':
		case 'pick':
			return labels[command.list] ?? 'that list';
		case 'missing':
		case 'drop':
			return labels[command.id] ?? command.id;
	}
}

export const pastOf = (commands: readonly Command[], labels: Readonly<Record<string, string>>): Past[] =>
	commands.flatMap((command, at) => (isPast(command) ? [{ at, command, label: pastLabel(command, labels) }] : []));

export const askedIn = (commands: readonly Command[]): number =>
	commands.filter((command) => command.t === 'answer' || command.t === 'rule').length;

export function answerTo(question: Question, value: Answer): Command | null {
	switch (question.kind) {
		case 'thing':
			return { t: 'answer', thing: question.thing.id, value };
		case 'rule':
			return { t: 'rule', list: question.list, value };
		case 'closing':
			if (value === 'yes') return { t: 'pick', list: question.list };
			return value === 'no' ? { t: 'rule', list: question.list, value: 'no' } : null;
	}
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
