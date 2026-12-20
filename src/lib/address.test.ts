import { describe, expect, it } from '@effect/vitest';
import * as Arr from 'effect/Array';
import * as Fn from 'effect/Function';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Rec from 'effect/Record';
import * as Result from 'effect/Result';
import * as S from 'effect/Schema';
import {
	AddressError,
	decodeCommand,
	decodeSession,
	encodeSession,
	fragmentParam,
	openingOf,
	type Session
} from './address.ts';
import type { Command } from './contract.ts';

const positiveInt = S.Int.check(S.isBetween({ minimum: 1, maximum: 999_999_999 }));
const itemIdSchema = S.TemplateLiteral(['Q', positiveInt]);
const propertyIdSchema = S.TemplateLiteral(['P', positiveInt]);
const answerSchema = S.Literals(['yes', 'no', 'unsure']);

const trickyPiece = S.Literals([
	':',
	';',
	'&',
	'=',
	'%',
	'%20',
	'%3A',
	'%E0%A4%A',
	' ',
	'\t',
	'\n',
	'/',
	'|',
	'"',
	"'",
	'__proto__',
	'constructor',
	'toString',
	'Ridley Scott; a: b',
	'日本語',
	'🎬',
	'café'
]);

const nonEmptyPartsSchema = S.Array(S.Union([S.NonEmptyString, trickyPiece])).check(S.isMinLength(1), S.isMaxLength(6));
const partsSchema = S.Array(S.Union([S.String, trickyPiece])).check(S.isMaxLength(6));
const joinParts = (parts: ReadonlyArray<string>): string => Arr.join(parts, '').toWellFormed();

const rawCommandSchema = S.Union([
	S.TaggedStruct('name', { id: itemIdSchema }),
	S.TaggedStruct('name-cells', { id: itemIdSchema, cells: S.Array(partsSchema).check(S.isMinLength(1), S.isMaxLength(5)) }),
	S.TaggedStruct('unname', { id: itemIdSchema }),
	S.TaggedStruct('answer', { thing: itemIdSchema, value: answerSchema }),
	S.TaggedStruct('rule', { list: nonEmptyPartsSchema, value: answerSchema }),
	S.TaggedStruct('pick', { list: nonEmptyPartsSchema }),
	S.TaggedStruct('missing', { id: itemIdSchema }),
	S.TaggedStruct('drop', { id: itemIdSchema }),
	S.TaggedStruct('column', { property: propertyIdSchema }),
	S.TaggedStruct('uncolumn', { property: propertyIdSchema })
]);

type RawCommand = typeof rawCommandSchema.Type;

const toCommand = (raw: RawCommand): Command =>
	Match.value(raw).pipe(
		Match.withReturnType<Command>(),
		Match.tag('name', ({ id }) => ({ _tag: 'name', id })),
		Match.tag('name-cells', ({ id, cells }) => ({ _tag: 'name', id, cells: Arr.map(cells, (parts) => joinParts(parts)) })),
		Match.tag('unname', ({ id }) => ({ _tag: 'unname', id })),
		Match.tag('answer', ({ thing, value }) => ({ _tag: 'answer', thing, value })),
		Match.tag('rule', ({ list, value }) => ({ _tag: 'rule', list: joinParts(list), value })),
		Match.tag('pick', ({ list }) => ({ _tag: 'pick', list: joinParts(list) })),
		Match.tag('missing', ({ id }) => ({ _tag: 'missing', id })),
		Match.tag('drop', ({ id }) => ({ _tag: 'drop', id })),
		Match.tag('column', ({ property }) => ({ _tag: 'column', property })),
		Match.tag('uncolumn', ({ property }) => ({ _tag: 'uncolumn', property })),
		Match.exhaustive
	);

