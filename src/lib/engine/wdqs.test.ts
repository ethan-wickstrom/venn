import { expect, it } from '@effect/vitest';
import { vi } from 'vitest';
import * as Clock from 'effect/Clock';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as PubSub from 'effect/PubSub';
import * as S from 'effect/Schema';
import * as SchemaGetter from 'effect/SchemaGetter';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as HttpClient from 'effect/http/HttpClient';
import * as TestClock from 'effect/testing/TestClock';
import { Network, Unreachable, type Notice, type Reply } from './net.ts';
import { Pacer, SITE_AGENT } from './wdqs.ts';

/** Lets the bodies of answered requests, which fetch's Response reads with real Promises, arrive before the test clock moves. */
const idle = TestClock.withLive(Effect.yieldNow);
/** Subscribes to notices and returns an effect that drains every notice published so far. */
const openNotices = (notices: PubSub.PubSub<Notice>) => PubSub.subscribe(notices).pipe(Effect.map((heard) => Effect.gen(function*() {
	const waiting = yield* PubSub.remaining(heard);
	return waiting > 0 ? yield* PubSub.takeAll(heard) : [];
})));
/** A fake whose nth request, counted from 0, `answer` answers, and how many requests it has had. */
const inTurn = (answer: (nth: number) => Effect.Effect<Response, Unreachable>) => {
	const requests = { count: 0 };
	const reply: Reply = () => Effect.suspend(() => {
		const nth = requests.count;
		requests.count = nth + 1;
		return answer(nth);
	});
	return { reply, requests };
};
const noRows = () => Effect.succeed(Response.json({ results: { bindings: [] } }));
/** The time each request starts, on the clock the test runs on. */
const startTimes = (answer: (nth: number) => Response) => {
	const starts: Array<number> = [];
	const reply: Reply = () => Effect.gen(function*() {
		const now = yield* Clock.currentTimeMillis;
		starts.push(now);
		return answer(starts.length - 1);
	});
	return { reply, starts };
};

const failed: Notice = { _tag: 'Slow', text: 'One lookup failed. I’m continuing with the answers I have.' };
const tooLong: Notice = { _tag: 'Slow', text: 'One lookup took too long. I’m continuing with the answers I have.' };

it.effect.each([
	{ body: '{}', message: /Missing key/u, said: [failed] },
	{ body: '{', message: /JSON|property name/iu, said: [failed] },
	{ body: '{"results":{"bindings":[{}]}}', message: /row 0 of the answer does not bind \?x/u, said: [] }
])('reports a shared WDQS failure for $body and lets the next read recover', ({ body, message, said }) => {
	const { reply, requests } = inTurn((nth) => (nth === 0 ? Effect.succeed(new Response(body)) : noRows()));
	return Effect.gen(function*() {
		const client = yield* Network;
		const drain = yield* openNotices(client.notices);
		const read = () => client.sparql('same', ['x']);
		const [first, second] = yield* Effect.all([Effect.flip(read()), Effect.flip(read())], { concurrency: 'unbounded' });
		expect(first.message).toMatch(message);
		expect(second).toBe(first);
		const notices = yield* drain;
		expect(notices).toEqual(said);
		expect(requests.count).toBe(1);
		const rows = yield* read();
		expect(rows).toEqual([]);
		const again = yield* read();
		expect(again).toBe(rows);
		expect(requests.count).toBe(2);
	}).pipe(Effect.provide(Network.layerTest(reply)));
});

it.effect('shares a fetched GET across overlapping and later reads', () => {
	const { reply, requests } = inTurn(() => Effect.succeed(Response.json({ n: 1 })));
	const shape = S.Struct({ n: S.Finite });
	return Effect.gen(function*() {
		const client = yield* Network;
		const read = () => client.get('https://example.org/', shape);
		const [first, second] = yield* Effect.all([read(), read()], { concurrency: 'unbounded' });
		expect(first).toEqual({ n: 1 });
		expect(second).toEqual(first);
		const later = yield* read();
		expect(later).toEqual(first);
		expect(requests.count).toBe(1);
	}).pipe(Effect.provide(Network.layerTest(reply)));
});

