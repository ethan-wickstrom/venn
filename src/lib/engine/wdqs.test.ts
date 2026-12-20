import { expect, it } from '@effect/vitest';
import * as Clock from 'effect/Clock';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as PubSub from 'effect/PubSub';
import * as S from 'effect/Schema';
import * as SchemaGetter from 'effect/SchemaGetter';
import * as TestClock from 'effect/testing/TestClock';
import { vi } from 'vitest';
import { Network, type Reply, type Notice } from './net.ts';
import { Pacer } from './wdqs.ts';
import { createReader } from './wikidata.ts';
import { getBit } from './bits.ts';
import { where, type ItemFact, type YearFact } from './facts.ts';

/** Lets the recorded answers, which are real Promises, arrive before the test clock moves. */
const idle = Effect.promise(() => new Promise<void>((done) => setTimeout(done, 0)));
/** Every notice published so far. */
const drain = (heard: PubSub.Subscription<Notice>) => Effect.gen(function*() {
	return (yield* PubSub.remaining(heard)) > 0 ? yield* PubSub.takeAll(heard) : [];
});

it.effect.each([
	{ body: '{}', message: /Missing key/, notices: 1 },
	{ body: '{', message: /JSON|property name/i, notices: 1 },
	{ body: '{"results":{"bindings":[{}]}}', message: /row 0 of the answer does not bind \?x/, notices: 0 }
])('reports a shared WDQS failure for $body and lets the next read recover', ({ body, message, notices }) => {
	const fetch = vi.fn(async () => Response.json({ results: { bindings: [] } })).mockResolvedValueOnce(new Response(body));
	return Effect.gen(function*() {
		const client = yield* Network;
		const heard = yield* PubSub.subscribe(client.notices);
		const read = () => client.sparql('same', ['x']);
		const [first, second] = yield* Effect.all([Effect.flip(read()), Effect.flip(read())], { concurrency: 'unbounded' });
		expect(first.message).toMatch(message);
		expect(second).toBe(first);
		const said = yield* drain(heard);
		expect(said).toHaveLength(notices);
		if (notices) expect(said).toEqual([{ _tag: 'Slow', text: 'One lookup failed. I’m continuing with the answers I have.' }]);
		expect(fetch).toHaveBeenCalledTimes(1);
		const rows = yield* read();
		expect(rows).toEqual([]);
		expect(yield* read()).toBe(rows);
		expect(fetch).toHaveBeenCalledTimes(2);
	}).pipe(Effect.provide(Network.layerTest(fetch)));
});

it.effect('shares a fetched GET across overlapping and later reads', () => {
	const fetch = vi.fn(async () => Response.json({ n: 1 }));
	const shape = S.Struct({ n: S.Number });
	return Effect.gen(function*() {
		const client = yield* Network;
		const read = () => client.get('https://example.org/', shape);
		const [first, second] = yield* Effect.all([read(), read()], { concurrency: 'unbounded' });
		expect(first).toEqual({ n: 1 });
		expect(second).toEqual(first);
		expect(yield* read()).toEqual(first);
		expect(fetch).toHaveBeenCalledTimes(1);
	}).pipe(Effect.provide(Network.layerTest(fetch)));
});

it.effect('includes the last second of the final year in both membership paths and exports', () => {
	const fact: YearFact = { kind: 'year', p: 'P575', lo: 1609, hi: 1610 };
	const dates = ['1608-12-31T23:59:59Z', '1609-01-01T00:00:00Z', '1610-12-31T23:59:59Z', '1611-01-01T00:00:00Z', '1610-01-01T00:00:00Z'];
	const ids = dates.map((_, i) => `Q${i + 1}`);
	const at = new Map(ids.map((id, i) => [id, i]));
	const fetch: Reply = async (_, init) => {
		if (!(init?.body instanceof URLSearchParams)) throw new Error('Expected a form body');
		const query = init.body.get('query')!;
		const bindings = dates.map((value, i) => {
			const x = { type: 'uri', value: `http://www.wikidata.org/entity/${ids[i]}` };
			const d = { type: 'literal', value, datatype: `http://www.w3.org/2001/XMLSchema#${i === 4 ? 'string' : 'dateTime'}` };
			return query.includes('SELECT ?x ?d') ? { x, d } : { x, p: { type: 'uri', value: 'http://www.wikidata.org/prop/direct/P575' }, v: d };
		});
		return Response.json({ results: { bindings } });
	};
	return Effect.gen(function*() {
		const reader = createReader(yield* Network);
		for (const result of [yield* reader.test([fact], ids, at), yield* reader.testFromThings([fact], ids, at)]) {
			expect(ids.map((_, i) => getBit(result.bits.get(fact)!, i))).toEqual([0, 1, 1, 0, 0]);
		}
		for (const subject of ['?x', '?item']) {
			expect(where([fact], subject)).toBe(`${subject} wdt:P575 ?dP575 . FILTER(YEAR(?dP575) >= 1609 && YEAR(?dP575) <= 1610)`);
		}
	}).pipe(Effect.provide(Network.layerTest(fetch)));
});

