import * as Arr from 'effect/Array';
import * as Cache from 'effect/Cache';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Equal from 'effect/Equal';
import type * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Hash from 'effect/Hash';
import * as HashMap from 'effect/HashMap';
import * as Layer from 'effect/Layer';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as PubSub from 'effect/PubSub';
import * as Ref from 'effect/Ref';
import * as Result from 'effect/Result';
import * as S from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Headers from 'effect/http/Headers';
import * as HttpBody from 'effect/http/HttpBody';
import * as HttpClient from 'effect/http/HttpClient';
import * as HttpClientError from 'effect/http/HttpClientError';
import * as HttpClientRequest from 'effect/http/HttpClientRequest';
import * as HttpClientResponse from 'effect/http/HttpClientResponse';
import { InvalidAnswer, Paused, TooSlow, Transport, type Failure } from './errors.ts';
import { refusal, selectResults, throttled, type Row } from './responses.ts';
import { Pacer, SITE_AGENT, SPARQL as endpoint } from './wdqs.ts';

export const PREFIXES = Arr.join([
	'PREFIX wd: <http://www.wikidata.org/entity/>',
	'PREFIX wdt: <http://www.wikidata.org/prop/direct/>',
	'PREFIX p: <http://www.wikidata.org/prop/>',
	'PREFIX ps: <http://www.wikidata.org/prop/statement/>',
	'PREFIX pq: <http://www.wikidata.org/prop/qualifier/>',
	'PREFIX skos: <http://www.w3.org/2004/02/skos/core#>',
	'PREFIX wikibase: <http://wikiba.se/ontology#>',
	'PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>',
	'PREFIX schema: <http://schema.org/>',
], '\n');

export const API = 'https://www.wikidata.org/w/api.php';

/** A solution that binds every variable in K. */
export type Bound<K extends keyof Row> = Row & Required<Pick<Row, K>>;

export { InvalidAnswer, Paused, TooSlow, Transport, type Failure } from './errors.ts';

/** The host said it is busy and is paused for `delay`. Only a background read sees this: it waits and asks once more. */
class Busy extends S.TaggedError<Busy, { readonly brand: unique symbol }>()('Busy', { delay: S.Duration }) {}

/** What the network says to the person while a run waits on it. A recovery note is shown once. */
export type Notice = { readonly _tag: 'Slow'; readonly text: string } | { readonly _tag: 'Recovered'; readonly text: string };

const isBoundRow = <K extends keyof Row>(row: Row, need: ReadonlyArray<K>): row is Bound<K> =>
	Arr.every(need, (k) => row[k] !== undefined);

const isBoundArray = <K extends keyof Row>(rows: ReadonlyArray<Row>, need: ReadonlyArray<K>): rows is ReadonlyArray<Bound<K>> =>
	Arr.every(rows, (row) => isBoundRow(row, need));

/** The rows, if every one binds every variable in need, else an InvalidAnswer that names the first one missing. */
function bound<K extends keyof Row>(rows: ReadonlyArray<Row>, need: ReadonlyArray<K>): Effect.Effect<ReadonlyArray<Bound<K>>, InvalidAnswer> {
	const out: Array<Bound<K>> = [];
	for (const row of rows) {
		if (!isBoundRow(row, need)) {
			const missing = Option.getOrElse(Arr.findFirst(need, (k) => row[k] === undefined), () => '');
			return Effect.fail(InvalidAnswer.make({ message: `row ${out.length} of the answer does not bind ?${missing}` }));
		}
		out.push(row);
	}
	return Effect.succeed(out);
}

/** The innermost message, so a failure says what went wrong rather than which layer noticed. */
function messageOf(error: unknown): string {
	let message = String(error);
	for (let at = error, depth = 0; at instanceof Error && depth < 8; at = at.cause, depth++) message = at.message;
	return message;
}
const transport = (cause: unknown) => Transport.make({ message: messageOf(cause), cause });

const DEFAULT_PAUSE = Duration.seconds(5);
const SPARQL_HOST = new URL(endpoint).host;
const SPARQL_PAUSED = 'Wikidata query service paused';
const GET_LIMIT_MS = 8000;

/** How long a busy host asked to be left alone: its Retry-After when that is a future time, five seconds otherwise. */
function pauseFor(response: HttpClientResponse.HttpClientResponse, minimum: Duration.Duration, now: number) {
	const header = response.headers['retry-after'];
	const asked = header === undefined
		? undefined
		: Headers.parseRetryAfter(header).pipe(
			Result.map((after) => Headers.retryAfterDelay(after, now)),
			Result.getOrUndefined
		);
	return Duration.max(minimum, asked !== undefined && Duration.isGreaterThan(asked, Duration.zero) ? asked : DEFAULT_PAUSE);
}