it.effect('shares a body that does not decode, then fetches once more and keeps the success', () => {
	const { reply, requests } = inTurn((nth) => Effect.succeed(Response.json(nth === 0 ? {} : { ok: true })));
	const shape = S.Struct({ ok: S.Literal(true) });
	return Effect.gen(function*() {
		const client = yield* Network;
		const read = () => client.get('https://example.org/', shape);
		const [first, second] = yield* Effect.all([Effect.flip(read()), Effect.flip(read())], { concurrency: 'unbounded' });
		expect([first._tag, second._tag]).toEqual(['InvalidAnswer', 'InvalidAnswer']);
		expect(requests.count).toBe(1);
		const recovered = yield* read();
		expect(recovered).toEqual({ ok: true });
		const kept = yield* read();
		expect(kept).toEqual({ ok: true });
		expect(requests.count).toBe(2);
	}).pipe(Effect.provide(Network.layerTest(reply)));
});

it.effect('decodes one response for different readers without evicting a newer successful read', () => {
	const { reply, requests } = inTurn((nth) => Effect.succeed(Response.json(nth + 1)));
	const url = 'https://example.org/';
	const text = S.Finite.pipe(S.decodeTo(S.String, {
		decode: SchemaGetter.transform(String),
		encode: SchemaGetter.transform(Number)
	}));
	return Effect.gen(function*() {
		const client = yield* Network;
		const gate = yield* Deferred.make<void>();
		// A reader whose decoding finishes only when the test says, and then refuses the body.
		const slow = S.Finite.pipe(S.decodeTo(S.Finite, {
			decode: SchemaGetter.checkEffect(() => Deferred.await(gate).pipe(Effect.as('late'))),
			encode: SchemaGetter.passthrough()
		}));
		const late = yield* Effect.forkChild(Effect.flip(client.get(url, slow)), { startImmediately: true });
		const first = yield* client.get(url, text);
		expect(first).toBe('1');
		const refused = yield* Effect.flip(client.get(url, S.String));
		expect(refused._tag).toBe('InvalidAnswer');
		const second = yield* client.get(url, S.Finite);
		expect(second).toBe(2);
		yield* Deferred.done(gate, Exit.void);
		const lateFailure = yield* Fiber.join(late);
		expect(lateFailure.message).toMatch(/late/u);
		const kept = yield* client.get(url, text);
		expect(kept).toBe('2');
		expect(requests.count).toBe(2);
	}).pipe(Effect.provide(Network.layerTest(reply)));
});

it.effect('shares a failed query with duplicate reads and lets a later read ask again', () => Effect.gen(function*() {
	const gate = yield* Deferred.make<void>();
	const { reply, requests } = inTurn((nth) => (nth === 0
		? Deferred.await(gate).pipe(Effect.andThen(Effect.fail(Unreachable.make({ message: 'Failed to fetch' }))))
		: noRows()));
	yield* Effect.gen(function*() {
		const client = yield* Network;
		const read = () => client.sparql('same', []);
		const firstFiber = yield* Effect.forkChild(Effect.flip(read()), { startImmediately: true });
		const secondFiber = yield* Effect.forkChild(Effect.flip(read()), { startImmediately: true });
		yield* Deferred.done(gate, Exit.void);
		const [first, second] = yield* Effect.all([Fiber.join(firstFiber), Fiber.join(secondFiber)], { concurrency: 'unbounded' });
		expect(first._tag).toBe('Transport');
		expect(second).toBe(first);
		expect(requests.count).toBe(1);
		const recovered = yield* read();
		expect(recovered).toEqual([]);
		const kept = yield* read();
		expect(kept).toEqual([]);
		expect(requests.count).toBe(2);
	}).pipe(Effect.provide(Network.layerTest(reply)));
}));