it.effect('shares a body that does not decode, then fetches once more and keeps the success', () => {
	const fetch = vi.fn(async () => Response.json(fetch.mock.calls.length === 1 ? {} : { ok: true }));
	const shape = S.Struct({ ok: S.Literal(true) });
	return Effect.gen(function*() {
		const client = yield* Network;
		const read = () => client.get('https://example.org/', shape);
		const failures = yield* Effect.all([Effect.flip(read()), Effect.flip(read())], { concurrency: 'unbounded' });
		for (const failure of failures) expect(failure._tag).toBe('InvalidAnswer');
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(yield* read()).toEqual({ ok: true });
		expect(yield* read()).toEqual({ ok: true });
		expect(fetch).toHaveBeenCalledTimes(2);
	}).pipe(Effect.provide(Network.layerTest(fetch)));
});

it.effect('decodes one response for different readers without evicting a newer successful read', () => {
	let calls = 0;
	const fetch = async () => Response.json(++calls);
	const url = 'https://example.org/';
	return Effect.gen(function*() {
		const client = yield* Network;
		const gate = yield* Deferred.make<void>();
		// A reader whose decoding finishes only when the test says, and then refuses the body.
		const slow = S.Number.pipe(S.decodeTo(S.Number, {
			decode: SchemaGetter.checkEffect(() => Effect.as(Deferred.await(gate), 'late')),
			encode: SchemaGetter.passthrough()
		}));
		const late = yield* Effect.forkChild(Effect.flip(client.get(url, slow)), { startImmediately: true });
		const text = S.Number.pipe(S.decodeTo(S.String, { decode: SchemaGetter.transform(String), encode: SchemaGetter.transform(Number) }));
		expect(yield* client.get(url, text)).toBe('1');
		expect((yield* Effect.flip(client.get(url, S.String)))._tag).toBe('InvalidAnswer');
		expect(yield* client.get(url, S.Number)).toBe(2);
		yield* Deferred.succeed(gate, undefined);
		expect((yield* Fiber.join(late)).message).toMatch(/late/);
		expect(yield* client.get(url, text)).toBe('2');
		expect(calls).toBe(2);
	}).pipe(Effect.provide(Network.layerTest(fetch)));
});

it.effect('shares a failed query with duplicate reads and lets a later read ask again', () => {
	const fetch = vi.fn(async () => Response.json({ results: { bindings: [] } })).mockRejectedValueOnce(new TypeError('Failed to fetch'));
	return Effect.gen(function*() {
		const client = yield* Network;
		const read = () => client.sparql('same', []);
		const [first, second] = yield* Effect.all([Effect.flip(read()), Effect.flip(read())], { concurrency: 'unbounded' });
		expect(first._tag).toBe('Transport');
		expect(second).toBe(first);
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(yield* read()).toEqual([]);
		expect(yield* read()).toEqual([]);
		expect(fetch).toHaveBeenCalledTimes(2);
	}).pipe(Effect.provide(Network.layerTest(fetch)));
});

it.effect('paces distinct starts including retries, rechecks the pause and shares duplicate reads', () => Effect.gen(function*() {
	const clock = yield* Clock.Clock;
	const starts: number[] = [];
	const fetch = async () => {
		starts.push(clock.currentTimeMillisUnsafe());
		if (starts.length === 1) return new Response(null, { status: 429 });
		return Response.json({ results: { bindings: [] } });
	};
	yield* Effect.gen(function*() {
		const client = yield* Network;
		const first = yield* Effect.forkChild(client.sparql('first', []));
		const duplicate = yield* Effect.forkChild(client.sparql('first', []));
		const queued = yield* Effect.forkChild(Effect.flip(client.sparql('second', [])));
		yield* idle;
		yield* TestClock.adjust(350);
		yield* idle;
		expect((yield* Fiber.join(queued))._tag).toBe('Paused');
		yield* TestClock.adjust(4650);
		yield* idle;
		expect([yield* Fiber.join(first), yield* Fiber.join(duplicate)]).toEqual([[], []]);
		const more = yield* Effect.forkChild(Effect.all([client.sparql('second', []), client.sparql('third', [])], { concurrency: 'unbounded' }));
		yield* idle;
		yield* TestClock.adjust(350);
		yield* idle;
		yield* TestClock.adjust(350);
		yield* idle;
		expect(yield* Fiber.join(more)).toEqual([[], []]);
		expect(starts).toEqual([0, 5000, 5350, 5700]);
	}).pipe(Effect.provide(Network.layerTest(fetch, Pacer.layer)));
}));

