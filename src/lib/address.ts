import type { Answer, Command, ItemId, ListKey, PropertyId, View } from './contract.ts';

export interface Session {
	commands: Command[];
	labels: Record<string, string>;
}

export type Opening =
	| ({ _tag: 'session' } & Session)
	| ({ _tag: 'scene'; view: View } & Session)
	| { _tag: 'unread' };

const ANSWER_CODE: Record<Answer, string> = { yes: 'y', no: 'n', unsure: 'u' };
const ANSWER: Record<string, Answer> = { y: 'yes', n: 'no', u: 'unsure' };

const pack = (...fields: string[]): string => fields.map(encodeURIComponent).join(':');

function encodeCommand(command: Command): string {
	switch (command.t) {
		case 'name':
			return pack('n', command.id, ...(command.cells ?? []));
		case 'unname':
			return pack('u', command.id);
		case 'answer':
			return pack('a', command.thing, ANSWER_CODE[command.value]);
		case 'rule':
			return pack('r', command.list, ANSWER_CODE[command.value]);
		case 'pick':
			return pack('p', command.list);
		case 'missing':
			return pack('m', command.id);
		case 'drop':
			return pack('d', command.id);
		case 'column':
			return pack('c', command.property);
		case 'uncolumn':
			return pack('x', command.property);
	}
}

const isItem = (text: string | undefined): text is ItemId => text !== undefined && /^Q[1-9]\d*$/.test(text);
const isProperty = (text: string | undefined): text is PropertyId =>
	text !== undefined && /^P[1-9]\d*$/.test(text);

function decodeCommand(text: string): Command | Error {
	let fields: string[];
	try {
		fields = text.split(':').map(decodeURIComponent);
	} catch {
		return new Error(`The command "${text}" is not valid text.`);
	}
	const [code, first, second, ...rest] = fields;
	const bad = new Error(`The command "${text}" is not one I know.`);
	switch (code) {
		case 'n': {
			if (!isItem(first)) return bad;
			const cells = second === undefined ? [] : [second, ...rest];
			return cells.length > 0 ? { t: 'name', id: first, cells } : { t: 'name', id: first };
		}
		case 'u':
			return isItem(first) ? { t: 'unname', id: first } : bad;
		case 'a': {
			const value = ANSWER[second ?? ''];
			return isItem(first) && value ? { t: 'answer', thing: first, value } : bad;
		}
		case 'r': {
			const value = ANSWER[second ?? ''];
			return first && value ? { t: 'rule', list: first as ListKey, value } : bad;
		}
		case 'p':
			return first ? { t: 'pick', list: first as ListKey } : bad;
		case 'm':
			return isItem(first) ? { t: 'missing', id: first } : bad;
		case 'd':
			return isItem(first) ? { t: 'drop', id: first } : bad;
		case 'c':
			return isProperty(first) ? { t: 'column', property: first } : bad;
		case 'x':
			return isProperty(first) ? { t: 'uncolumn', property: first } : bad;
		default:
			return bad;
	}
}

export function encodeSession(session: Session): string {
	if (session.commands.length === 0) return '';
	const s = session.commands.map(encodeCommand).join(';');
	const used = Object.entries(session.labels);
	return used.length === 0 ? `s=${s}` : `s=${s}&l=${used.map(([key, label]) => pack(key, label)).join(';')}`;
}

export function decodeSession(fragment: string): Session | Error {
	const session: Session = { commands: [], labels: {} };
	for (const part of fragment.split('&')) {
		if (part.startsWith('s=')) {
			for (const text of part.slice(2).split(';')) {
				if (text === '') continue;
				const command = decodeCommand(text);
				if (command instanceof Error) return command;
				session.commands.push(command);
			}
		} else if (part.startsWith('l=')) {
			for (const text of part.slice(2).split(';')) {
				const at = text.indexOf(':');
				if (at < 1) continue;
				try {
					session.labels[decodeURIComponent(text.slice(0, at))] = decodeURIComponent(text.slice(at + 1));
				} catch {
					return new Error('A label in the address is not valid text.');
				}
			}
		}
	}
	return session;
}

export function openingOf(fragment: string): Opening {
	const session = decodeSession(fragment);
	return session instanceof Error ? { _tag: 'unread' } : { _tag: 'session', ...session };
}

export function fragmentParam(fragment: string, name: string): string | null {
	for (const part of fragment.split('&')) {
		if (part.startsWith(`${name}=`)) {
			try {
				return decodeURIComponent(part.slice(name.length + 1));
			} catch {
				return null;
			}
		}
	}
	return null;
}