it.effect('paces distinct starts including retries, rechecks the pause and shares duplicate reads', () => {
	const { reply, starts } = startTimes((nth) => (nth === 0 ? new Response(null, { status: 429 }) : Response.json({ results: { bindings: [] } })));
	return Effect.gen(function*() {
		const client = yield* Network;
		const first = yield* Effect.forkChild(client.sparql('first', []));
		const duplicate = yield* Effect.forkChild(client.sparql('first', []));
		const queued = yield* Effect.forkChild(client.sparql('second', []).pipe(Effect.flip));
		yield* idle;
		yield* TestClock.adjust(350);
		yield* idle;
		const paused = yield* Fiber.join(queued);
		expect(paused._tag).toBe('Paused');
		yield* TestClock.adjust(4650);
		yield* idle;
		const firstRows = yield* Fiber.join(first);
		const duplicateRows = yield* Fiber.join(duplicate);
		expect([firstRows, duplicateRows]).toEqual([[], []]);
		const more = yield* Effect.forkChild(Effect.all([client.sparql('second', []), client.sparql('third', [])], { concurrency: 'unbounded' }));
		yield* idle;
		yield* TestClock.adjust(350);
		yield* idle;
		yield* TestClock.adjust(350);
		yield* idle;
		const moreRows = yield* Fiber.join(more);
		expect(moreRows).toEqual([[], []]);
		expect(starts).toEqual([0, 5000, 5350, 5700]);
	}).pipe(Effect.provide(Network.layerTest(reply, Pacer.layer)));
});

it.effect.each([
	{ status: 400, failure: 'Transport' },
	{ status: 415, failure: 'Transport' },
	{ status: 504, failure: 'TooSlow' }
])('keeps HTTP $status distinct from an empty graph answer and permits a later read', ({ status, failure }) => {
	const calls: Array<readonly [string, string | null]> = [];
	const reply: Reply = (url, init) => {
		if (!(init.body instanceof URLSearchParams)) return Effect.die(new TypeError('Expected a form body'));
		calls.push([url.href, init.body.get('timeout')]);
		return Effect.succeed(calls.length === 1 ? new Response(null, { status }) : Response.json({ results: { bindings: [] } }));
	};
	return Effect.gen(function*() {
		const client = yield* Network;
		const refused = yield* Effect.flip(client.sparql('same', [], 3500));
		expect(refused._tag).toBe(failure);
		expect(calls).toEqual([['https://query-next.wikidata.org/sparql', '3500ms']]);
		const rows = yield* client.sparql('same', []);
		expect(rows).toEqual([]);
	}).pipe(Effect.provide(Network.layerTest(reply)));
});

it.effect('starts a query’s deadline after its turn comes', () => {
	const { reply } = inTurn(noRows);
	return Effect.gen(function*() {
		const client = yield* Network;
		const first = yield* Effect.forkChild(client.sparql('first', []));
		const second = yield* Effect.forkChild(client.sparql('second', [], 100).pipe(Effect.exit));
		yield* idle;
		yield* TestClock.adjust(350);
		yield* idle;
		const firstRows = yield* Fiber.join(first);
		expect(firstRows).toEqual([]);
		const secondExit = yield* Fiber.join(second);
		expect(secondExit).toMatchObject({ _tag: 'Success', value: [] });
	}).pipe(Effect.provide(Network.layerTest(reply, Pacer.layer)));
});

it.effect('waits as long as a busy service asks, then asks it again', () => {
	const { reply, starts } = startTimes((nth) => (nth === 0
		? new Response(null, { status: 429, headers: { 'retry-after': '2' } })
		: Response.json({ results: { bindings: [] } })));
	return Effect.gen(function*() {
		const client = yield* Network;
		const read = yield* Effect.forkChild(client.sparql('SELECT ?n {}', []));
		yield* idle;
		yield* TestClock.adjust(1999);
		yield* idle;
		expect(starts).toEqual([0]);
		yield* TestClock.adjust(1);
		yield* idle;
		const rows = yield* Fiber.join(read);
		expect(rows).toEqual([]);
		expect(starts).toEqual([0, 2000]);
	}).pipe(Effect.provide(Network.layerTest(reply)));
});