it.effect.each([400, 415, 504])('keeps HTTP %i distinct from an empty graph answer and permits a later read', (status) => {
	const calls: [string, string | null][] = [];
	const fetch: Reply = async (url, init) => {
		if (!(init?.body instanceof URLSearchParams)) throw new Error('Expected a form body');
		calls.push([String(url), init.body.get('timeout')]);
		return calls.length === 1 ? new Response(null, { status }) : Response.json({ results: { bindings: [] } });
	};
	return Effect.gen(function*() {
		const client = yield* Network;
		expect((yield* Effect.flip(client.sparql('same', [], 3500)))._tag).toBe(status === 504 ? 'TooSlow' : 'Transport');
		expect(calls).toEqual([['https://query-next.wikidata.org/sparql', '3500ms']]);
		expect(yield* client.sparql('same', [])).toEqual([]);
	}).pipe(Effect.provide(Network.layerTest(fetch)));
});

it.effect('keeps the intermediate holder on a two-hop relation', () => {
	const entity = (id: string) => ({ type: 'uri', value: `http://www.wikidata.org/entity/${id}` });
	let query = '';
	const fetch: Reply = async (_, init) => {
		if (!(init?.body instanceof URLSearchParams)) throw new Error('Expected a form body');
		query = init.body.get('query')!;
		return Response.json({ results: { bindings: [{ x: entity('Q103569'), m: entity('Q56005'), v: entity('Q279000') }] } });
	};
	return Effect.gen(function*() {
		const values = yield* createReader(yield* Network).fill(['Q103569'], { shape: 'out2', key: ['P57', 'P19'] });
		expect(query).toContain('?x wdt:P57 ?m');
		expect(query).toContain('?m wdt:P19 ?v');
		expect(values.get('Q103569')).toEqual([{ value: 'Q279000', holder: 'Q56005', property: 'P19', item: true }]);
	}).pipe(Effect.provide(Network.layerTest(fetch)));
});

it.effect('does not invent a two-hop holder or turn a literal into an item link', () => {
	const x = { type: 'uri', value: 'http://www.wikidata.org/entity/Q1' };
	const v = { type: 'literal', value: 'Q5' };
	const fetch = async () => Response.json({ results: { bindings: [{ x, v }] } });
	return Effect.gen(function*() {
		const reader = createReader(yield* Network);
		const unbound = yield* Effect.flip(reader.fill(['Q1'], { shape: 'out2', key: ['P57', 'P19'] }));
		expect(unbound._tag).toBe('InvalidAnswer');
		expect(unbound.message).toMatch(/\?m\b/);
		expect((yield* reader.fill(['Q1'], { shape: 'out', key: ['P1448'] })).get('Q1')).toEqual([
			{ value: 'Q5', item: false, holder: 'Q1', property: 'P1448' }
		]);
	}).pipe(Effect.provide(Network.layerTest(fetch)));
});

it.effect('starts a query’s deadline after its turn comes', () => Effect.gen(function*() {
	const fetch = async () => Response.json({ results: { bindings: [] } });
	yield* Effect.gen(function*() {
		const client = yield* Network;
		const first = yield* Effect.forkChild(client.sparql('first', []));
		const second = yield* Effect.forkChild(Effect.exit(client.sparql('second', [], 100)));
		yield* idle;
		yield* TestClock.adjust(350);
		yield* idle;
		expect(yield* Fiber.join(first)).toEqual([]);
		expect(yield* Fiber.join(second)).toMatchObject({ _tag: 'Success', value: [] });
	}).pipe(Effect.provide(Network.layerTest(fetch, Pacer.layer)));
}));

