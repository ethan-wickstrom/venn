import { expect, it, vi } from 'vitest';
import { createClient, TooSlow } from './net.ts';
import { queryPacer } from './wdqs.ts';
import { createReader } from './wikidata.ts';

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
		const first = client.sparql('first');
		const duplicate = client.sparql('first');
		const queued = client.sparql('second');
		await vi.advanceTimersByTimeAsync(5000);
		expect(await queued).toBeInstanceOf(Error);
		expect(await Promise.all([first, duplicate])).toEqual([[], []]);
		const more = Promise.all([client.sparql('second'), client.sparql('third')]);
		await vi.advanceTimersByTimeAsync(700);
		expect(await more).toEqual([[], []]);
		expect(starts).toEqual([0, 5000, 5350, 5700]);
	} finally { vi.useRealTimers(); }
});

it.each([400, 415, 504])('keeps HTTP %i distinct from an empty graph answer and permits a later read', async status => {
	const calls: [string, string | null][] = [];
	const client = createClient({ wait: async () => {}, fetch: async (url, init) => {
		calls.push([String(url), (init?.body as URLSearchParams).get('timeout')]);
		return calls.length === 1 ? new Response(null, { status }) : Response.json({ results: { bindings: [] } });
	} });
	expect(await client.sparql('same', 3500)).toBeInstanceOf(status === 504 ? TooSlow : Error);
	expect(calls).toEqual([['https://query-next.wikidata.org/sparql', '3500ms']]);
	expect(await client.sparql('same')).toEqual([]);
});

it('keeps the intermediate holder on a two-hop relation', async () => {
	const entity = (id: string) => ({ type: 'uri', value: `http://www.wikidata.org/entity/${id}` });
	let query = '';
	const reader = createReader(createClient({ wait: async () => {}, fetch: async (_, init) => {
		query = (init?.body as URLSearchParams).get('query')!;
		return Response.json({ results: { bindings: [{ x: entity('Q103569'), m: entity('Q56005'), v: entity('Q279000') }] } });
	} }));
	const values = await reader.fill(['Q103569'], { shape: 'out2', key: ['P57', 'P19'] });
	expect(query).toContain('?x wdt:P57 ?m');
	expect(query).toContain('?m wdt:P19 ?v');
	expect(values.get('Q103569')).toEqual([{ value: 'Q279000', holder: 'Q56005', property: 'P19', item: true }]);
});
