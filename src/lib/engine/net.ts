import * as Cache from 'effect/Cache';
import * as Context from 'effect/Context';
import * as Layer from 'effect/Layer';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Fiber from 'effect/Fiber';
import * as Match from 'effect/Match';
import * as Effect from 'effect/Effect';
import * as Semaphore from 'effect/Semaphore';
import { selectResults, type Row } from './responses.ts';
import { SITE_AGENT, SPARQL as endpoint } from './wdqs.ts';

export const PREFIXES = [
	'PREFIX wd: <http://www.wikidata.org/entity/>',
	'PREFIX wdt: <http://www.wikidata.org/prop/direct/>',
	'PREFIX p: <http://www.wikidata.org/prop/>',
	'PREFIX ps: <http://www.wikidata.org/prop/statement/>',
	'PREFIX pq: <http://www.wikidata.org/prop/qualifier/>',
	'PREFIX skos: <http://www.w3.org/2004/02/skos/core#>',
	'PREFIX wikibase: <http://wikiba.se/ontology#>',
	'PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>',
	'PREFIX schema: <http://schema.org/>',
].join('\n');

export const API = 'https://www.wikidata.org/w/api.php';

/** A solution that binds every variable in K. */
export type Bound<K extends keyof Row> = Row & Required<Pick<Row, K>>;

/** The rows, if every one binds every variable in need, else an Error that names the first one missing. */
function bound<K extends keyof Row>(rows: readonly Row[], need: readonly K[]): Bound<K>[] | Error {
	const has = (row: Row): row is Bound<K> => need.every((k) => row[k] !== undefined);
	const out: Bound<K>[] = [];
	for (const row of rows) {
		if (!has(row)) return new Error(`row ${out.length} of the answer does not bind ?${need.find(k => row[k] === undefined)}`);
		out.push(row);
	}
	return out;
}

export class TooSlow extends Error { constructor(message = 'ran out of time') { super(message); this.name = 'TooSlow'; } }

const late = (e: unknown) => e !== null && typeof e === 'object' && 'name' in e && (e.name === 'TimeoutError' || e.name === 'AbortError');

/** What the engine does outside itself. Its caller gives each one, so the engine reaches for none. */
export interface Platform {
	fetch: typeof fetch;
	beforeQuery?(): Promise<void>;
	wait(ms: number): Promise<void>;
}

export interface ClientOptions {
	headers?: Record<string, string>;
	parallel?: number;
	onSlow?: (text: string, recovered?: boolean) => void;
}

function throttled(error: unknown) {
	return error !== null && typeof error === 'object' && 'code' in error &&
		(error.code === 'maxlag' || error.code === 'ratelimited');
}

type Read = { url: string } | { query: string; need: readonly (keyof Row)[]; limitMs: number; optional: boolean };
export type Failure =
	| { _tag: 'Transport'; cause: Error }
	| { _tag: 'Deadline'; cause: Error }
	| { _tag: 'InvalidAnswer'; cause: Error }
	| { _tag: 'Paused'; cause: Error };

type Decoder<T> = (body: unknown) => T;
interface Decoded<T> { parse: Decoder<T>; result: Effect.Effect<T, Failure> }
type Answer = { columns: string; rows: Row[] } | { body: unknown; decoded: WeakMap<Decoder<unknown>, Decoded<unknown>> };

function matches<T>(entry: Decoded<unknown>, parse: Decoder<T>): entry is Decoded<T> {
	return entry.parse === parse;
}

function binds<K extends keyof Row>(answer: Answer, need: readonly K[]): answer is { columns: string; rows: Bound<K>[] } {
	return 'columns' in answer && answer.columns === need.join(',');
}

const Lookup = Context.Service<Effect.Effect<Answer, Failure>>('engine/Lookup');
export const recover = <A>(read: Effect.Effect<A, Failure>) => Effect.catch(read, failure => Effect.succeed(failure.cause));