it.effect('waits as long as a busy service asks, then asks it again', () => Effect.gen(function*() {
	const clock = yield* Clock.Clock;
	const starts: number[] = [];
	const fetch = async () => {
		starts.push(clock.currentTimeMillisUnsafe());
		return starts.length === 1 ? new Response(null, { status: 429, headers: { 'retry-after': '2' } }) : Response.json({ results: { bindings: [] } });
	};
	yield* Effect.gen(function*() {
		const read = yield* Effect.forkChild((yield* Network).sparql('SELECT ?n {}', []));
		yield* idle;
		yield* TestClock.adjust(1999);
		yield* idle;
		expect(starts).toEqual([0]);
		yield* TestClock.adjust(1);
		yield* idle;
		expect(yield* Fiber.join(read)).toEqual([]);
		expect(starts).toEqual([0, 2000]);
	}).pipe(Effect.provide(Network.layerTest(fetch)));
}));

it.effect.each([
	{ status: 429, delay: 5000 },
	{ status: 503, retryAfter: 'invalid', delay: 5000 },
	{ status: 200, json: { error: { code: 'maxlag' } }, delay: 5000 },
	{ status: 200, json: { error: { code: 'ratelimited' } }, retryAfter: '17', delay: 17000 }
])('fails search and reads fast while a host is paused, then resumes: %o', (reply) => {
	const asked: string[] = [];
	const fetch: Reply = async (input) => {
		asked.push(String(input));
		if (asked.length > 1) return Response.json({});
		return new Response(JSON.stringify(reply.json ?? null), { status: reply.status, headers: reply.retryAfter ? { 'retry-after': reply.retryAfter } : {} });
	};
	const url = 'https://www.wikidata.org/w/api.php';
	return Effect.gen(function*() {
		const client = yield* Network;
		expect((yield* Effect.flip(client.api({ search: 'Io' }, S.Unknown)))._tag).not.toBe('Paused');
		expect((yield* Effect.flip(client.get(url, S.Unknown)))._tag).toBe('Paused');
		expect((yield* Effect.flip(client.search(url, S.Unknown)))._tag).toBe('Paused');
		expect(yield* client.search('https://en.wikipedia.org/w/api.php', S.Unknown)).toEqual({});
		expect(asked).toHaveLength(2);
		yield* TestClock.adjust(reply.delay - 1);
		expect((yield* Effect.flip(client.search(url, S.Unknown)))._tag).toBe('Paused');
		yield* TestClock.adjust(1);
		expect(yield* client.get(url, S.Unknown)).toEqual({});
		expect(yield* client.search(url, S.Unknown)).toEqual({});
		expect(asked).toHaveLength(4);
	}).pipe(Effect.provide(Network.layerTest(fetch)));
});

it.effect.each([true, false])('stops a query at its deadline, aborts the request and allows a later read (optional: %s)', (optional) => {
	let aborted = 0;
	const fetch: Reply = (_, init) => aborted ? Promise.resolve(Response.json({ results: { bindings: [] } })) : new Promise((_, reject) => {
		init?.signal?.addEventListener('abort', () => { aborted++; reject(init.signal?.reason); });
	});
	return Effect.gen(function*() {
		const client = yield* Network;
		const heard = yield* PubSub.subscribe(client.notices);
		const read = yield* Effect.forkChild(Effect.flip(client.sparql('SELECT ?n {}', [], 100, optional)));
		yield* idle;
		yield* TestClock.adjust(100);
		expect((yield* Fiber.join(read))._tag).toBe('TooSlow');
		expect(aborted).toBe(1);
		expect(yield* drain(heard)).toEqual(optional ? [] : [{ _tag: 'Slow', text: 'One lookup took too long. I’m continuing with the answers I have.' }]);
		expect(yield* client.sparql('SELECT ?n {}', [], 100, optional)).toEqual([]);
	}).pipe(Effect.provide(Network.layerTest(fetch)));
});

it.effect('names the things whose looks it could not read as gaps, not as nameless things', () => {
	const x = { type: 'uri', value: 'http://www.wikidata.org/entity/Q1' };
	const reply: Reply = async (url, init) => {
		if (url.hostname === 'www.wikidata.org') return new Response(null, { status: 500 });
		const query = init.body instanceof URLSearchParams ? init.body.get('query') ?? '' : '';
		return query.includes('wd:Q2') ? new Response(null, { status: 500 }) : Response.json({ results: { bindings: [{ x, english: { type: 'literal', value: 'One' } }] } });
	};
	return Effect.gen(function*() {
		const reader = createReader(yield* Network);
		const items = yield* reader.looks(['Q1']);
		expect([...items.got.keys()]).toEqual(['Q1']);
		expect(items.gaps).toEqual([]);
		expect((yield* reader.looks(['Q2'])).gaps).toEqual([{ what: 'looks', of: ['Q2'] }]);
		expect(yield* reader.looks(['P31'])).toEqual({ got: new Map(), gaps: [{ what: 'looks', of: ['P31'] }] });
	}).pipe(Effect.provide(Network.layerTest(reply)));
});

