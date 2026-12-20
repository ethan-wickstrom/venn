import { expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as S from 'effect/Schema';
import * as TestSchema from 'effect/testing/TestSchema';
import { InvalidAnswer, Paused, TooSlow, Transport } from './errors.ts';
import { Network, type Reply } from './net.ts';
import { categoryMembers, refusal, selectResults, throttled } from './responses.ts';

const members = S.decodeUnknownEffect(categoryMembers);
const decodeRow = (row: unknown) => S.decodeUnknownEffect(selectResults)({ results: { bindings: [row] } }).pipe(
	Effect.map((decoded) => decoded.results.bindings[0])
);

it.effect('parsing keeps absent fields absent and writes numeric continuation tokens as text', () => Effect.gen(function*() {
	const decoded = yield* members({ query: { pages: [{ title: 'Io', ns: 0 }] }, continue: { ppcontinue: 43127, continue: '||' } });
	expect(decoded).toEqual({ query: { pages: [{ title: 'Io' }] }, continue: { ppcontinue: '43127', continue: '||' } });
	const token = yield* Effect.flip(members({ continue: { ppcontinue: true } }));
	expect(token.message).toMatch(/ppcontinue/u);
	const title = yield* Effect.flip(members({ query: { pages: [{ title: 'Io' }, { title: 7 }] } }));
	expect(title.message).toMatch(/query.*pages.*1.*title/su);
	const pageprops = yield* Effect.flip(members({ query: { pages: [{ title: 'Io', pageprops: null }] } }));
	expect(pageprops.message).toMatch(/pageprops/u);
}));

it.effect('parsing distinguishes unbound variables from invalid terms and result-local identifiers', () => Effect.gen(function*() {
	const x = { type: 'uri', value: 'http://www.wikidata.org/entity/Q3123' };
	const label = { type: 'literal', value: 'Io', 'xml:lang': 'en' };
	const bare = yield* decodeRow({ x });
	expect(bare).toStrictEqual({ x });
	const labelled = yield* decodeRow({ x, english: label });
	expect(labelled).toEqual({ x, english: label });
	const invalid = [{ x: null }, { x: undefined }, { x: { value: x.value } }, { x: label }, { english: x },
		{ x: { ...x, type: 'bnode' } }, { n: { type: 'literal', value: 'NaN' } }, { english: { ...label, datatype: null } }];
	const refusals = yield* Effect.forEach(invalid, (row) => Effect.flip(decodeRow(row)), { concurrency: 'unbounded' });
	expect(refusals).toHaveLength(invalid.length);
}));

/** A body the network cuts off partway. */
const interrupted = () => new ReadableStream({
	start: (controller) => {
		controller.error(new TypeError('stream interrupted'));
	}
});

/** Answers the nth request with `reply(n)`, and keeps every URL it was asked for. */
function scripted(reply: (nth: number) => Response) {
	const asked: Array<string> = [];
	const fetch: Reply = (url) => Effect.sync(() => {
		asked.push(url.href);
		return reply(asked.length - 1);
	});
	return { fetch, asked };
}

it.effect('a request reports the first missing required binding without caching a failed answer', () => {
	const x = { type: 'uri', value: 'http://www.wikidata.org/entity/Q3123' };
	const l = { type: 'literal', value: 'Io' };
	const { fetch, asked } = scripted((nth) => Response.json({ results: { bindings: nth > 0 ? [{ x, l }] : [{ x, l }, { x }, { l }] } }));
	return Effect.gen(function*() {
		const client = yield* Network;
		const failure = yield* Effect.flip(client.sparql('labels', ['x', 'l']));
		expect(failure._tag).toBe('InvalidAnswer');
		expect(failure.message).toMatch(/row 1.*\?l\b/u);
		const rows = yield* client.sparql('labels', ['x', 'l']);
		expect(rows).toEqual([{ x, l }]);
		expect(asked).toHaveLength(2);
	}).pipe(Effect.provide(Network.layerTest(fetch)));
});

it.effect('a request rejects malformed bindings without caching them as empty results', () => {
	const { fetch, asked } = scripted((nth) => Response.json({ results: { bindings: [{ n: { type: 'literal', value: nth > 0 ? '39' : 39 } }] } }));
	return Effect.gen(function*() {
		const client = yield* Network;
		const failure = yield* Effect.flip(client.sparql('SELECT ?n {}', ['n']));
		expect(failure.message).toMatch(/value/u);
		expect(asked).toHaveLength(1);
		const rows = yield* client.sparql('SELECT ?n {}', ['n']);
		expect(rows).toEqual([{ n: { type: 'literal', value: '39' } }]);
	}).pipe(Effect.provide(Network.layerTest(fetch)));
});

it.effect('a request fails a read whose answer does not parse or is not JSON, and asks only once', () => {
	const wrong = scripted(() => Response.json({ title: 5 }));
	const notJson = scripted(() => new Response('<!doctype html>'));
	const url = 'https://en.wikipedia.org/w/api.php?action=query';
	const read = <A>(schema: S.Decoder<A>) => Effect.gen(function*() {
		const client = yield* Network;
		return yield* client.get(url, schema);
	});
	return Effect.gen(function*() {
		const failure = yield* read(selectResults).pipe(Effect.provide(Network.layerTest(wrong.fetch)), Effect.flip);
		expect(failure._tag).toBe('InvalidAnswer');
		expect(failure.message).toMatch(/results/u);
		expect(wrong.asked).toHaveLength(1);
		const broken = yield* read(categoryMembers).pipe(Effect.provide(Network.layerTest(notJson.fetch)), Effect.flip);
		expect(broken._tag).toBe('Transport');
		expect(notJson.asked).toHaveLength(1);
	});
});

it.effect('a request does not resubmit a broken body, but allows a new lookup', () => {
	const { fetch, asked } = scripted((nth) => (nth > 0 ? Response.json({ results: { bindings: [] } }) : new Response(interrupted())));
	return Effect.gen(function*() {
		const client = yield* Network;
		const failure = yield* Effect.flip(client.sparql('SELECT ?x {}', ['x']));
		expect(failure.message).toMatch(/stream interrupted/u);
		expect(asked).toHaveLength(1);
		const rows = yield* client.sparql('SELECT ?x {}', ['x']);
		expect(rows).toEqual([]);
		expect(asked).toHaveLength(2);
	}).pipe(Effect.provide(Network.layerTest(fetch)));
});

it.effect('validates response and error schema contracts with TestSchema.Asserts', () => Effect.gen(function*() {
	const selectAsserts = new TestSchema.Asserts(selectResults);
	const throttledAsserts = new TestSchema.Asserts(throttled);
	const refusalAsserts = new TestSchema.Asserts(refusal);
	const failureUnion = S.Union([Transport, TooSlow, InvalidAnswer, Paused]);
	const failureAsserts = new TestSchema.Asserts(failureUnion);
	const checks = yield* Effect.all([
		selectAsserts.decoding().succeedEffect({
			results: { bindings: [{ x: { type: 'uri', value: 'http://www.wikidata.org/entity/Q3123' } }] }
		}),
		selectAsserts.decoding().failEffect(
			{ results: { bindings: [{ x: { type: 'bnode', value: 'b0' } }] } },
			'Expected "uri"\n  at ["results"]["bindings"][0]["x"]["type"]'
		),
		throttledAsserts.decoding().succeedEffect({ error: { code: 'maxlag' } }),
		throttledAsserts.decoding().succeedEffect({ error: { code: 'ratelimited' } }),
		throttledAsserts.decoding().failEffect(
			{ error: { code: 'other' } },
			'Expected "maxlag" | "ratelimited"\n  at ["error"]["code"]'
		),
		refusalAsserts.decoding().succeedEffect({ error: { code: 'badquery' } }),
		refusalAsserts.decoding().failEffect({ ok: true }, 'Missing key\n  at ["error"]'),
		failureAsserts.make().succeedEffect(Transport.make({ message: 'offline' })),
		failureAsserts.make().succeedEffect(TooSlow.make({ message: 'timeout' })),
		failureAsserts.make().succeedEffect(InvalidAnswer.make({ message: 'bad shape' })),
		failureAsserts.make().succeedEffect(Paused.make({ message: 'paused' }))
	], { concurrency: 'unbounded' }).pipe(Effect.exit);
	expect(Exit.isSuccess(checks)).toBe(true);
}));