it.effect.each([
	{ status: 429, headers: {}, delay: 5000 },
	{ status: 503, headers: { 'retry-after': 'invalid' }, delay: 5000 },
	{ status: 200, json: { error: { code: 'maxlag' } }, headers: {}, delay: 5000 },
	{ status: 200, json: { error: { code: 'ratelimited' } }, headers: { 'retry-after': '17' }, delay: 17000 }
])('fails search and reads fast while a host is paused, then resumes: %o', (refusal) => {
	const asked: Array<string> = [];
	const reply: Reply = (url) => Effect.sync(() => {
		asked.push(url.href);
		return asked.length > 1 ? Response.json({}) : Response.json(refusal.json ?? null, { status: refusal.status, headers: refusal.headers });
	});
	const url = 'https://www.wikidata.org/w/api.php';
	const anything = S.Record(S.String, S.Unknown);
	return Effect.gen(function*() {
		const client = yield* Network;
		const throttled = yield* Effect.flip(client.api({ search: 'Io' }, anything));
		expect(throttled._tag).not.toBe('Paused');
		const read = yield* Effect.flip(client.get(url, anything));
		expect(read._tag).toBe('Paused');
		const search = yield* Effect.flip(client.search(url, anything));
		expect(search._tag).toBe('Paused');
		const elsewhere = yield* client.search('https://en.wikipedia.org/w/api.php', anything);
		expect(elsewhere).toEqual({});
		expect(asked).toHaveLength(2);
		yield* TestClock.adjust(refusal.delay - 1);
		const still = yield* Effect.flip(client.search(url, anything));
		expect(still._tag).toBe('Paused');
		yield* TestClock.adjust(1);
		const resumedRead = yield* client.get(url, anything);
		expect(resumedRead).toEqual({});
		const resumedSearch = yield* client.search(url, anything);
		expect(resumedSearch).toEqual({});
		expect(asked).toHaveLength(4);
	}).pipe(Effect.provide(Network.layerTest(reply)));
});

it.effect.each([
	{ optional: true, said: [] },
	{ optional: false, said: [tooLong] }
])('stops a query at its deadline, interrupts the request and allows a later read (optional: $optional)', ({ optional, said }) => {
	const interrupted = { count: 0 };
	const reply: Reply = () => (interrupted.count > 0
		? noRows()
		: Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => {
			interrupted.count += 1;
		}))));
	return Effect.gen(function*() {
		const client = yield* Network;
		const drain = yield* openNotices(client.notices);
		const read = yield* Effect.forkChild(client.sparql('SELECT ?n {}', [], 100, optional).pipe(Effect.flip));
		yield* idle;
		yield* TestClock.adjust(100);
		const failure = yield* Fiber.join(read);
		expect(failure._tag).toBe('TooSlow');
		expect(interrupted.count).toBe(1);
		const notices = yield* drain;
		expect(notices).toEqual(said);
		const rows = yield* client.sparql('SELECT ?n {}', [], 100, optional);
		expect(rows).toEqual([]);
	}).pipe(Effect.provide(Network.layerTest(reply)));
});

// Pacer stays instead of effect/persistence/RateLimiter: fixed-window and token-bucket limiters compute
// per-request delays up front, so timers queued before a tab suspends all expire together on wake and release
// a burst. Pacer serializes starts behind one permit and reads the clock again after each sleep wakes.
it.effect('does not burst queued queries when a suspended tab wakes after a long sleep', () => Effect.gen(function*() {
	const base = yield* TestClock.testClockWith((clock) => Effect.succeed(clock));
	let suspendedMs = 0;
	const now = () => base.currentTimeMillisUnsafe() + suspendedMs;
	const suspendedClock: Clock.Clock = {
		currentTimeMillisUnsafe: now,
		currentTimeMillis: Effect.sync(now),
		currentTimeNanosUnsafe: () => BigInt(now()) * BigInt(1_000_000),
		currentTimeNanos: Effect.sync(() => BigInt(now()) * BigInt(1_000_000)),
		monotonicTimeNanosUnsafe: () => BigInt(now()) * BigInt(1_000_000),
		monotonicTimeNanos: Effect.sync(() => BigInt(now()) * BigInt(1_000_000)),
		sleep: (duration) => base.sleep(duration)
	};
	const { reply, starts } = startTimes(() => Response.json({ results: { bindings: [] } }));
	yield* Effect.gen(function*() {
		const client = yield* Network;
		const first = yield* Effect.forkChild(client.sparql('one', []));
		const second = yield* Effect.forkChild(client.sparql('two', []));
		const third = yield* Effect.forkChild(client.sparql('three', []));
		const fourth = yield* Effect.forkChild(client.sparql('four', []));
		yield* Fiber.join(first);
		yield* base.withLive(Effect.yieldNow);
		expect(starts).toEqual([0]);
		// Only request 2 holds a timer; requests 3 and 4 wait on the semaphore instead of pre-reserving slots.
		expect(base.stateUnsafe().sleeps).toHaveLength(1);
		// Shifting the clock by 10_000 - 350 simulates a 10-second tab suspension where request 2's 350 ms
		// timer does not wake until wall time is already 10_000. Step to the exact wake instant (350 ms), then
		// check 349 ms later (still silent) and 1 ms after that (starts at 10_350).
		suspendedMs = 10_000 - 350;
		yield* base.adjust(350);
		yield* base.withLive(Effect.yieldNow);
		expect(starts).toEqual([0, 10_000]);
		yield* base.adjust(349);
		yield* base.withLive(Effect.yieldNow);
		expect(starts).toEqual([0, 10_000]);
		yield* base.adjust(1);
		yield* base.withLive(Effect.yieldNow);
		expect(starts).toEqual([0, 10_000, 10_350]);
		yield* base.adjust(350);
		yield* base.withLive(Effect.yieldNow);
		yield* Effect.all([Fiber.join(second), Fiber.join(third), Fiber.join(fourth)], { concurrency: 'unbounded' });
		expect(starts).toEqual([0, 10_000, 10_350, 10_700]);
	}).pipe(
		Effect.provide(Network.layerTest(reply, Pacer.layer)),
		Effect.provideService(Clock.Clock, suspendedClock)
	);
}));