it.effect('fails a column fill when a part cannot be read, instead of showing blank cells', () => {
	const x = { type: 'uri', value: 'http://www.wikidata.org/entity/Q1' };
	const v = { type: 'literal', value: '1969' };
	const reply: Reply = async (_url, init) => {
		const query = init.body instanceof URLSearchParams ? init.body.get('query') ?? '' : '';
		return query.includes('wd:Q2') ? new Response(null, { status: 502 }) : Response.json({ results: { bindings: [{ x, v }] } });
	};
	return Effect.gen(function*() {
		const reader = createReader(yield* Network);
		expect((yield* reader.fill(['Q1'], { shape: 'out', key: ['P577'] })).get('Q1')).toEqual([{ value: '1969', item: false, holder: 'Q1', property: 'P577' }]);
		const failure = yield* Effect.flip(reader.fill(['Q2'], { shape: 'out', key: ['P577'] }));
		expect(failure._tag).toBe('Transport');
	}).pipe(Effect.provide(Network.layerTest(reply)));
});

it.effect.each(['prefixsearch', 'wbsearchentities', 'search'])('fails a name search when the %s read fails, instead of offering fewer names', (broken) => {
	const io = { index: 1, title: 'Io', pageprops: { wikibase_item: 'Q1', disambiguation: '' } };
	const reply: Reply = async (url) => {
		const asked = url.searchParams.get('generator') ?? url.searchParams.get('action');
		if (asked === broken) return new Response(null, { status: 500 });
		if (asked === 'wbsearchentities') return Response.json({ search: [{ id: 'Q3123', label: 'Io' }] });
		return Response.json({ query: { pages: asked === 'prefixsearch' ? [io] : [{ index: 1, title: 'Io (moon)', pageprops: { wikibase_item: 'Q3123' } }] } });
	};
	return Effect.gen(function*() {
		const failure = yield* Effect.flip(createReader(yield* Network).searchNames('Io'));
		expect(failure._tag).toBe('Transport');
		expect(failure.message).toMatch(/answered 500/);
	}).pipe(Effect.provide(Network.layerTest(reply)));
});

it.effect.each([{ status: 504, stepwise: true }, { status: 500, stepwise: false }])('asks step by step only when the one-step membership query runs out of time ($status)', ({ status, stepwise }) => {
	const fact: ItemFact = { kind: 'item', p: 'P31', t: 'P279', v: 'Q5' };
	const entity = (id: string) => ({ type: 'uri', value: `http://www.wikidata.org/entity/${id}` });
	const asked: string[] = [];
	const reply: Reply = async (_url, init) => {
		const query = init.body instanceof URLSearchParams ? init.body.get('query') ?? '' : '';
		const select = query.slice(query.indexOf('SELECT'), query.indexOf(' WHERE'));
		asked.push(select);
		if (select === 'SELECT DISTINCT ?x ?a') return new Response(null, { status });
		if (select === 'SELECT ?x ?m') return Response.json({ results: { bindings: [{ x: entity('Q1'), m: entity('Q5') }] } });
		return Response.json({ results: { bindings: [{ m: entity('Q5'), a: entity('Q5') }] } });
	};
	return Effect.gen(function*() {
		const result = yield* createReader(yield* Network).test([fact], ['Q1', 'Q2'], new Map([['Q1', 0], ['Q2', 1]]));
		if (stepwise) {
			expect(asked).toEqual(['SELECT DISTINCT ?x ?a', 'SELECT ?x ?m', 'SELECT ?m ?a']);
			expect([getBit(result.bits.get(fact)!, 0), getBit(result.bits.get(fact)!, 1)]).toEqual([1, 0]);
			expect(result.failed.size).toBe(0);
		} else {
			expect(asked).toEqual(['SELECT DISTINCT ?x ?a']);
			expect([...result.failed]).toEqual([fact]);
		}
	}).pipe(Effect.provide(Network.layerTest(reply)));
});