/**
 * Cache key for a SPARQL query. Equality and hashing depend on `(columns, query, limitMs)` so callers with the same
 * timeout budget share one lookup, while notice optionality stays caller-local and distinct deadlines stay isolated.
 */
class SparqlKey implements Equal.Equal {
	readonly columns: string;
	readonly query: string;
	readonly need: ReadonlyArray<keyof Row>;
	readonly limitMs: number;

	constructor(query: string, need: ReadonlyArray<keyof Row>, limitMs: number) {
		this.columns = Arr.join(need, ',');
		this.query = query;
		this.need = need;
		this.limitMs = limitMs;
	}

	[Equal.symbol](that: Equal.Equal): boolean {
		return that instanceof SparqlKey
			&& this.columns === that.columns
			&& this.query === that.query
			&& this.limitMs === that.limitMs;
	}

	[Hash.symbol](): number {
		return Hash.combine(Hash.combine(Hash.string(this.columns), Hash.string(this.query)), Hash.number(this.limitMs));
	}
}

/** One fetched JSON body wrapped in a fresh object so `Cache.invalidateWhen` tracks fetch identity even for primitives. */
interface BoxedBody {
	readonly value: unknown;
}

const keepSuccess = <A, E>(exit: Exit.Exit<A, E>) => Match.value(exit).pipe(
	Match.tag('Success', () => Infinity),
	Match.tag('Failure', () => 0),
	Match.exhaustive
);

export interface ClientOptions {
	readonly headers?: Readonly<Record<string, string>>;
	readonly parallel?: number;
}

