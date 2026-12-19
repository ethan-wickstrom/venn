import * as Match from 'effect/Match';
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

const pack = (...fields: string[]): string => fields.map((field) => encodeURIComponent(field)).join(':');

function encodeCommand(command: Command): string {
	return Match.value(command).pipe(
		Match.discriminator('t')('name', (command) => pack('n', command.id, ...(command.cells ?? []))),
		Match.discriminator('t')('unname', (command) => pack('u', command.id)),
		Match.discriminator('t')('answer', (command) => pack('a', command.thing, ANSWER_CODE[command.value])),
		Match.discriminator('t')('rule', (command) => pack('r', command.list, ANSWER_CODE[command.value])),
		Match.discriminator('t')('pick', (command) => pack('p', command.list)),
		Match.discriminator('t')('missing', (command) => pack('m', command.id)),
		Match.discriminator('t')('drop', (command) => pack('d', command.id)),
		Match.discriminator('t')('column', (command) => pack('c', command.property)),
		Match.discriminator('t')('uncolumn', (command) => pack('x', command.property)),
		Match.exhaustive
	);
}

const isItem = (text: string | undefined): text is ItemId => text !== undefined && /^Q[1-9]\d*$/.test(text);
const isProperty = (text: string | undefined): text is PropertyId =>
	text !== undefined && /^P[1-9]\d*$/.test(text);

function decodeCommand(text: string): Command | Error {
	let fields: string[];
	try {
		fields = text.split(':').map((field) => decodeURIComponent(field));
	} catch {
		return new Error(`The command "${text}" is not valid text.`);
	}
	const [code, first, second, ...rest] = fields;
	const bad = new Error(`The command "${text}" is not one I know.`);
	return Match.value(code).pipe(
		Match.withReturnType<Command | Error>(),
		Match.when('n', () => {
			if (!isItem(first)) return bad;
			const cells = second === undefined ? [] : [second, ...rest];
			return cells.length > 0 ? { t: 'name', id: first, cells } : { t: 'name', id: first };
		}),
		Match.when('u', () => isItem(first) ? { t: 'unname', id: first } : bad),
		Match.when('a', () => {
			const value = ANSWER[second ?? ''];
			return isItem(first) && value ? { t: 'answer', thing: first, value } : bad;
		}),
		Match.when('r', () => {
			const value = ANSWER[second ?? ''];
			return first && value ? { t: 'rule', list: first as ListKey, value } : bad;
		}),
		Match.when('p', () => first ? { t: 'pick', list: first as ListKey } : bad),
		Match.when('m', () => isItem(first) ? { t: 'missing', id: first } : bad),
		Match.when('d', () => isItem(first) ? { t: 'drop', id: first } : bad),
		Match.when('c', () => isProperty(first) ? { t: 'column', property: first } : bad),
		Match.when('x', () => isProperty(first) ? { t: 'uncolumn', property: first } : bad),
		Match.when(Match.any, () => bad),
		Match.exhaustive
	);
}

export function encodeSession(session: Session): string {
	if (session.commands.length === 0) return '';
	const s = session.commands.map((command) => encodeCommand(command)).join(';');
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
