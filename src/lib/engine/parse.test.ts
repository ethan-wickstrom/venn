import { describe, expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as S from 'effect/Schema';
import { Network, type Reply } from './net.ts';
import { categoryMembers, selectResults } from './responses.ts';

describe('parsing what the network sends', () => {
	it('keeps absent fields absent and writes numeric continuation tokens as text', () => {
		const members = S.decodeUnknownSync(categoryMembers);
		expect(members({ query: { pages: [{ title: 'Io', ns: 0 }] }, continue: { ppcontinue: 43127, continue: '||' } }))
			.toEqual({ query: { pages: [{ title: 'Io' }] }, continue: { ppcontinue: '43127', continue: '||' } });
		expect(() => members({ continue: { ppcontinue: true } })).toThrow(/ppcontinue/);
		expect(() => members({ query: { pages: [{ title: 'Io' }, { title: 7 }] } })).toThrow(/query.*pages.*1.*title/);
		expect(() => members({ query: { pages: [{ title: 'Io', pageprops: null }] } })).toThrow(/pageprops/);
	});

	it('distinguishes unbound variables from invalid terms and result-local identifiers', () => {
		const x = { type: 'uri', value: 'http://www.wikidata.org/entity/Q3123' };
		const label = { type: 'literal', value: 'Io', 'xml:lang': 'en' };
		const decode = (row: unknown) => S.decodeUnknownSync(selectResults)({ results: { bindings: [row] } }).results.bindings[0];
		expect(decode({ x })).toStrictEqual({ x });
		expect(decode({ x, english: label })).toEqual({ x, english: label });
		for (const row of [{ x: null }, { x: undefined }, { x: { value: x.value } }, { x: label }, { english: x },
			{ x: { ...x, type: 'bnode' } }, { n: { type: 'literal', value: 'NaN' } }, { english: { ...label, datatype: null } }]) {
			expect(() => decode(row)).toThrow();
		}
	});
});

describe('the engine’s requests with answers that do not parse', () => {
	/** A body the network cuts off partway. */
	const interrupted = () => new ReadableStream({ start: (controller) => controller.error(new TypeError('stream interrupted')) });
	type Scripted = { status: number; body: BodyInit };
	function scripted(reply: (nth: number) => Scripted) {
		const asked: string[] = [];
		const fetch: Reply = async (input) => {
			asked.push(String(input));
			const { status, body } = reply(asked.length - 1);
			return new Response(body, { status });
		};
		return { fetch, asked };
	}

	it.effect('reports the first missing required binding without caching a failed answer', () => {
		const x = { type: 'uri', value: 'http://www.wikidata.org/entity/Q3123' };
		const l = { type: 'literal', value: 'Io' };
		const { fetch, asked } = scripted((n) => ({ status: 200, body: JSON.stringify({ results: { bindings: n ? [{ x, l }] : [{ x, l }, { x }, { l }] } }) }));
		return Effect.gen(function*() {
			const client = yield* Network;
			const failure = yield* Effect.flip(client.sparql('labels', ['x', 'l']));
			expect(failure._tag).toBe('InvalidAnswer');
			expect(failure.message).toMatch(/row 1.*\?l\b/);
			expect(yield* client.sparql('labels', ['x', 'l'])).toEqual([{ x, l }]);
			expect(asked).toHaveLength(2);
		}).pipe(Effect.provide(Network.layerTest(fetch)));
	});

	it.effect('rejects malformed bindings without caching them as empty results', () => {
		const { fetch, asked } = scripted((n) => ({ status: 200, body: JSON.stringify({ results: { bindings: [{ n: { type: 'literal', value: n ? '39' : 39 } }] } }) }));
		return Effect.gen(function*() {
			const client = yield* Network;
			expect((yield* Effect.flip(client.sparql('SELECT ?n {}', ['n']))).message).toMatch(/value/);
			expect(asked).toHaveLength(1);
			expect(yield* client.sparql('SELECT ?n {}', ['n'])).toEqual([{ n: { type: 'literal', value: '39' } }]);
		}).pipe(Effect.provide(Network.layerTest(fetch)));
	});

	it.effect('fails a read whose answer does not parse or is not JSON, and asks only once', () => {
		const wrong = scripted(() => ({ status: 200, body: JSON.stringify({ title: 5 }) }));
		const notJson = scripted(() => ({ status: 200, body: '<!doctype html>' }));
		const url = 'https://en.wikipedia.org/w/api.php?action=query';
		const read = <A>(schema: S.Decoder<A>) => Effect.gen(function*() { return yield* (yield* Network).get(url, schema); });
		return Effect.gen(function*() {
			const failure = yield* Effect.flip(Effect.provide(read(selectResults), Network.layerTest(wrong.fetch)));
			expect(failure._tag).toBe('InvalidAnswer');
			expect(failure.message).toMatch(/results/);
			expect(wrong.asked).toHaveLength(1);
			const broken = yield* Effect.flip(Effect.provide(read(categoryMembers), Network.layerTest(notJson.fetch)));
			expect(broken._tag).toBe('Transport');
			expect(notJson.asked).toHaveLength(1);
		});
	});

	it.effect('does not resubmit a broken body, but allows a new lookup', () => {
		const { fetch, asked } = scripted((n) => ({ status: 200, body: n ? JSON.stringify({ results: { bindings: [] } }) : interrupted() }));
		return Effect.gen(function*() {
			const client = yield* Network;
			expect((yield* Effect.flip(client.sparql('SELECT ?x {}', ['x']))).message).toMatch(/stream interrupted/);
			expect(asked).toHaveLength(1);
			expect(yield* client.sparql('SELECT ?x {}', ['x'])).toEqual([]);
			expect(asked).toHaveLength(2);
		}).pipe(Effect.provide(Network.layerTest(fetch)));
	});
});