export const createClient = Effect.fnUntraced(function*({ headers = {}, parallel = 3 }: ClientOptions = {}) {
	const owner = yield* Effect.scope;
	const http = (yield* HttpClient.HttpClient).pipe(
		HttpClient.mapRequest(HttpClientRequest.setHeaders(headers)),
		// Wikimedia and WDQS CORS preflights allow Api-User-Agent (and Content-Type on SPARQL), not b3/traceparent.
		HttpClient.transformResponse(Effect.provideService(HttpClient.TracerPropagationEnabled, false))
	);
	const pacer = yield* Pacer;
	const slots = yield* Semaphore.make(parallel);
	const notices = yield* Effect.acquireRelease(PubSub.unbounded<Notice>(), (hub) => PubSub.shutdown(hub));
	const notify = (notice: Notice) => PubSub.publish(notices, notice).pipe(Effect.asVoid);

	// A rate limit applies to the host, including queued work, not just the read that hit it.
	const pausedUntil = yield* Ref.make(HashMap.empty<string, number>());
	const open = Effect.fnUntraced(function*(host: string, message: string): Effect.fn.Return<void, Paused> {
		const now = yield* Clock.currentTimeMillis;
		const pauses = yield* Ref.get(pausedUntil);
		const until = pauses.pipe(HashMap.get(host), Option.getOrElse(() => Number.NEGATIVE_INFINITY));
		if (now < until) return yield* Paused.make({ message });
		return undefined;
	});
	const pause = Effect.fnUntraced(function*(host: string, response: HttpClientResponse.HttpClientResponse, minimum: Duration.Duration) {
		const now = yield* Clock.currentTimeMillis;
		const delay = pauseFor(response, minimum, now);
		const deadline = now + Duration.toMillis(delay);
		yield* Ref.update(pausedUntil, (map) => {
			const current = map.pipe(HashMap.get(host), Option.getOrElse(() => now));
			return HashMap.set(map, host, Math.max(current, deadline));
		});
		return delay;
	});

	// A busy host is asked once more after the pause it asked for, unless that pause outlasts the read's own limit.
	const retryBusy = <A>(
		run: () => Effect.Effect<A, Failure | Busy>,
		limitMs: number,
		paused: string,
		onRecover: Effect.Effect<void> = Effect.void
	): Effect.Effect<A, Failure> => Effect.catchTag(run(), 'Busy', ({ delay }) => Effect.gen(function*() {
		if (Duration.toMillis(delay) > limitMs) return yield* Paused.make({ message: paused });
		yield* Effect.sleep(delay);
		const answer = yield* Effect.catchTag(run(), 'Busy', () => Effect.fail(Paused.make({ message: paused })));
		yield* onRecover;
		return answer;
	}));

	/** One SPARQL request and its validated rows, with no retry. A busy host fails it with Busy. */
	const attemptSparql = Effect.fnUntraced(function*(key: SparqlKey): Effect.fn.Return<ReadonlyArray<Row>, Failure | Busy> {
		const request = HttpClientRequest.post(endpoint).pipe(
			HttpClientRequest.setHeaders({ Accept: 'application/sparql-results+json' }),
			// Sent as a form the browser encodes itself, and the shape recordings are keyed on.
			HttpClientRequest.setBody(HttpBody.raw(new URLSearchParams({ query: PREFIXES + '\n' + key.query, timeout: `${key.limitMs}ms` }), { contentType: 'application/x-www-form-urlencoded' }))
		);
		const exchange = Effect.gen(function*() {
			yield* open(SPARQL_HOST, SPARQL_PAUSED);
			const response = yield* http.execute(request).pipe(Effect.mapError(transport));
			if (response.status === 429 || response.status === 503) {
				const delay = yield* pause(SPARQL_HOST, response, Duration.seconds(1));
				return yield* Busy.make({ delay });
			}
			if (response.status === 504) return yield* TooSlow.make({ message: 'ran out of time' });
			if (response.status < 200 || response.status >= 300) return yield* Transport.make({ message: `${SPARQL_HOST} answered ${response.status}` });
			const decoded = yield* HttpClientResponse.schemaBodyJson(selectResults)(response).pipe(Effect.mapError(transport));
			return yield* bound(decoded.results.bindings, key.need);
		}).pipe(
			// The deadline covers the request and its body, and starts once the read's turn comes.
			Effect.timeoutOrElse({ duration: Duration.millis(key.limitMs), orElse: () => Effect.fail(TooSlow.make({ message: 'ran out of time' })) })
		);
		yield* open(SPARQL_HOST, SPARQL_PAUSED);
		return yield* pacer.paced(exchange);
	});

	/** One GET request and its boxed JSON body, with no retry. A busy host fails it with Busy. */
	const attemptGet = Effect.fnUntraced(function*(url: string, host: string, paused: string): Effect.fn.Return<BoxedBody, Failure | Busy> {
		const request = HttpClientRequest.get(url);
		yield* open(host, paused);
		return yield* Effect.gen(function*() {
			const response = yield* http.execute(request).pipe(Effect.mapError(transport));
			if (response.status === 429 || response.status === 503) {
				const delay = yield* pause(host, response, DEFAULT_PAUSE);
				return yield* Busy.make({ delay });
			}
			if (response.status < 200 || response.status >= 300) return yield* Transport.make({ message: `${host} answered ${response.status}` });
			const value = yield* response.json.pipe(Effect.mapError(transport));
			if (S.is(throttled)(value)) {
				const delay = yield* pause(host, response, DEFAULT_PAUSE);
				return yield* Busy.make({ delay });
			}
			if (S.is(refusal)(value)) return yield* InvalidAnswer.make({ message: paused });
			return { value };
		}).pipe(
			Effect.timeoutOrElse({ duration: Duration.millis(GET_LIMIT_MS), orElse: () => Effect.fail(TooSlow.make({ message: 'ran out of time' })) })
		);
	});

	const lookupGet = Effect.fnUntraced(function*(url: string): Effect.fn.Return<BoxedBody, Failure> {
		const host = new URL(url).host;
		const paused = `${host} did not answer`;
		return yield* retryBusy(() => attemptGet(url, host, paused), GET_LIMIT_MS, paused);
	});

	const sparqlCache: Cache.Cache<SparqlKey, ReadonlyArray<Row>, Failure> = yield* Cache.makeWith(
		(key: SparqlKey) => slots.withPermit(
			retryBusy(
				() => attemptSparql(key),
				key.limitMs,
				SPARQL_PAUSED,
				notify({ _tag: 'Recovered', text: 'Wikidata’s query service is answering again.' })
			)
		),
		{ capacity: Infinity, timeToLive: keepSuccess }
	);

	const getCache: Cache.Cache<string, BoxedBody, Failure> = yield* Cache.makeWith(
		(url: string) => slots.withPermit(lookupGet(url)),
		{ capacity: Infinity, timeToLive: keepSuccess }
	);

	// The read belongs to the client, so a reader that stops waiting does not cancel it for the others.
	const shared = <K extends SparqlKey | string, A>(cache: Cache.Cache<K, A, Failure>, key: K): Effect.Effect<A, Failure> =>
		Cache.get(cache, key).pipe(
			Effect.forkIn(owner, { startImmediately: true }),
			Effect.flatMap((producer) => Fiber.join(producer))
		);

	// Shared failed reads hand every waiter the same Failure instance; emit Slow once per distinct failure
	// so an optional caller never suppresses a required caller's notice and duplicate waiters do not double-emit.
	const announced = new WeakSet<object>();

	const sparql = Effect.fn('Network.sparql')(function*<K extends keyof Row>(
		body: string,
		need: ReadonlyArray<K>,
		limitMs = 30000,
		optional = false
	): Effect.fn.Return<ReadonlyArray<Bound<K>>, Failure> {
		const rows = yield* shared(sparqlCache, new SparqlKey(body, need, limitMs)).pipe(
			Effect.tapError((failure) => Match.value(failure).pipe(
				Match.tagsExhaustive({
					TooSlow: () => {
						if (optional || announced.has(failure)) return Effect.void;
						announced.add(failure);
						return notify({ _tag: 'Slow', text: 'One lookup took too long. I’m continuing with the answers I have.' });
					},
					Transport: () => {
						if (announced.has(failure)) return Effect.void;
						announced.add(failure);
						return notify({ _tag: 'Slow', text: 'One lookup failed. I’m continuing with the answers I have.' });
					},
					InvalidAnswer: () => Effect.void,
					Paused: () => Effect.void
				})
			))
		);
		if (!isBoundArray(rows, need)) {
			return yield* InvalidAnswer.make({ message: `SPARQL answer does not bind ${Arr.join(need, ',')}` });
		}
		return rows;
	});

	// Interactive requests must not queue behind inference or its retry delays, and do not wait out a pause.
	const search = Effect.fn('Network.search')(function*<A>(url: string, schema: S.Decoder<A>): Effect.fn.Return<A, Failure> {
		const host = new URL(url).host;
		yield* open(host, 'Search paused');
		const response = yield* http.execute(HttpClientRequest.get(url)).pipe(Effect.mapError(transport));
		if (response.status === 429 || response.status === 503) yield* pause(host, response, Duration.seconds(1));
		if (response.status < 200 || response.status >= 300) return yield* Transport.make({ message: `${host} answered ${response.status}` });
		const body = yield* response.json.pipe(Effect.mapError(transport));
		if (S.is(throttled)(body)) yield* pause(host, response, Duration.seconds(1));
		if (S.is(refusal)(body)) return yield* InvalidAnswer.make({ message: 'Search service reported an error' });
		return yield* S.decodeEffect(schema)(body).pipe(Effect.mapError((cause) => InvalidAnswer.make({ message: cause.message, cause })));
	}, Effect.timeoutOrElse({ duration: Duration.seconds(5), orElse: () => Effect.fail(TooSlow.make({ message: 'Search ran out of time' })) }));
	const api = <A>(params: Readonly<Record<string, string>>, schema: S.Decoder<A>) => search(`${API}?${new URLSearchParams({ format: 'json', origin: '*', ...params }).toString()}`, schema);

	// A URL's body is fetched once and decoded for each reader. A body that does not decode is let go, unless a newer one took its place.
	const get = Effect.fn('Network.get')(function*<A>(url: string, schema: S.Decoder<A>): Effect.fn.Return<A, Failure> {
		const box = yield* shared(getCache, url);
		return yield* S.decodeUnknownEffect(schema)(box.value).pipe(
			Effect.mapError((cause) => InvalidAnswer.make({ message: cause.message, cause })),
			Effect.tapError(() => Cache.invalidateWhen(getCache, url, (current) => current === box))
		);
	});

	return { sparql, api, get, search, notices };
});