it.effect('deduplicates SPARQL reads by (columns, query, limitMs) and emits Slow per caller optionality', () => Effect.gen(function*() {
	const gate = yield* Deferred.make<void>();
	const x = { type: 'uri', value: 'http://www.wikidata.org/entity/Q1' };
	const e = { type: 'uri', value: 'http://www.wikidata.org/entity/Q2' };
	const { reply, requests } = inTurn((nth) => (nth === 0
		? Deferred.await(gate).pipe(Effect.as(Response.json({ results: { bindings: [{ x }] } })))
		: Effect.succeed(Response.json({ results: { bindings: [{ x, e }] } }))));
	yield* Effect.gen(function*() {
		const client = yield* Network;
		const firstFiber = yield* Effect.forkChild(client.sparql('same', ['x'], 30000, true), { startImmediately: true });
		const secondFiber = yield* Effect.forkChild(client.sparql('same', ['x'], 30000, false), { startImmediately: true });
		yield* Deferred.done(gate, Exit.void);
		const [first, second] = yield* Effect.all([Fiber.join(firstFiber), Fiber.join(secondFiber)], { concurrency: 'unbounded' });
		expect(second).toBe(first);
		expect(requests.count).toBe(1);
		const repeated = yield* client.sparql('same', ['x'], 30000, false);
		expect(repeated).toBe(first);
		expect(requests.count).toBe(1);
		const distinctColumns = yield* client.sparql('same', ['x', 'e'], 30000, false);
		expect(distinctColumns).toEqual([{ x, e }]);
		expect(distinctColumns).not.toBe(first);
		expect(requests.count).toBe(2);
	}).pipe(Effect.provide(Network.layerTest(reply)));
}));

it.effect('isolates mismatched limitMs budgets and preserves required Slow notices across shared lookups', () => Effect.gen(function*() {
	const x = { type: 'uri', value: 'http://www.wikidata.org/entity/Q1' };
	const { reply: slowThenOk, requests: budgetRequests } = inTurn(() =>
		Effect.sleep(Duration.millis(1500)).pipe(Effect.as(Response.json({ results: { bindings: [{ x }] } })))
	);
	yield* Effect.gen(function*() {
		const client = yield* Network;
		const shortFiber = yield* Effect.forkChild(client.sparql('budget', ['x'], 1000, true).pipe(Effect.exit), { startImmediately: true });
		const longFiber = yield* Effect.forkChild(client.sparql('budget', ['x'], 30000, false), { startImmediately: true });
		yield* TestClock.adjust(Duration.millis(1000));
		const shortExit = yield* Fiber.join(shortFiber);
		expect(Exit.isFailure(shortExit)).toBe(true);
		yield* TestClock.adjust(Duration.millis(500));
		const rows = yield* Fiber.join(longFiber);
		expect(rows).toEqual([{ x }]);
		expect(budgetRequests.count).toBe(2);
	}).pipe(Effect.provide(Network.layerTest(slowThenOk)));

	yield* Effect.scoped(Effect.gen(function*() {
		const client = yield* Network;
		const sub = yield* PubSub.subscribe(client.notices);
		const optionalFiber = yield* Effect.forkChild(client.sparql('shared-slow', ['x'], 1000, true).pipe(Effect.exit), { startImmediately: true });
		const requiredFiber = yield* Effect.forkChild(client.sparql('shared-slow', ['x'], 1000, false).pipe(Effect.exit), { startImmediately: true });
		yield* TestClock.adjust(Duration.millis(1000));
		const [optionalExit, requiredExit] = yield* Effect.all([Fiber.join(optionalFiber), Fiber.join(requiredFiber)], { concurrency: 'unbounded' });
		expect(Exit.isFailure(optionalExit)).toBe(true);
		expect(Exit.isFailure(requiredExit)).toBe(true);
		const notices = yield* PubSub.takeUpTo(sub, 10);
		expect(notices).toEqual([{ _tag: 'Slow', text: 'One lookup took too long. I’m continuing with the answers I have.' }]);
	})).pipe(Effect.provide(Network.layerTest(() => Effect.never)));
}));