const nonEmptyCommandsSchema = S.Array(rawCommandSchema).check(S.isMinLength(1), S.isMaxLength(12));
const rawLabelsSchema = S.Array(S.Tuple([nonEmptyPartsSchema, partsSchema])).check(S.isMaxLength(8));
const paramNameSchema = S.String.check(S.isPattern(/^[a-zA-Z][a-zA-Z0-9_-]{0,12}$/u));

const toLabels = (entries: ReadonlyArray<readonly [ReadonlyArray<string>, ReadonlyArray<string>]>): Readonly<Record<string, string>> =>
	Rec.fromEntries(Arr.map(entries, ([key, value]) => [joinParts(key), joinParts(value)] as const));

const isAddressError = S.is(AddressError);
const isValidDecodeResult = (decoded: Result.Result<Session, AddressError>): boolean =>
	Result.match(decoded, {
		onSuccess: () => true,
		onFailure: (error) => isAddressError(error)
	});
const hasSafeProtoOwnKey = (decoded: Result.Result<Session, AddressError>): boolean =>
	Result.match(decoded, {
		onFailure: () => false,
		onSuccess: (value) => Object.getPrototypeOf(value.labels) === Object.prototype && Rec.has(value.labels, '__proto__')
	});

describe('address encoding and decoding', () => {
	it.prop(
		'round-trips arbitrary non-empty command arrays and non-empty-key labels',
		{ commands: nonEmptyCommandsSchema, labels: rawLabelsSchema },
		({ commands, labels }) => {
			const session: Session = {
				commands: Arr.map(commands, (command) => toCommand(command)),
				labels: toLabels(labels)
			};
			const encoded = encodeSession(session);
			expect(decodeSession(encoded)).toEqual(Result.succeed(session));
			expect(openingOf(encoded)).toEqual({ _tag: 'session', ...session });
		},
		{ arbitrary: { runs: 200 } }
	);

	it.prop(
		'encodes an empty command list to an empty fragment regardless of labels',
		{ labels: rawLabelsSchema },
		({ labels }) => {
			expect(encodeSession({ commands: [], labels: toLabels(labels) })).toBe('');
			expect(decodeSession('')).toEqual(Result.succeed({ commands: [], labels: {} }));
		},
		{ arbitrary: { runs: 50 } }
	);

	it.prop(
		'normalizes name commands with empty cells to omit cells',
		{ id: itemIdSchema },
		({ id }) => {
			const encoded = encodeSession({ commands: [{ _tag: 'name', id, cells: [] }], labels: {} });
			expect(decodeSession(encoded)).toEqual(Result.succeed({ commands: [{ _tag: 'name', id }], labels: {} }));
		},
		{ arbitrary: { runs: 50 } }
	);

	it.prop(
		'round-trips arbitrary fragmentParam values without colliding with other fields',
		{ name: paramNameSchema, value: partsSchema, other: partsSchema },
		({ name, value, other }) => {
			const expected = joinParts(value);
			const fragment = `prefix_${name}=${encodeURIComponent(joinParts(other))}&${name}=${encodeURIComponent(expected)}&tail=1`;
			expect(fragmentParam(fragment, name)).toEqual(Option.some(expected));
			expect(Fn.pipe(fragment, fragmentParam(name))).toEqual(Option.some(expected));
		},
		{ arbitrary: { runs: 150 } }
	);

	it.prop(
		'never throws when decoding arbitrary fragment strings',
		{ fragment: partsSchema },
		({ fragment }) => {
			expect(isValidDecodeResult(decodeSession(Arr.join(fragment, '')))).toBe(true);
		},
		{ arbitrary: { runs: 150 } }
	);

	it('replaces lone surrogates instead of throwing URIError when encoding', () => {
		const encoded = encodeSession({ commands: [{ _tag: 'rule', list: '\uD800', value: 'no' }], labels: { '\uDC00': '\uD800' } });
		expect(decodeSession(encoded)).toEqual(
			Result.succeed({ commands: [{ _tag: 'rule', list: '\uFFFD', value: 'no' }], labels: { '\uFFFD': '\uFFFD' } })
		);
	});

	it('round-trips __proto__ label keys as own data properties without mutating prototypes', () => {
		const labels = Rec.fromEntries([['__proto__', 'prototype label']]);
		const session: Session = { commands: [{ _tag: 'unname', id: 'Q1' }], labels };
		const decoded = decodeSession(encodeSession(session));
		expect(decoded).toEqual(Result.succeed(session));
		expect(hasSafeProtoOwnKey(decoded)).toBe(true);
	});

	it('decodes an empty fragment as an empty session', () => {
		expect(decodeSession('')).toEqual(Result.succeed({ commands: [], labels: {} }));
		expect(openingOf('')).toEqual({ _tag: 'session', commands: [], labels: {} });
	});

	it.each([
		['malformed percent-encoding in command', 's=n:%E0%A4%A', true],
		['malformed percent-encoding in label key', 's=n:Q1&l=%E0%A4%A:value', true],
		['malformed percent-encoding in label value', 's=n:Q1&l=Q1:%E0%A4%A', true],
		['unknown command code', 's=z:Q1', false],
		['invalid item id Q0', 's=n:Q0', false],
		['invalid item id non-Q', 's=u:P1', false],
		['invalid item id in answer', 's=a:Q0:y', false],
		['invalid answer code in answer', 's=a:Q1:z', false],
		['missing answer code in answer', 's=a:Q1', false],
		['invalid answer code in rule', 's=r:list:x', false],
		['empty list key in rule', 's=r::y', false],
		['empty list key in pick', 's=p:', false],
		['invalid item id in missing', 's=m:Q0', false],
		['invalid item id in drop', 's=d:Gladiator', false],
		['invalid property id P0 in column', 's=c:P0', false],
		['invalid property id Q1 in uncolumn', 's=x:Q1', false]
	] as const)('rejects %s (%s) with AddressError and openingOf returns unread', (_, fragment, hasCause) => {
		const decoded = decodeSession(fragment);
		expect(Result.isFailure(decoded)).toBe(true);
		const failure = Result.getFailure(decoded);
		expect(Option.exists(failure, (error) => isAddressError(error))).toBe(true);
		expect(Option.exists(failure, (error) => (error.cause !== undefined) === hasCause)).toBe(true);
		expect(openingOf(fragment)).toEqual({ _tag: 'unread' });
	});

	it('decodes single commands directly and fails with AddressError on invalid ones', () => {
		expect(decodeCommand('n:Q42:1979:a%3Ab')).toEqual(Result.succeed({ _tag: 'name', id: 'Q42', cells: ['1979', 'a:b'] }));
		expect(decodeCommand('c:P57')).toEqual(Result.succeed({ _tag: 'column', property: 'P57' }));
		expect(Result.isFailure(decodeCommand(''))).toBe(true);
		expect(Result.isFailure(decodeCommand('z:Q1'))).toBe(true);
		expect(Result.isFailure(decodeCommand('n:%E0%A4%A'))).toBe(true);
	});

	it('returns Option.none for absent or malformed fragmentParam values and Option.some for valid ones', () => {
		expect(fragmentParam('s=n:Q1&fixture=asking', 'fixture')).toEqual(Option.some('asking'));
		expect(fragmentParam('fixture=', 'fixture')).toEqual(Option.some(''));
		expect(fragmentParam('fixture=hello%20world%3A%25', 'fixture')).toEqual(Option.some('hello world:%'));
		expect(fragmentParam('s=n:Q1', 'fixture')).toEqual(Option.none());
		expect(fragmentParam('', 'fixture')).toEqual(Option.none());
		expect(fragmentParam('fixture=%E0%A4%A', 'fixture')).toEqual(Option.none());
		expect(fragmentParam('myfixture=asking', 'fixture')).toEqual(Option.none());
	});
});
