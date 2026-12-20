import * as Arr from 'effect/Array';
import * as Function from 'effect/Function';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Rec from 'effect/Record';
import * as Str from 'effect/String';
import { isItem, type Answer, type Command, type PropertyId, type View } from './contract.ts';

export interface Session {
	readonly commands: ReadonlyArray<Command>;
	readonly labels: Readonly<Record<string, string>>;
}

export type Opening =
	| ({ readonly _tag: 'session' } & Session)
	| ({ readonly _tag: 'scene'; readonly view: View } & Session)
	| { readonly _tag: 'unread' };

const ANSWER_CODE: Readonly<Record<Answer, string>> = { yes: 'y', no: 'n', unsure: 'u' };
const ANSWER: Readonly<Record<string, Answer>> = { y: 'yes', n: 'no', u: 'unsure' };

const pack = (...fields: ReadonlyArray<string>): string =>
	Function.pipe(
		fields,
		Arr.map((field) => encodeURIComponent(field)),
		Arr.join(':')
	);

function encodeCommand(command: Command): string {
	return Match.value(command).pipe(
		Match.tag('name', ({ id, cells }) => pack('n', id, ...(cells ?? []))),
		Match.tag('unname', ({ id }) => pack('u', id)),
		Match.tag('answer', ({ thing, value }) => pack('a', thing, ANSWER_CODE[value])),
		Match.tag('rule', ({ list, value }) => pack('r', list, ANSWER_CODE[value])),
		Match.tag('pick', ({ list }) => pack('p', list)),
		Match.tag('missing', ({ id }) => pack('m', id)),
		Match.tag('drop', ({ id }) => pack('d', id)),
		Match.tag('column', ({ property }) => pack('c', property)),
		Match.tag('uncolumn', ({ property }) => pack('x', property)),
		Match.exhaustive
	);
}

const isProperty = (text: string | undefined): text is PropertyId => text !== undefined && /^P[1-9]\d*$/u.test(text);

/** The answer a field's one-letter code stands for, only among the codes this address writes. */
const answerOf = (code: string | undefined): Option.Option<Answer> => Rec.get(ANSWER, code ?? '');

function decodeCommand(text: string): Command | Error {
	let fields: Array<string>;
	try {
		fields = Function.pipe(
			Str.split(text, ':'),
			Arr.map((field) => decodeURIComponent(field))
		);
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
			return cells.length > 0 ? { _tag: 'name', id: first, cells } : { _tag: 'name', id: first };
		}),
		Match.when('u', () => (isItem(first) ? { _tag: 'unname', id: first } : bad)),
		Match.when('a', () =>
			Option.match(answerOf(second), {
				onNone: () => bad,
				onSome: (value) => (isItem(first) ? { _tag: 'answer', thing: first, value } : bad)
			})
		),
		Match.when('r', () =>
			Option.match(answerOf(second), {
				onNone: () => bad,
				onSome: (value) => (first !== undefined && first !== '' ? { _tag: 'rule', list: first, value } : bad)
			})
		),
		Match.when('p', () => (first !== undefined && first !== '' ? { _tag: 'pick', list: first } : bad)),
		Match.when('m', () => (isItem(first) ? { _tag: 'missing', id: first } : bad)),
		Match.when('d', () => (isItem(first) ? { _tag: 'drop', id: first } : bad)),
		Match.when('c', () => (isProperty(first) ? { _tag: 'column', property: first } : bad)),
		Match.when('x', () => (isProperty(first) ? { _tag: 'uncolumn', property: first } : bad)),
		Match.when(Match.any, () => bad),
		Match.exhaustive
	);
}

export function encodeSession({ commands, labels }: { readonly commands: ReadonlyArray<Command>; readonly labels: Readonly<Record<string, string>> }): string {
	if (commands.length === 0) return '';
	const s = Function.pipe(
		commands,
		Arr.map((command) => encodeCommand(command)),
		Arr.join(';')
	);
	const used = Rec.toEntries(labels);
	return used.length === 0
		? `s=${s}`
		: `s=${s}&l=${Function.pipe(
				used,
				Arr.map(([key, label]) => pack(key, label)),
				Arr.join(';')
			)}`;
}

export function decodeSession(fragment: string): Session | Error {
	const commands: Array<Command> = [];
	const labels: Record<string, string> = {};
	for (const part of Str.split(fragment, '&')) {
		if (Str.startsWith(part, 's=')) {
			for (const text of Str.split(Str.slice(part, 2), ';')) {
				if (text === '') continue;
				const command = decodeCommand(text);
				if (command instanceof Error) return command;
				commands.push(command);
			}
		} else if (Str.startsWith(part, 'l=')) {
			for (const text of Str.split(Str.slice(part, 2), ';')) {
				/** Where the key ends; a field with no colon, or with an empty key, is skipped. */
				const at = Option.filter(Str.indexOf(text, ':'), (index) => index > 0);
				if (Option.isNone(at)) continue;
				try {
					labels[decodeURIComponent(Str.slice(text, 0, at.value))] = decodeURIComponent(Str.slice(text, at.value + 1));
				} catch {
					return new Error('A label in the address is not valid text.');
				}
			}
		}
	}
	return { commands, labels };
}

export function openingOf(fragment: string): Opening {
	const session = decodeSession(fragment);
	return session instanceof Error ? { _tag: 'unread' } : { _tag: 'session', ...session };
}

/** The decoded value of one `name=value` field of an address fragment, or null when it is absent or not valid text. */
export const fragmentParam: {
	(name: string): (fragment: string) => string | null;
	(fragment: string, name: string): string | null;
} = Function.dual(2, (fragment: string, name: string): string | null => {
	for (const part of Str.split(fragment, '&')) {
		if (Str.startsWith(part, `${name}=`)) {
			try {
				return decodeURIComponent(Str.slice(part, name.length + 1));
			} catch {
				return null;
			}
		}
	}
	return null;
});
