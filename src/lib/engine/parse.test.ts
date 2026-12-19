import { describe, expect, it } from 'vitest';
import { bound, createClient, type Platform } from './net.ts';
import { dict, list, object, optional, text, written } from './parse.ts';

const wrong = (value: unknown) => (value instanceof Error ? value.message : value);

describe('parsing what the network sends', () => {
	const page = object({ title: text, pageprops: optional(object({ item: optional(text, null) }), { item: null }) });
	const answer = object({ query: object({ pages: list(page) }) });

	it('keeps the named fields, fills absent ones, and says where a value is wrong', () => {
		expect(answer({ batchcomplete: true, query: { pages: [{ title: 'Alien', ns: 0 }, { title: 'Io', pageprops: { item: 'Q3123', ns: 0 } }] } }))
			.toEqual({ query: { pages: [{ title: 'Alien', pageprops: { item: null } }, { title: 'Io', pageprops: { item: 'Q3123' } }] } });
		expect(wrong(answer({ query: { pages: [{ title: 'A' }, { title: 'B' }, { title: 7 }] } }))).toBe('query.pages[2].title is not text');
		expect(wrong(answer({ query: { pages: [{ title: 'A', pageprops: { item: 5 } }] } }))).toBe('query.pages[0].pageprops.item is not text');
	});

	it('takes null for absent, and a number in a `continue` as the text to send back', () => {
		expect(answer({ query: { pages: [{ title: 'Alien', pageprops: null }, { title: 'Io', pageprops: { item: null } }] } }))
			.toEqual({ query: { pages: [{ title: 'Alien', pageprops: { item: null } }, { title: 'Io', pageprops: { item: null } }] } });
		expect(dict(written)({ ppcontinue: 43127, continue: '||' })).toEqual({ ppcontinue: '43127', continue: '||' });
		expect(wrong(dict(written)({ ppcontinue: true }))).toBe('ppcontinue is not text');
	});

	it('passes rows that bind the needed variables and names the first one missing', () => {
		const rows = [{ x: 'Q1', l: 'one' }, { x: 'Q2', l: 'two', d: 'second' }];
		expect(bound(rows, ['x', 'l'])).toEqual(rows);
		expect(wrong(bound([{ x: 'Q1', l: 'one' }, { x: 'Q2' }, { l: 'three' }], ['x', 'l']))).toMatch(/\?l\b/);
	});
});

describe('the engine’s requests with answers that do not parse', () => {
	const ENDPOINTS = ['https://query.wikidata.org/sparql', 'https://qlever.dev/api/wikidata'];
	type Reply = { status: number; retryAfter?: string; json?: unknown } | Error;
	function scripted(reply: (url: string, nth: number) => Reply) {
		const asked: string[] = [];
		const waited: number[] = [];
		const platform: Platform = {
			fetch: (async (input: RequestInfo | URL) => {
				const url = String(input);
				asked.push(url);
				const answer = reply(url, asked.length - 1);
				if (answer instanceof Error) throw answer;
				return { ok: answer.status === 200, status: answer.status, headers: new Headers(answer.retryAfter ? { 'retry-after': answer.retryAfter } : {}), json: async () => (answer.json instanceof Error ? Promise.reject(answer.json) : answer.json) };
			}) as typeof fetch,
			wait: async (ms) => void waited.push(ms)
		};
		return { platform, asked, waited };
	}

	it('takes a SELECT answer that is not one to the next service', async () => {
		const { platform, asked } = scripted((url) => ({ status: 200, json: { results: { bindings: [{ n: { value: url === ENDPOINTS[0] ? 39 : '39' } }] } } }));
		expect(await createClient(platform, { endpoints: ENDPOINTS }).sparql('SELECT ?n {}')).toEqual([{ n: '39' }]);
		expect(asked).toEqual(ENDPOINTS);
	});

	it('returns an Error for an answer that does not parse or is not JSON, and asks only once', async () => {
		const { platform, asked } = scripted(() => ({ status: 200, json: { title: 5 } }));
		const got = await createClient(platform, { endpoints: ENDPOINTS }).get('https://en.wikipedia.org/w/api.php?action=query', object({ title: text }));
		expect(wrong(got)).toBe('title is not text');
		expect(asked).toHaveLength(1);
		const notJson = scripted(() => ({ status: 200, json: new SyntaxError('Unexpected token <') }));
		expect(await createClient(notJson.platform, { endpoints: ENDPOINTS }).get('https://en.wikipedia.org/w/api.php?action=query', object({ title: text }))).toBeInstanceOf(Error);
		expect(notJson.asked).toHaveLength(1);
	});
});
