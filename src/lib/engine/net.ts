import * as Cache from 'effect/Cache';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Match from 'effect/Match';
import * as PubSub from 'effect/PubSub';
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
import { refusal, selectResults, throttled, type Row } from './responses.ts';
import { Pacer, SITE_AGENT, SPARQL as endpoint } from './wdqs.ts';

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

/** The service could not be reached, refused the request, or sent something that is not an answer. */
export class Transport extends S.TaggedError<Transport>()('Transport', { message: S.String, cause: S.optional(S.Defect()) }) {}
/** The read ran out of time. */
export class TooSlow extends S.TaggedError<TooSlow>()('TooSlow', { message: S.String }) {}
/** The service answered, but not with what was asked for. */
export class InvalidAnswer extends S.TaggedError<InvalidAnswer>()('InvalidAnswer', { message: S.String, cause: S.optional(S.Defect()) }) {}
/** The host asked to be left alone for a while, so the read was not sent. */
export class Paused extends S.TaggedError<Paused>()('Paused', { message: S.String }) {}
/** What a read can fail with. */
export type Failure = Transport | TooSlow | InvalidAnswer | Paused;

/** The host said it is busy and is paused for `delay`. Only a background read sees this: it waits and asks once more. */
class Busy extends S.TaggedError<Busy>()('Busy', { delay: S.Duration }) {}

/** What the network says to the person while a run waits on it. A recovery note is shown once. */
export type Notice = { readonly _tag: 'Slow'; readonly text: string } | { readonly _tag: 'Recovered'; readonly text: string };

