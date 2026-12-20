import { expect, it } from '@effect/vitest';
import * as Arr from 'effect/Array';
import * as Clock from 'effect/Clock';
import type * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as Order from 'effect/Order';
import * as PlatformError from 'effect/PlatformError';
import * as Ref from 'effect/Ref';
import * as Sink from 'effect/Sink';
import * as HttpClient from 'effect/http/HttpClient';
import * as HttpClientResponse from 'effect/http/HttpClientResponse';
import * as TestClock from 'effect/testing/TestClock';
import { Wikimedia, type WikimediaError } from './wikimedia.ts';

const DIR = '/raw';
const TSV = '?x\n<http://www.wikidata.org/entity/Q1>\n';
const LEAD = '{"query":{"pages":[{"title":"Moon","extract":"The Moon is Earth’s only natural satellite."}]}}';

/** A filesystem held in memory, so every step the tests wait on runs on Effect's scheduler. */
const memoryFiles = Effect.gen(function* () {
	const files = yield* Ref.make(new Map<string, string>());
	const missing = (method: string, path: string) => PlatformError.systemError({ _tag: 'NotFound', module: 'FileSystem', method, pathOrDescriptor: path });
	const write = (path: string, text: string) => Ref.update(files, (all) => new Map(all).set(path, text));
	const read = (method: string, path: string) => Ref.get(files).pipe(Effect.flatMap((all) => {
		const text = all.get(path);
		return text === undefined ? Effect.fail(missing(method, path)) : Effect.succeed(text);
	}));
	const layer = FileSystem.layerNoop({
		exists: (path) => Ref.get(files).pipe(Effect.map((all) => all.has(path))),
		makeDirectory: () => Effect.void,
		readFileString: (path) => read('readFileString', path),
		writeFileString: write,
		sink: (path) => Sink.forEach((chunk) => Ref.get(files).pipe(Effect.flatMap((all) => write(path, (all.get(path) ?? '') + new TextDecoder().decode(chunk))))),
		rename: (from, to) => read('rename', from).pipe(Effect.flatMap((text) => Ref.update(files, (all) => {
			const next = new Map(all).set(to, text);
			next.delete(from);
			return next;
		}))),
		remove: (path) => Ref.update(files, (all) => {
			const next = new Map(all);
			next.delete(path);
			return next;
		}),
	});
	return { layer, names: Ref.get(files).pipe(Effect.map((all) => Arr.sort(all.keys(), Order.String))) };
});

/** An HTTP client that answers requests with the given replies in order and records when each started. */
const scriptedServer = (replies: ReadonlyArray<() => Response>) => Effect.gen(function* () {
	const starts = yield* Ref.make<ReadonlyArray<number>>([]);
	const layer = Layer.succeed(HttpClient.HttpClient, HttpClient.make((request) => Effect.gen(function* () {
		const now = yield* Clock.currentTimeMillis;
		const index = (yield* Ref.getAndUpdate(starts, (all) => [...all, now])).length;
		const reply = replies[index];
		if (reply === undefined) return yield* Effect.die(new Error(`Unexpected request ${index + 1}`));
		return HttpClientResponse.fromWeb(request, reply());
	})));
	return { layer, starts: Ref.get(starts) };
});

/** Runs a download program against both doubles, advancing the test clock by `wait` while it runs. */
const download = Effect.fnUntraced(function* <A>(program: Effect.Effect<A, WikimediaError, Wikimedia>, replies: ReadonlyArray<() => Response>, ...waits: ReadonlyArray<Duration.Input>) {
	const files = yield* memoryFiles;
	const server = yield* scriptedServer(replies);
	const fiber = yield* program.pipe(
		Effect.provide(Wikimedia.layerNoDeps.pipe(Layer.provide(server.layer), Layer.provide(files.layer))),
		Effect.exit,
		Effect.forkChild
	);
	for (const wait of waits) yield* TestClock.adjust(wait);
	return { exit: yield* Fiber.join(fiber), starts: yield* server.starts, files: yield* files.names };
});

const tsv = Effect.fnUntraced(function* (name: string) {
	return yield* (yield* Wikimedia).tsv(DIR, name, 'SELECT ?x WHERE {}');
});
const lead = Effect.fnUntraced(function* (name: string) {
	return yield* (yield* Wikimedia).wikipedia(DIR, name, { action: 'query', titles: 'Moon' });
});
const message = <A>(exit: Exit.Exit<A, WikimediaError>) => (Exit.isFailure(exit) ? String(exit.cause) : 'succeeded');

it.effect('retries a busy query service once, then saves the whole answer and reuses it', () => Effect.gen(function* () {
	const { exit, starts, files } = yield* download(Effect.andThen(tsv('a'), tsv('a')), [() => new Response('busy', { status: 503 }), () => new Response(TSV)], '5 seconds');
	expect(message(exit)).toBe('succeeded');
	expect(starts).toEqual([0, 5000]);
	expect(files).toEqual(['/raw/a.tsv']);
}));

it.effect('does not retry a query that timed out at the gateway', () => Effect.gen(function* () {
	const { exit, starts, files } = yield* download(tsv('b'), [() => new Response('gateway timeout', { status: 504 }), () => new Response(TSV)], '1 minute');
	expect(message(exit)).toContain('b: 504 gateway timeout');
	expect(starts).toHaveLength(1);
	expect(files).toEqual([]);
}));

it.effect('retries an answer cut off mid-row once and never leaves a partial file', () => Effect.gen(function* () {
	const { exit, starts, files } = yield* download(tsv('c'), [() => new Response('?x\n<http://www'), () => new Response('?x\n<http://www')], '1 minute');
	expect(message(exit)).toContain('c: answer cut off');
	expect(starts).toHaveLength(2);
	expect(files).toEqual([]);
}));

it.effect('spaces actual query starts by 350 ms', () => Effect.gen(function* () {
	const { exit, starts } = yield* download(Effect.all([tsv('d'), tsv('e'), tsv('f')], { concurrency: 'unbounded' }), [() => new Response(TSV), () => new Response(TSV), () => new Response(TSV)], '350 millis', '350 millis');
	expect(message(exit)).toBe('succeeded');
	expect(starts).toEqual([0, 350, 700]);
}));

it.effect('waits out a lagged database, then saves the answer and reuses it', () => Effect.gen(function* () {
	const lagged = () => new Response('{"error":{"code":"maxlag","info":"Waiting"}}', { headers: { 'MediaWiki-API-Error': 'maxlag' } });
	const { exit, starts, files } = yield* download(Effect.andThen(lead('g'), lead('g')), [lagged, () => new Response(LEAD)], '5 seconds');
	expect(Exit.isSuccess(exit) && exit.value.query?.pages?.[0]?.title).toBe('Moon');
	expect(starts).toEqual([0, 5000]);
	expect(files).toEqual(['/raw/g.json']);
}));

it.effect('reports an Action API error without saving it', () => Effect.gen(function* () {
	const { exit, files } = yield* download(lead('h'), [() => new Response('{"error":{"code":"badvalue","info":"Bad value"}}')], '1 second');
	expect(message(exit)).toContain('h: badvalue Bad value');
	expect(files).toEqual([]);
}));
