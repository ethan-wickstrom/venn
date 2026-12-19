import { describe, expect, it } from 'vitest';
import { createClient } from './testing.ts';
import { type Platform } from './net.ts';
import { categoryMembers, selectResults } from './responses.ts';

const wrong = (value: unknown) => (value instanceof Error ? value.message : value);

describe('parsing what the network sends', () => {
	it('keeps absent fields absent and writes numeric continuation tokens as text', () => {
		expect(categoryMembers({ query: { pages: [{ title: 'Io', ns: 0 }] }, continue: { ppcontinue: 43127, continue: '||' } }))
			.toEqual({ query: { pages: [{ title: 'Io' }] }, continue: { ppcontinue: '43127', continue: '||' } });
		expect(() => categoryMembers({ continue: { ppcontinue: true } })).toThrow(/ppcontinue/);
		expect(() => categoryMembers({ query: { pages: [{ title: 'Io' }, { title: 7 }] } })).toThrow(/query.*pages.*1.*title/);
		expect(() => categoryMembers({ query: { pages: [{ title: 'Io', pageprops: null }] } })).toThrow(/pageprops/);
	});

	it('distinguishes unbound variables from invalid terms and result-local identifiers', () => {
		const x = { type: 'uri', value: 'http://www.wikidata.org/entity/Q3123' };
		const label = { type: 'literal', value: 'Io', 'xml:lang': 'en' };
		const decode = (row: unknown) => selectResults({ results: { bindings: [row] } }).results.bindings[0];
		expect(decode({ x })).toStrictEqual({ x });
		expect(decode({ x, english: label })).toEqual({ x, english: label });
		for (const row of [{ x: null }, { x: undefined }, { x: { value: x.value } }, { x: label }, { english: x },
			{ x: { ...x, type: 'bnode' } }, { n: { type: 'literal', value: 'NaN' } }, { english: { ...label, datatype: null } }]) {
			expect(() => decode(row)).toThrow();
		}
	});
});

describe('the engine’s requests with answers that do not parse', () => {
	type Reply = { status: number; retryAfter?: string; json?: unknown } | Error;
	function scripted(reply: (url: string, nth: number) => Reply) {
		const asked: string[] = [];
		const waited: number[] = [];
		const platform: Platform = {
			fetch: async (input) => {
				const url = String(input);
				asked.push(url);
				const answer = reply(url, asked.length - 1);
				if (answer instanceof Error) throw answer;
				const response = new Response(null, { status: answer.status, headers: answer.retryAfter ? { 'retry-after': answer.retryAfter } : {} });
				response.json = async () => {
					if (answer.json instanceof Error) throw answer.json;
					return answer.json;
				};
				return response;
			},
			wait: async (ms) => void waited.push(ms)
		};
		return { platform, asked, waited };
	}

	it('reports the first missing required binding without caching a failed answer', async () => {
		const x = { type: 'uri', value: 'http://www.wikidata.org/entity/Q3123' };
		const l = { type: 'literal', value: 'Io' };
		const { platform, asked } = scripted((_, n) => ({ status: 200, json: { results: { bindings: n ? [{ x, l }] : [{ x, l }, { x }, { l }] } } }));
		const client = createClient(platform);
		expect(wrong(await client.sparql('labels', ['x', 'l']))).toMatch(/row 1.*\?l\b/);
		expect(await client.sparql('labels', ['x', 'l'])).toEqual([{ x, l }]);
		expect(asked).toHaveLength(2);
	});

	it('rejects malformed bindings without caching them as empty results', async () => {
		const { platform, asked } = scripted((_, n) => ({ status: 200, json: { results: { bindings: [{ n: { type: 'literal', value: n ? '39' : 39 } }] } } }));
		const client = createClient(platform);
		expect(await client.sparql('SELECT ?n {}', ['n'])).toBeInstanceOf(Error);
		expect(asked).toHaveLength(1);
		expect(await client.sparql('SELECT ?n {}', ['n'])).toEqual([{ n: { type: 'literal', value: '39' } }]);
	});

	it('returns an Error for an answer that does not parse or is not JSON, and asks only once', async () => {
		const { platform, asked } = scripted(() => ({ status: 200, json: { title: 5 } }));
		const got = await createClient(platform).get('https://en.wikipedia.org/w/api.php?action=query', selectResults);
		expect(wrong(got)).toMatch(/results/);
		expect(asked).toHaveLength(1);
		const notJson = scripted(() => ({ status: 200, json: new SyntaxError('Unexpected token <') }));
		expect(await createClient(notJson.platform).get('https://en.wikipedia.org/w/api.php?action=query', categoryMembers)).toBeInstanceOf(Error);
		expect(notJson.asked).toHaveLength(1);
	});
	it('does not resubmit a broken body, but allows a new lookup', async () => {
		const { platform, asked } = scripted((_, n) => ({ status: 200, json: n ? { results: { bindings: [] } } : new TypeError('stream interrupted') }));
		const client = createClient(platform);
		expect(await client.sparql('SELECT ?x {}', ['x'])).toBeInstanceOf(Error);
		expect(asked).toHaveLength(1);
		expect(await client.sparql('SELECT ?x {}', ['x'])).toEqual([]);
		expect(asked).toHaveLength(2);
	});
});
