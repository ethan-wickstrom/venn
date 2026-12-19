import { expect, it } from 'vitest';
import { decodeNotices, decodePackage } from './runtime-notices.ts';

const manifest = { name: 'vite', version: '8.4.4', license: 'MIT' };
const notice = { name: 'vite', version: '8.4.4', identifier: 'MIT', text: 'License text' };

it('accepts a complete notice and reads the relevant package metadata', () => {
	expect(decodeNotices(JSON.stringify([notice]))).toEqual([notice]);
	expect(decodePackage(JSON.stringify({ ...manifest, private: true }))).toEqual(manifest);
});

it.for([undefined, null, false, 1, {}, [], '', ' \n'])('rejects invalid or missing license fields: %j', value => {
	for (const key of Object.keys(manifest)) {
		expect(() => decodePackage(JSON.stringify({ ...manifest, [key]: value }))).toThrow();
	}
	for (const key of Object.keys(notice)) {
		expect(() => decodeNotices(JSON.stringify([notice, { ...notice, [key]: value }]))).toThrow();
	}
});

it.each(['[', 'null', '{}', '[]', '[null]'])('rejects a malformed or empty report: %s', json => {
	expect(() => decodeNotices(json)).toThrow();
});