export type Client = Effect.Success<ReturnType<typeof createClient>>;

/** The fake service a test answers with could not be reached, as when fetch rejects. */
export class Unreachable extends S.TaggedError<Unreachable, { readonly brand: unique symbol }>()('Unreachable', { message: S.String }) {}

/** The request metadata a test reply inspects. */
export interface ReplyInit {
	readonly method: string;
	readonly headers: Headers.Headers;
	readonly body: Readonly<URLSearchParams> | null;
	readonly signal: Readonly<AbortSignal>;
}

/** How a test answers requests: the URL and what a browser's fetch would be given. */
export type Reply = (url: Readonly<URL>, init: ReplyInit) => Effect.Effect<Response, Unreachable>;

/** An HTTP client whose every request `answer` answers. Interrupting a request aborts its signal, as fetch's does. */
const answering = (answer: Reply) => HttpClient.make((request, url, signal) => answer(url, {
	method: request.method,
	headers: request.headers,
	body: request.body._tag === 'Raw' && request.body.body instanceof URLSearchParams ? request.body.body : null,
	signal
}).pipe(Effect.mapBoth({
	onFailure: (cause) => new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, cause }) }),
	onSuccess: (response) => HttpClientResponse.fromWeb(request, response)
})));

/** The engine's one client. `layer` needs an HTTP client and the query pacer; `live` is the page's fetch, paced. */
export class Network extends Context.Service<Network, Client>()('site/lib/engine/net/Network') {
	static readonly layer = Layer.effect(this, createClient({ headers: { 'Api-User-Agent': SITE_AGENT } }));
	static readonly live = this.layer.pipe(Layer.provide(Layer.mergeAll(FetchHttpClient.layer, Pacer.layer)));
	/** The client on an HTTP client that `answer` answers, with queries started at once unless a pacer is given. */
	static readonly layerTest = (answer: Reply, pacer: Layer.Layer<Pacer> = Pacer.layerTest) =>
		this.layer.pipe(Layer.provide(Layer.mergeAll(Layer.succeed(HttpClient.HttpClient, answering(answer)), pacer)));
}
