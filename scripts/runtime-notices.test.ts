import { expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Rec from 'effect/Record';
import * as S from 'effect/Schema';
import { decodeNotices, decodePackage } from './runtime-notices.ts';

const toJson = S.encodeEffect(S.fromJsonString(S.Unknown));
const manifest = { name: 'vite', version: '8.4.4', license: 'MIT' };
const notice = { name: 'vite', version: '8.4.4', identifier: 'MIT', text: 'License text' };

it.effect('accepts a complete notice and reads the relevant package metadata', () => Effect.gen(function* () {
	const report = yield* toJson([notice]);
	const pkg = yield* toJson({ ...manifest, private: true });
	const notices = yield* decodeNotices(report);
	const metadata = yield* decodePackage(pkg);
	expect(notices).toEqual([notice]);
	expect(metadata).toEqual(manifest);
}));

it.effect.each([undefined, null, false, 1, {}, [], '', ' \n'])('rejects invalid or missing license fields: %j', (value) => Effect.gen(function* () {
	for (const key of Rec.keys(manifest)) {
		const pkg = yield* toJson({ ...manifest, [key]: value });
		const error = yield* Effect.flip(decodePackage(pkg));
		expect(error._tag).toBe('SchemaError');
	}
	for (const key of Rec.keys(notice)) {
		const report = yield* toJson([notice, { ...notice, [key]: value }]);
		const error = yield* Effect.flip(decodeNotices(report));
		expect(error._tag).toBe('SchemaError');
	}
}));

it.effect.each(['[', 'null', '{}', '[]', '[null]'])('rejects a malformed or empty report: %s', (json) => Effect.gen(function* () {
	const error = yield* Effect.flip(decodeNotices(json));
	expect(error._tag).toBe('SchemaError');
}));
