import * as Arr from 'effect/Array';
import * as Cache from 'effect/Cache';
import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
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

/** The service could not be reached, refused the request, or sent something that is not an answer. */
export class Transport extends S.TaggedError<Transport, { readonly brand: unique symbol }>()('Transport', { message: S.String, cause: S.optional(S.Defect()) }) {}
/** The read ran out of time. */
export class TooSlow extends S.TaggedError<TooSlow, { readonly brand: unique symbol }>()('TooSlow', { message: S.String }) {}
/** The service answered, but not with what was asked for. */
export class InvalidAnswer extends S.TaggedError<InvalidAnswer, { readonly brand: unique symbol }>()('InvalidAnswer', { message: S.String, cause: S.optional(S.Defect()) }) {}
/** The host asked to be left alone for a while, so the read was not sent. */
export class Paused extends S.TaggedError<Paused, { readonly brand: unique symbol }>()('Paused', { message: S.String }) {}
/** What a read can fail with. */
export type Failure = Transport | TooSlow | InvalidAnswer | Paused;

/** The host said it is busy and is paused for `delay`. Only a background read sees this: it waits and asks once more. */
class Busy extends S.TaggedError<Busy, { readonly brand: unique symbol }>()('Busy', { delay: S.Duration }) {}

/** What the network says to the person while a run waits on it. A recovery note is shown once. */
export type Notice = { readonly _tag: 'Slow'; readonly text: string } | { readonly _tag: 'Recovered'; readonly text: string };

