import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';
import { createClient, observe } from './testing.ts';
import { TooSlow } from './net.ts';
import { queryPacer } from './wdqs.ts';
import { createReader } from './wikidata.ts';
import { getBit } from './bits.ts';
import { where, type YearFact } from './facts.ts';

it.each([
	{ body: '{}', message: /Missing key/, notices: 1 },
	{ body: '{', message: /JSON|property name/i, notices: 1 },
	{ body: '{"results":{"bindings":[{}]}}', message: /row 0 of the answer does not bind \?x/, notices: 0 }
])('reports a shared WDQS failure for $body and lets the next read recover', async ({ body, message, notices }) => {
	const onSlow = vi.fn();
	const fetch = vi.fn(async () => Response.json({ results: { bindings: [] } })).mockResolvedValueOnce(new Response(body));
	const client = createClient({ wait: async () => {}, fetch }, { onSlow });
	const read = () => client.sparql('same', ['x']);
	const [first, second] = await Promise.all([read(), read()]);
	expect(first).toBeInstanceOf(Error);
	expect(first instanceof Error && first.message).toMatch(message);
	expect(second).toBe(first);
	expect(onSlow).toHaveBeenCalledTimes(notices);
	if (notices) expect(onSlow).toHaveBeenCalledWith('One lookup failed. I’m continuing with the answers I have.');
	expect(fetch).toHaveBeenCalledTimes(1);
	const rows = await read();
	expect(rows).toEqual([]);
	expect(await read()).toBe(rows);
	expect(fetch).toHaveBeenCalledTimes(2);
	await client.close();
});

it('shares a decoded GET across overlapping and later reads', async () => {
	const client = createClient({ wait: async () => {}, fetch: async () => Response.json(1) });
	const decode = vi.fn((body: unknown) => ({ body }));
	const read = () => client.get('https://example.org/', decode);
	const [first, second] = await Promise.all([read(), read()]);
	expect(first).toEqual({ body: 1 });
	expect(second).toBe(first);
	expect(await read()).toBe(first);
	expect(decode).toHaveBeenCalledTimes(1);
	await client.close();
});

it('includes the last second of the final year in both membership paths and exports', async () => {
	const fact: YearFact = { kind: 'year', p: 'P575', lo: 1609, hi: 1610 };
	const dates = ['1608-12-31T23:59:59Z', '1609-01-01T00:00:00Z', '1610-12-31T23:59:59Z', '1611-01-01T00:00:00Z', '1610-01-01T00:00:00Z'];
	const ids = dates.map((_, i) => `Q${i + 1}`);
	const at = new Map(ids.map((id, i) => [id, i]));
	const reader = createReader(createClient({ wait: async () => {}, fetch: async (_, init) => {
		if (!(init?.body instanceof URLSearchParams)) throw new Error('Expected a form body');
		const query = init.body.get('query')!;
		const bindings = dates.map((value, i) => {
			const x = { type: 'uri', value: `http://www.wikidata.org/entity/${ids[i]}` };
			const d = { type: 'literal', value, datatype: `http://www.w3.org/2001/XMLSchema#${i === 4 ? 'string' : 'dateTime'}` };
			return query.includes('SELECT ?x ?d') ? { x, d } : { x, p: { type: 'uri', value: 'http://www.wikidata.org/prop/direct/P575' }, v: d };
		});
		return Response.json({ results: { bindings } });
	} }).client);
	for (const result of [await observe(reader.test([fact], ids, at)), await observe(reader.testFromThings([fact], ids, at))]) {
		expect(ids.map((_, i) => getBit(result.bits.get(fact)!, i))).toEqual([0, 1, 1, 0, 0]);
	}
	for (const subject of ['?x', '?item']) {
		expect(where([fact], subject)).toBe(`${subject} wdt:P575 ?dP575 . FILTER(YEAR(?dP575) >= 1609 && YEAR(?dP575) <= 1610)`);
	}
});

it('shares a rejected GET, then fetches once more and keeps the success', async () => {
	const failure = new Error('decode failed');
	const fetch = vi.fn(async () => Response.json({}));
	const client = createClient({ wait: async () => {}, fetch });
	const read = () => client.get('https://example.org/', async () => {
		if (fetch.mock.calls.length === 1) throw failure;
		return 'ok';
	});
	const results = await Promise.allSettled([read(), read()]);
	for (const result of results) {
		expect(result.status === 'rejected' && result.reason).toBe(failure);
	}
	expect(fetch).toHaveBeenCalledTimes(1);
	expect(await read()).toBe('ok');
	expect(await read()).toBe('ok');
	expect(fetch).toHaveBeenCalledTimes(2);
});