export const createClient = Effect.fnUntraced(function*({ fetch, wait, beforeQuery }: Platform, { headers = {}, parallel = 3, onSlow = () => {} }: ClientOptions = {}) {
	const owner = yield* Effect.scope;
	const slots = Semaphore.makeUnsafe(parallel);
	const memo = yield* Cache.makeWith((_: string) => Lookup.use(task => slots.withPermit(task)), {
		capacity: Infinity,
		requireServicesAt: 'lookup',
		timeToLive: exit => Match.value(exit).pipe(
			Match.tag('Success', () => Infinity),
			Match.tag('Failure', () => 0),
			Match.exhaustive
		)
	});

	// A rate limit applies to the host, including queued work, not just the query that hit it.
	const cooling = new Map<string, Promise<void>>();
	function pause(url: string, response: Response, minimum = 1000) {
		const host = new URL(url).host;
		const value = response.headers?.get('retry-after');
		const ms = value && !/^\d+$/.test(value) ? Date.parse(value) - Date.now() : Number(value) * 1000;
		const delay = Math.max(minimum, ms > 0 ? ms : 5000);
		const gate = Promise.all([cooling.get(host), wait(delay)]).then(() => {
			if (cooling.get(host) === gate) cooling.delete(host);
		});
		cooling.set(host, gate);
		return { gate, delay };
	}

	function background<T>(key: string, read: Read, use: (answer: Answer) => Effect.Effect<T, Failure>): Effect.Effect<T, Failure> {
		const lookup = Effect.gen(function*() {
			const graph = 'query' in read;
			const url = graph ? endpoint : read.url;
			const host = new URL(url).host;
			const limit = graph ? read.limitMs : 8000;
			const paused = new Error(graph ? 'Wikidata query service paused' : `${host} did not answer`);
			const failed = (cause: unknown): Failure => {
				if (graph && (cause instanceof TooSlow || late(cause))) {
					return { _tag: 'Deadline', cause: new TooSlow() };
				}
				return { _tag: late(cause) ? 'Deadline' : 'Transport', cause: cause instanceof Error ? cause : new Error(String(cause)) };
			};
			for (let attempt = 0; attempt < 2; attempt++) {
				if (cooling.has(host)) break;
				if (graph && beforeQuery) yield* Effect.promise(() => beforeQuery());
				if (cooling.has(host)) break;
				const result = yield* Effect.tryPromise({
					try: async signal => {
						const deadline = AbortSignal.any([signal, AbortSignal.timeout(limit)]);
						const r = await fetch(url, graph ? {
							method: 'POST', signal: deadline,
							headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/sparql-results+json', ...headers },
							body: new URLSearchParams({ query: PREFIXES + '\n' + read.query, timeout: `${limit}ms` })
						} : { headers, signal: deadline });
						if (r.status === 429 || r.status === 503) return pause(url, r, graph ? 1000 : 5000);
						if (graph && r.status === 504) throw new TooSlow();
						if (!r.ok) throw new Error(`${host} answered ${r.status}`);
						const body: unknown = await r.json();
						if (!graph && body && typeof body === 'object' && 'error' in body) {
							if (throttled(body.error)) return pause(url, r, 5000);
							return { error: paused };
						}
						return { body };
					},
					catch: failed
				});
				if ('gate' in result) {
					if (attempt || result.delay > limit) break;
					yield* Effect.tryPromise({ try: () => result.gate, catch: failed });
					continue;
				}
				if (result.error) return yield* Effect.fail<Failure>({ _tag: 'InvalidAnswer', cause: result.error });
				if (!graph) return { body: result.body, decoded: new WeakMap<Decoder<unknown>, Decoded<unknown>>() };
				const rows = yield* Effect.try({ try: () => selectResults(result.body).results.bindings, catch: failed });
				const checked = bound(rows, read.need);
				if (checked instanceof Error) return yield* Effect.fail<Failure>({ _tag: 'InvalidAnswer', cause: checked });
				if (attempt) onSlow('Wikidata’s query service is answering again.', true);
				return { columns: read.need.join(','), rows: checked };
			}
			return yield* Effect.fail<Failure>({ _tag: 'Paused', cause: paused });
		});
		return Effect.gen(function*() {
			const observed = Effect.tapError(lookup, failure => Effect.sync(() => {
				if ('query' in read) Match.value(failure).pipe(
					Match.tag('Deadline', () => { if (!read.optional) onSlow('One lookup took too long. I’m continuing with the answers I have.'); }),
					Match.tag('Transport', () => onSlow('One lookup failed. I’m continuing with the answers I have.')),
					Match.tag('InvalidAnswer', 'Paused', () => {}),
					Match.exhaustive
				);
			}));
			const readAnswer = Effect.flatMap(Effect.provideService(Cache.get(memo, key), Lookup, observed), use);
			const producer = yield* Effect.forkIn(readAnswer, owner, { startImmediately: true });
			return yield* Fiber.join(producer);
		});
	}

	function sparql<K extends keyof Row>(body: string, need: readonly K[], limitMs = 30000, optional = false) {
		return background(`sparql ${need.join(',')} ${body}`, { query: body, need, limitMs, optional }, answer =>
			binds(answer, need) ? Effect.succeed(answer.rows) : Effect.die('Mismatched SPARQL cache entry'));
	}

	// Interactive requests must not queue behind inference or its retry delays.
	function search<T>(url: string, parse: (value: unknown) => T): Effect.Effect<T | Error> {
		if (cooling.has(new URL(url).host)) return Effect.succeed(new Error('Search paused'));
		return Effect.tryPromise({
			try: async (signal) => {
				const response = await fetch(url, { headers, signal });
				if (response.status === 429 || response.status === 503) pause(url, response);
				if (!response.ok) return new Error(`${new URL(url).host} answered ${response.status}`);
				const body: unknown = await response.json();
				if (body && typeof body === 'object' && 'error' in body) {
					if (throttled(body.error)) pause(url, response);
					return new Error('Search service reported an error');
				}
				return parse(body);
			},
			catch: (cause) => new Error('Search failed', { cause })
		}).pipe(Effect.timeout('5 seconds'), Effect.catch((error) => Effect.succeed(error)));
	}
	const api = <T>(params: Record<string, string>, parse: (value: unknown) => T) => search(API + '?' + new URLSearchParams({ format: 'json', origin: '*', ...params }), parse);

	function get<T>(url: string, parse: Decoder<T>) {
		const key = 'get ' + url;
		return background(key, { url }, Effect.fnUntraced(function*(answer: Answer) {
			if (!('decoded' in answer)) return yield* Effect.die('Mismatched GET cache entry');
			// A URL can have different readers. Share a result only with the same decoder.
			const entry = answer.decoded.get(parse);
			if (entry && matches(entry, parse)) return yield* entry.result;
			const decode = Effect.gen(function*() {
				const decoded = yield* Effect.try({ try: () => parse(answer.body), catch: cause => ({
					_tag: 'InvalidAnswer', cause: cause instanceof Error ? cause : new Error(String(cause))
				} satisfies Failure) });
				const value = yield* Effect.promise(() => Promise.resolve(decoded));
				if (value instanceof Error) return yield* Effect.fail<Failure>({ _tag: 'InvalidAnswer', cause: value });
				return value;
			});
			const result = yield* Effect.cached(Effect.onError(decode, () => Cache.invalidateWhen(memo, key, current => current === answer)));
			answer.decoded.set(parse, { parse, result });
			return yield* result;
		}));
	}

	return { sparql, api, get, search };
});

const makeNetwork = Effect.gen(function*() {
	const fetch = yield* FetchHttpClient.Fetch;
	const timing = yield* Timing;
	const listeners = new Set<(text: string, recovered: boolean) => void>();
	const client = yield* createClient({ ...timing, fetch }, {
		headers: { 'Api-User-Agent': SITE_AGENT },
		onSlow: (text, recovered = false) => { for (const hear of listeners) hear(text, recovered); }
	});
	const listen = (hear: (text: string, recovered: boolean) => void) => Effect.acquireRelease(
		Effect.sync(() => { listeners.add(hear); }),
		() => Effect.sync(() => { listeners.delete(hear); })
	);
	return { client, listen };
});

export class Timing extends Context.Service<Timing, Omit<Platform, 'fetch'>>()('venn/Timing') {}

export class Network extends Context.Service<Network>()('venn/Network', { make: makeNetwork }) {
	static readonly layer = Layer.effect(this, this.make);
}