/** The rows, if every one binds every variable in need, else an InvalidAnswer that names the first one missing. */
function bound<K extends keyof Row>(rows: ReadonlyArray<Row>, need: ReadonlyArray<K>): Effect.Effect<Array<Bound<K>>, InvalidAnswer> {
	const has = (row: Row): row is Bound<K> => Arr.every(need, (k) => row[k] !== undefined);
	const out: Array<Bound<K>> = [];
	for (const row of rows) {
		if (!has(row)) {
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

type Read = { readonly url: string } | { readonly query: string; readonly need: ReadonlyArray<keyof Row>; readonly limitMs: number; readonly optional: boolean };
type Answer = { readonly _tag: 'Rows'; readonly columns: string; readonly rows: ReadonlyArray<Row> } | { readonly _tag: 'Body'; readonly body: unknown };

function binds<K extends keyof Row>(answer: Answer, need: ReadonlyArray<K>): answer is { readonly _tag: 'Rows'; readonly columns: string; readonly rows: ReadonlyArray<Bound<K>> } {
	return answer._tag === 'Rows' && answer.columns === Arr.join(need, ',');
}

class Lookup extends Context.Service<Lookup, Effect.Effect<Answer, Failure>>()('site/lib/engine/net/Lookup') {}

export interface ClientOptions {
	readonly headers?: Readonly<Record<string, string>>;
	readonly parallel?: number;
}

export const createClient = Effect.fnUntraced(function*({ headers = {}, parallel = 3 }: ClientOptions = {}) {
	const owner = yield* Effect.scope;
	const http = (yield* HttpClient.HttpClient).pipe(HttpClient.mapRequest(HttpClientRequest.setHeaders(headers)));
	const pacer = yield* Pacer;
	const slots = yield* Semaphore.make(parallel);
	const notices = yield* Effect.acquireRelease(PubSub.unbounded<Notice>(), (hub) => PubSub.shutdown(hub));
	const notify = (notice: Notice) => PubSub.publish(notices, notice).pipe(Effect.asVoid);
	const memo = yield* Cache.makeWith((_: string) => Lookup.use((task) => slots.withPermit(task)), {
		capacity: Infinity,
		requireServicesAt: 'lookup',
		timeToLive: (exit) => Match.value(exit).pipe(
			Match.tag('Success', () => Infinity),
			Match.tag('Failure', () => 0),
			Match.exhaustive
		)
	});

	// A rate limit applies to the host, including queued work, not just the read that hit it.
	const pausedUntil = new Map<string, number>();
	const open = (host: string, message: string): Effect.Effect<void, Paused> => Clock.currentTimeMillis.pipe(
		Effect.flatMap((now) => now < (pausedUntil.get(host) ?? Number.NEGATIVE_INFINITY) ? Effect.fail(Paused.make({ message })) : Effect.void)
	);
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
			const response = yield* http.execute(request).pipe(Effect.mapError(transport));
			if (response.status === 429 || response.status === 503) {
				const delay = yield* pause(host, response, graph ? Duration.seconds(1) : DEFAULT_PAUSE);
				return yield* Busy.make({ delay });
			}
			if (graph && response.status === 504) return yield* TooSlow.make({ message: 'ran out of time' });
			if (response.status < 200 || response.status >= 300) return yield* Transport.make({ message: `${host} answered ${response.status}` });
			if (graph) {
				const decoded = yield* HttpClientResponse.schemaBodyJson(selectResults)(response).pipe(Effect.mapError(transport));
				return { _tag: 'Rows', columns: Arr.join(read.need, ','), rows: yield* bound(decoded.results.bindings, read.need) } satisfies Answer;
			}
			const body = yield* response.json.pipe(Effect.mapError(transport));
			if (S.is(throttled)(body)) {
				const delay = yield* pause(host, response, DEFAULT_PAUSE);
				return yield* Busy.make({ delay });
			}
			if (S.is(refusal)(body)) return yield* InvalidAnswer.make({ message: paused });
			return { _tag: 'Body', body } satisfies Answer;
		}).pipe(
			// The deadline covers the request and its body, and starts once the read's turn comes.
			Effect.timeoutOrElse({ duration: limit, orElse: () => Effect.fail(TooSlow.make({ message: 'ran out of time' })) })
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
			if (Duration.toMillis(delay) > limitMs) return yield* Paused.make({ message: paused });
			yield* Effect.sleep(delay);
			const answer = yield* Effect.catchTag(attempt(read, host, paused), 'Busy', () => Effect.fail(Paused.make({ message: paused })));
			if (graph) yield* notify({ _tag: 'Recovered', text: 'Wikidata’s query service is answering again.' });
			return answer;
		}));
		const observed = graph ? Effect.tapError(lookup, (failure) => Match.value(failure).pipe(
			Match.tagsExhaustive({
				TooSlow: () => read.optional ? Effect.void : notify({ _tag: 'Slow', text: 'One lookup took too long. I’m continuing with the answers I have.' }),
				Transport: () => notify({ _tag: 'Slow', text: 'One lookup failed. I’m continuing with the answers I have.' }),
				InvalidAnswer: () => Effect.void,
				Paused: () => Effect.void
			})
		)) : lookup;
		// The read belongs to the client, so a reader that stops waiting does not cancel it for the others.
		return Cache.get(memo, key).pipe(
			Effect.provideService(Lookup, observed),
			Effect.forkIn(owner, { startImmediately: true }),
			Effect.flatMap((producer) => Fiber.join(producer))
		);
	}

	const sparql = Effect.fn('Network.sparql')(function*<K extends keyof Row>(body: string, need: ReadonlyArray<K>, limitMs = 30000, optional = false): Effect.fn.Return<ReadonlyArray<Bound<K>>, Failure> {
		const answer = yield* background(`sparql ${Arr.join(need, ',')} ${body}`, { query: body, need, limitMs, optional });
		if (!binds(answer, need)) return yield* Effect.die('Mismatched SPARQL cache entry');
		return answer.rows;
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
		const key = 'get ' + url;
		const answer = yield* background(key, { url });
		if (answer._tag !== 'Body') return yield* Effect.die('Mismatched GET cache entry');
		return yield* S.decodeUnknownEffect(schema)(answer.body).pipe(
			Effect.mapError((cause) => InvalidAnswer.make({ message: cause.message, cause })),
			Effect.tapError(() => Cache.invalidateWhen(memo, key, (current) => current === answer))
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