it('decodes one response for different readers without evicting a newer successful read', async () => {
	let calls = 0;
	const client = createClient({ wait: async () => {}, fetch: async () => Response.json(++calls) });
	const url = 'https://example.org/';
	const gate = Promise.withResolvers<void>();
	const late = client.get(url, async () => { await gate.promise; throw new Error('late'); });
	const rejected = client.get(url, () => new Error('invalid'));
	expect(await client.get(url, body => String(body))).toBe('1');
	expect(await rejected).toBeInstanceOf(Error);
	expect(await client.get(url, body => body)).toBe(2);
	gate.resolve();
	await expect(late).rejects.toThrow('late');
	expect(await client.get(url, body => String(body))).toBe('2');
	expect(calls).toBe(2);
	await client.close();
});

it('releases a shared query when pacing rejects before fetch', async () => {
	const failure = new Error('pacing failed');
	const beforeQuery = vi.fn(async () => {}).mockRejectedValueOnce(failure);
	const fetch = vi.fn(async () => Response.json({ results: { bindings: [] } }));
	const client = createClient({ wait: async () => {}, beforeQuery, fetch });
	const read = () => client.sparql('same', []);
	await Promise.all([expect(read()).rejects.toBe(failure), expect(read()).rejects.toBe(failure)]);
	expect(beforeQuery).toHaveBeenCalledTimes(1);
	expect(fetch).not.toHaveBeenCalled();
	expect(await read()).toEqual([]);
	expect(await read()).toEqual([]);
	expect(fetch).toHaveBeenCalledTimes(1);
});

it('paces distinct starts including retries, rechecks cooldown and shares duplicate reads', async () => {
	vi.useFakeTimers({ toFake: ['performance', 'setTimeout'] });
	try {
		const starts: number[] = [];
		const client = createClient({
			beforeQuery: queryPacer(), wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
			fetch: async () => {
				starts.push(performance.now());
				if (starts.length === 1) return new Response(null, { status: 429 });
				return Response.json({ results: { bindings: [] } });
			}
		}, { parallel: 3 });
		const first = client.sparql('first', []);
		const duplicate = client.sparql('first', []);
		const queued = client.sparql('second', []);
		await vi.advanceTimersByTimeAsync(5000);
		expect(await queued).toBeInstanceOf(Error);
		expect(await Promise.all([first, duplicate])).toEqual([[], []]);
		const more = Promise.all([client.sparql('second', []), client.sparql('third', [])]);
		await vi.advanceTimersByTimeAsync(700);
		expect(await more).toEqual([[], []]);
		expect(starts).toEqual([0, 5000, 5350, 5700]);
	} finally { vi.useRealTimers(); }
});

it.each([400, 415, 504])('keeps HTTP %i distinct from an empty graph answer and permits a later read', async status => {
	const calls: [string, string | null][] = [];
	const client = createClient({ wait: async () => {}, fetch: async (url, init) => {
		if (!(init?.body instanceof URLSearchParams)) throw new Error('Expected a form body');
		calls.push([String(url), init.body.get('timeout')]);
		return calls.length === 1 ? new Response(null, { status }) : Response.json({ results: { bindings: [] } });
	} });
	expect(await client.sparql('same', [], 3500)).toBeInstanceOf(status === 504 ? TooSlow : Error);
	expect(calls).toEqual([['https://query-next.wikidata.org/sparql', '3500ms']]);
	expect(await client.sparql('same', [])).toEqual([]);
});

it('keeps the intermediate holder on a two-hop relation', async () => {
	const entity = (id: string) => ({ type: 'uri', value: `http://www.wikidata.org/entity/${id}` });
	let query = '';
	const reader = createReader(createClient({ wait: async () => {}, fetch: async (_, init) => {
		if (!(init?.body instanceof URLSearchParams)) throw new Error('Expected a form body');
		query = init.body.get('query')!;
		return Response.json({ results: { bindings: [{ x: entity('Q103569'), m: entity('Q56005'), v: entity('Q279000') }] } });
	} }).client);
	const values = await observe(reader.fill(['Q103569'], { shape: 'out2', key: ['P57', 'P19'] }));
	expect(query).toContain('?x wdt:P57 ?m');
	expect(query).toContain('?m wdt:P19 ?v');
	expect(values.get('Q103569')).toEqual([{ value: 'Q279000', holder: 'Q56005', property: 'P19', item: true }]);
});

it('does not invent a two-hop holder or turn a literal into an item link', async () => {
	const x = { type: 'uri', value: 'http://www.wikidata.org/entity/Q1' };
	const v = { type: 'literal', value: 'Q5' };
	const reader = createReader(createClient({ wait: async () => {}, fetch: async () =>
		Response.json({ results: { bindings: [{ x, v }] } }) }).client);
	expect((await observe(reader.fill(['Q1'], { shape: 'out2', key: ['P57', 'P19'] }))).has('Q1')).toBe(false);
	expect((await observe(reader.fill(['Q1'], { shape: 'out', key: ['P1448'] }))).get('Q1')).toEqual([
		{ value: 'Q5', item: false, holder: 'Q1', property: 'P1448' }
	]);
});