/** The rows, if every one binds every variable in need, else an InvalidAnswer that names the first one missing. */
function bound<K extends keyof Row>(rows: readonly Row[], need: readonly K[]): Effect.Effect<Bound<K>[], InvalidAnswer> {
	const has = (row: Row): row is Bound<K> => need.every((k) => row[k] !== undefined);
	const out: Bound<K>[] = [];
	for (const row of rows) {
		if (!has(row)) return Effect.fail(new InvalidAnswer({ message: `row ${out.length} of the answer does not bind ?${need.find(k => row[k] === undefined)}` }));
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
const transport = (cause: unknown) => new Transport({ message: messageOf(cause), cause });

const DEFAULT_PAUSE = Duration.seconds(5);
/** How long a busy host asked to be left alone: its Retry-After when that is a future time, five seconds otherwise. */
function pauseFor(response: HttpClientResponse.HttpClientResponse, minimum: Duration.Duration, now: number) {
	const header = response.headers['retry-after'];
	const asked = header === undefined ? undefined : Result.getOrUndefined(Result.map(Headers.parseRetryAfter(header), (after) => Headers.retryAfterDelay(after, now)));
	return Duration.max(minimum, asked && Duration.isGreaterThan(asked, Duration.zero) ? asked : DEFAULT_PAUSE);
}

type Read = { url: string } | { query: string; need: readonly (keyof Row)[]; limitMs: number; optional: boolean };
type Answer = { readonly _tag: 'Rows'; readonly columns: string; readonly rows: readonly Row[] } | { readonly _tag: 'Body'; readonly body: unknown };

function binds<K extends keyof Row>(answer: Answer, need: readonly K[]): answer is { _tag: 'Rows'; columns: string; rows: Bound<K>[] } {
	return answer._tag === 'Rows' && answer.columns === need.join(',');
}

const Lookup = Context.Service<Effect.Effect<Answer, Failure>>('engine/Lookup');

export interface ClientOptions {
	headers?: Record<string, string>;
	parallel?: number;
}

export const createClient = Effect.fnUntraced(function*({ headers = {}, parallel = 3 }: ClientOptions = {}) {
	const owner = yield* Effect.scope;
	const http = (yield* HttpClient.HttpClient).pipe(HttpClient.mapRequest(HttpClientRequest.setHeaders(headers)));
	const pacer = yield* Pacer;
	const slots = yield* Semaphore.make(parallel);
	const notices = yield* Effect.acquireRelease(PubSub.unbounded<Notice>(), (hub) => PubSub.shutdown(hub));
	const notify = (notice: Notice) => Effect.asVoid(PubSub.publish(notices, notice));
	const memo = yield* Cache.makeWith((_: string) => Lookup.use(task => slots.withPermit(task)), {
		capacity: Infinity,
		requireServicesAt: 'lookup',
		timeToLive: exit => Match.value(exit).pipe(
			Match.tag('Success', () => Infinity),
			Match.tag('Failure', () => 0),
			Match.exhaustive
		)
	});

	// A rate limit applies to the host, including queued work, not just the read that hit it.
	const pausedUntil = new Map<string, number>();
	const open = (host: string, message: string) => Effect.gen(function*() {
		if ((yield* Clock.currentTimeMillis) < (pausedUntil.get(host) ?? Number.NEGATIVE_INFINITY)) return yield* new Paused({ message });
	});
	const pause = Effect.fnUntraced(function*(host: string, response: HttpClientResponse.HttpClientResponse, minimum: Duration.Duration) {
		const now = yield* Clock.currentTimeMillis;
		const delay = pauseFor(response, minimum, now);
		pausedUntil.set(host, Math.max(pausedUntil.get(host) ?? now, now + Duration.toMillis(delay)));
		return delay;
	});

	/** One request and its answer, with no retry. A busy host fails it with Busy. */
	const attempt = Effect.fnUntraced(function*(read: Read, host: string, paused: string) {
		const graph = 'query' in read;
		const limit = Duration.millis(graph ? read.limitMs : 8000);
		const request = graph
			? HttpClientRequest.post(endpoint).pipe(
				HttpClientRequest.setHeaders({ Accept: 'application/sparql-results+json' }),
				// Sent as a form the browser encodes itself, and the shape recordings are keyed on.
				HttpClientRequest.setBody(HttpBody.raw(new URLSearchParams({ query: PREFIXES + '\n' + read.query, timeout: `${read.limitMs}ms` }), { contentType: 'application/x-www-form-urlencoded' })))
			: HttpClientRequest.get(read.url);
		const exchange = Effect.gen(function*() {
			yield* open(host, paused);
			const response = yield* Effect.mapError(http.execute(request), transport);
			if (response.status === 429 || response.status === 503) {
				return yield* new Busy({ delay: yield* pause(host, response, graph ? Duration.seconds(1) : DEFAULT_PAUSE) });
			}
			if (graph && response.status === 504) return yield* new TooSlow({ message: 'ran out of time' });
			if (response.status < 200 || response.status >= 300) return yield* new Transport({ message: `${host} answered ${response.status}` });
			if (graph) {
				const decoded = yield* Effect.mapError(HttpClientResponse.schemaBodyJson(selectResults)(response), transport);
				return { _tag: 'Rows', columns: read.need.join(','), rows: yield* bound(decoded.results.bindings, read.need) } satisfies Answer;
			}
			const body = yield* Effect.mapError(response.json, transport);
			if (S.is(throttled)(body)) return yield* new Busy({ delay: yield* pause(host, response, DEFAULT_PAUSE) });
			if (S.is(refusal)(body)) return yield* new InvalidAnswer({ message: paused });
			return { _tag: 'Body', body } satisfies Answer;
		}).pipe(
			// The deadline covers the request and its body, and starts once the read's turn comes.
			Effect.timeoutOrElse({ duration: limit, orElse: () => Effect.fail(new TooSlow({ message: 'ran out of time' })) })
		);
		yield* open(host, paused);
		return yield* graph ? pacer.paced(exchange) : exchange;
	});

	function background(key: string, read: Read): Effect.Effect<Answer, Failure> {
		const graph = 'query' in read;
		const host = new URL(graph ? endpoint : read.url).host;
		const paused = graph ? 'Wikidata query service paused' : `${host} did not answer`;
		const limitMs = graph ? read.limitMs : 8000;
		// A busy host is asked once more after the pause it asked for, unless that pause outlasts the read's own limit.
		const lookup = Effect.catchTag(attempt(read, host, paused), 'Busy', ({ delay }) => Effect.gen(function*() {
			if (Duration.toMillis(delay) > limitMs) return yield* new Paused({ message: paused });
			yield* Effect.sleep(delay);
			const answer = yield* Effect.catchTag(attempt(read, host, paused), 'Busy', () => Effect.fail(new Paused({ message: paused })));
			if (graph) yield* notify({ _tag: 'Recovered', text: 'Wikidata’s query service is answering again.' });
			return answer;
		}));
		const observed = !graph ? lookup : Effect.tapError(lookup, failure => Match.value(failure).pipe(
			Match.tagsExhaustive({
				TooSlow: () => read.optional ? Effect.void : notify({ _tag: 'Slow', text: 'One lookup took too long. I’m continuing with the answers I have.' }),
				Transport: () => notify({ _tag: 'Slow', text: 'One lookup failed. I’m continuing with the answers I have.' }),
				InvalidAnswer: () => Effect.void,
				Paused: () => Effect.void
			})
		));
		// The read belongs to the client, so a reader that stops waiting does not cancel it for the others.
		return Effect.flatMap(
			Effect.forkIn(Effect.provideService(Cache.get(memo, key), Lookup, observed), owner, { startImmediately: true }),
			(producer) => Fiber.join(producer)
		);
	}

	const sparql = Effect.fn('Network.sparql')(function*<K extends keyof Row>(body: string, need: readonly K[], limitMs = 30000, optional = false): Effect.fn.Return<Bound<K>[], Failure> {
		const answer = yield* background(`sparql ${need.join(',')} ${body}`, { query: body, need, limitMs, optional });
		if (!binds(answer, need)) return yield* Effect.die('Mismatched SPARQL cache entry');
		return answer.rows;
	});

	// Interactive requests must not queue behind inference or its retry delays, and do not wait out a pause.
	const search = Effect.fn('Network.search')(function*<A>(url: string, schema: S.Decoder<A>): Effect.fn.Return<A, Failure> {
		const host = new URL(url).host;
		yield* open(host, 'Search paused');
		const response = yield* Effect.mapError(http.execute(HttpClientRequest.get(url)), transport);
		if (response.status === 429 || response.status === 503) yield* pause(host, response, Duration.seconds(1));
		if (response.status < 200 || response.status >= 300) return yield* new Transport({ message: `${host} answered ${response.status}` });
		const body = yield* Effect.mapError(response.json, transport);
		if (S.is(throttled)(body)) yield* pause(host, response, Duration.seconds(1));
		if (S.is(refusal)(body)) return yield* new InvalidAnswer({ message: 'Search service reported an error' });
		return yield* Effect.mapError(S.decodeUnknownEffect(schema)(body), (cause) => new InvalidAnswer({ message: cause.message, cause }));
	}, Effect.timeoutOrElse({ duration: Duration.seconds(5), orElse: () => Effect.fail(new TooSlow({ message: 'Search ran out of time' })) }));
	const api = <A>(params: Record<string, string>, schema: S.Decoder<A>) => search(API + '?' + new URLSearchParams({ format: 'json', origin: '*', ...params }), schema);

	// A URL's body is fetched once and decoded for each reader. A body that does not decode is let go, unless a newer one took its place.
	const get = Effect.fn('Network.get')(function*<A>(url: string, schema: S.Decoder<A>): Effect.fn.Return<A, Failure> {
		const key = 'get ' + url;
		const answer = yield* background(key, { url });
		if (answer._tag !== 'Body') return yield* Effect.die('Mismatched GET cache entry');
		return yield* S.decodeUnknownEffect(schema)(answer.body).pipe(
			Effect.mapError((cause) => new InvalidAnswer({ message: cause.message, cause })),
			Effect.tapError(() => Cache.invalidateWhen(memo, key, current => current === answer))
		);
	});

	return { sparql, api, get, search, notices };
});

export type Client = Effect.Success<ReturnType<typeof createClient>>;

/** How a test answers requests: the URL and what a browser's fetch would be given. */
export type Reply = (url: URL, init: RequestInit) => Promise<Response>;

/** An HTTP client whose every request `answer` answers. Interrupting a request aborts its signal, as fetch's does. */
const answering = (answer: Reply) => HttpClient.make((request, url, signal) => Effect.tryPromise({
	try: () => answer(url, {
		method: request.method,
		headers: request.headers,
		body: request.body._tag === 'Raw' && request.body.body instanceof URLSearchParams ? request.body.body : undefined,
		signal
	}),
	catch: (cause) => new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, cause }) })
}).pipe(Effect.map((response) => HttpClientResponse.fromWeb(request, response))));

/** The engine's one client. `layer` needs an HTTP client and the query pacer; `live` is the page's fetch, paced. */
export class Network extends Context.Service<Network, Client>()('venn/Network') {
	static readonly layer = Layer.effect(this, createClient({ headers: { 'Api-User-Agent': SITE_AGENT } }));
	static readonly live = this.layer.pipe(Layer.provide(Layer.mergeAll(FetchHttpClient.layer, Pacer.layer)));
	/** The client on an HTTP client that `answer` answers, with queries started at once unless a pacer is given. */
	static readonly layerTest = (answer: Reply, pacer: Layer.Layer<Pacer> = Pacer.layerTest) =>
		this.layer.pipe(Layer.provide(Layer.mergeAll(Layer.succeed(HttpClient.HttpClient, answering(answer)), pacer)));
}