it.effect('omits trace propagation headers and sends only CORS-permitted headers across Network.layerTest and Network.live', () => Effect.gen(function*() {
	const checkHeaders = (label: string, url: string, names: ReadonlyArray<string>, apiUserAgent: string | null) => {
		const sorted = [...names].sort();
		expect(sorted, `${label} ${url}`).not.toContain('b3');
		expect(sorted, `${label} ${url}`).not.toContain('traceparent');
		const allowed = new URL(url).hostname === 'query-next.wikidata.org'
			? ['accept', 'api-user-agent', 'content-type']
			: ['api-user-agent'];
		expect(sorted, `${label} ${url}`).toEqual(allowed);
		expect(apiUserAgent, `${label} ${url}`).toBe(SITE_AGENT);
	};
	const responseFor = (url: string) => new URL(url).hostname === 'query-next.wikidata.org'
		? Response.json({ results: { bindings: [] } })
		: Response.json({ ok: true });
	const anything = S.Record(S.String, S.Unknown);

	const testCalls: Array<{ readonly url: string; readonly names: ReadonlyArray<string>; readonly agent: string | null }> = [];
	const reply: Reply = (url, init) => {
		testCalls.push({
			url: url.href,
			names: [...new Headers(init.headers).keys()],
			agent: init.headers['api-user-agent'] ?? null
		});
		return Effect.succeed(responseFor(url.href));
	};
	yield* Effect.gen(function*() {
		const client = yield* Network;
		yield* client.sparql('SELECT ?x WHERE {}', []);
		yield* client.api({ action: 'wbsearchentities', search: 'Io' }, anything);
		yield* client.search('https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*', anything);
		yield* client.get('https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*&prop=categories', anything);
	}).pipe(
		Effect.withSpan('outer-test'),
		Effect.provideService(HttpClient.TracerPropagationEnabled, true),
		Effect.provide(Network.layerTest(reply))
	);
	expect(testCalls).toHaveLength(4);
	for (const call of testCalls) checkHeaders('layerTest', call.url, call.names, call.agent);

	const liveCalls: Array<{ readonly url: string; readonly names: ReadonlyArray<string>; readonly agent: string | null }> = [];
	const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
		const headers = new Headers(init?.headers);
		liveCalls.push({
			url,
			names: [...headers.keys()],
			agent: headers.get('api-user-agent')
		});
		return Promise.resolve(responseFor(url));
	});
	yield* Effect.gen(function*() {
		const client = yield* Network;
		yield* client.sparql('SELECT ?x WHERE {}', []);
		yield* client.api({ action: 'wbsearchentities', search: 'Io' }, anything);
		yield* client.search('https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*', anything);
		yield* client.get('https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*&prop=categories', anything);
	}).pipe(
		Effect.withSpan('outer-live'),
		Effect.provideService(HttpClient.TracerPropagationEnabled, true),
		Effect.provide(Network.live),
		Effect.provideService(HttpClient.TracerPropagationEnabled, true),
		Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch),
		Effect.ensuring(Effect.sync(() => { spy.mockRestore(); }))
	);
	expect(liveCalls).toHaveLength(4);
	for (const call of liveCalls) checkHeaders('live', call.url, call.names, call.agent);
}));
