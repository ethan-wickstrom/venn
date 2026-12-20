import * as BunFileSystem from '@effect/platform-bun/BunFileSystem';
import * as Arr from 'effect/Array';
import * as Context from 'effect/Context';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as FileSystem from 'effect/FileSystem';
import * as Function from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import type * as PlatformError from 'effect/PlatformError';
import * as Rec from 'effect/Record';
import * as Schedule from 'effect/Schedule';
import * as S from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';
import * as Stream from 'effect/Stream';
import * as Str from 'effect/String';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as HttpClient from 'effect/http/HttpClient';
import * as HttpClientError from 'effect/http/HttpClientError';
import * as HttpClientRequest from 'effect/http/HttpClientRequest';
import type * as HttpClientResponse from 'effect/http/HttpClientResponse';

import { Pacer, QUERY_GAP, SITE_AGENT, SPARQL } from '../src/lib/engine/wdqs.ts';

export const PREFIXES = `PREFIX wd: <http://www.wikidata.org/entity/>
PREFIX wdt: <http://www.wikidata.org/prop/direct/>
PREFIX p: <http://www.wikidata.org/prop/>
PREFIX ps: <http://www.wikidata.org/prop/statement/>
PREFIX pq: <http://www.wikidata.org/prop/qualifier/>
PREFIX wikibase: <http://wikiba.se/ontology#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX dct: <http://purl.org/dc/terms/>
PREFIX ontolex: <http://www.w3.org/ns/lemon/ontolex#>
PREFIX schema: <http://schema.org/>
`;

const WDQS_DEADLINE = Duration.seconds(75);
const WIKIPEDIA = 'https://en.wikipedia.org/w/api.php';
const WIKIPEDIA_GAP = Duration.millis(400);
const WIKIPEDIA_DEADLINE = Duration.seconds(30);
const WIKIPEDIA_RETRIES = 5;

export type Row = Readonly<Record<string, string | undefined>>;

const link = S.Struct({ from: S.String, to: S.String });
const Lead = S.Struct({
	error: S.Struct({ code: S.String, info: S.String }).pipe(S.optionalKey),
	query: S.Struct({
		pages: S.Struct({ title: S.String, extract: S.optionalKey(S.String) }).pipe(S.Array, S.optionalKey),
		normalized: link.pipe(S.Array, S.optionalKey), redirects: link.pipe(S.Array, S.optionalKey)
	}).pipe(S.optionalKey),
	continue: S.Record(S.String, S.Union([S.String, S.flip(S.FiniteFromString)])).pipe(S.optionalKey)
});
const decodeLead = S.decodeEffect(S.fromJsonString(Lead));
export type Answer = Omit<typeof Lead.Type, 'error'>;

type Brand = { readonly brand: unique symbol };
export class RequestFailed extends S.TaggedError<RequestFailed, Brand>()('RequestFailed', { status: S.optionalKey(S.Int), detail: S.String }) {}
/** The answer ended before its last row did. */
export class AnswerCutOff extends S.TaggedError<AnswerCutOff, Brand>()('AnswerCutOff', {}) {}
/** Wikipedia's replicas lagged past `maxlag` on every try. */
export class DatabaseLagged extends S.TaggedError<DatabaseLagged, Brand>()('DatabaseLagged', {}) {}
export class ApiRefused extends S.TaggedError<ApiRefused, Brand>()('ApiRefused', { code: S.String, info: S.String }) {}
export class AnswerUndecodable extends S.TaggedError<AnswerUndecodable, Brand>()('AnswerUndecodable', { cause: S.Defect() }) {}
export class FileFailed extends S.TaggedError<FileFailed, Brand>()('FileFailed', { cause: S.Defect() }) {}

const Reason = S.Union([RequestFailed, AnswerCutOff, DatabaseLagged, ApiRefused, AnswerUndecodable, FileFailed]);

const describe = Match.type<typeof Reason.Type>().pipe(Match.tagsExhaustive({
	RequestFailed: ({ status, detail }) => (status === undefined ? detail : `${status} ${detail}`),
	AnswerCutOff: () => 'answer cut off',
	DatabaseLagged: () => `database lagged on all ${WIKIPEDIA_RETRIES + 1} tries`,
	ApiRefused: ({ code, info }) => `${code} ${info}`,
	AnswerUndecodable: ({ cause }) => String(cause),
	FileFailed: ({ cause }) => String(cause),
}));

/** Why one named download failed. */
export class WikimediaError extends S.TaggedError<WikimediaError, Brand>()('WikimediaError', { download: S.String, reason: Reason }) {
	override get message() { return `${this.download}: ${describe(this.reason)}`; }
}

// The status text of a failed request is the only explanation WDQS gives for a malformed query.
const requestFailed = Effect.fnUntraced(function* (error: HttpClientError.HttpClientError) {
	const { response } = error;
	if (response === undefined) return RequestFailed.make({ detail: error.message });
	const text = yield* Effect.orElseSucceed(response.text, () => '');
	return RequestFailed.make({ status: response.status, detail: Function.pipe(text, Str.slice(0, 300), Str.replaceAll(/\s+/gu, ' ')) });
});

/** Gives every failure of one download a reason, so callers handle a single error type. */
const named = <A, R>(download: string, effect: Effect.Effect<A, HttpClientError.HttpClientError | AnswerCutOff | DatabaseLagged | ApiRefused | S.SchemaError | PlatformError.PlatformError, R>) =>
	effect.pipe(Effect.catchTags({
		HttpClientError: (error) => requestFailed(error).pipe(Effect.flatMap((reason) => Effect.fail(WikimediaError.make({ download, reason })))),
		AnswerCutOff: (reason) => Effect.fail(WikimediaError.make({ download, reason })),
		DatabaseLagged: (reason) => Effect.fail(WikimediaError.make({ download, reason })),
		ApiRefused: (reason) => Effect.fail(WikimediaError.make({ download, reason })),
		SchemaError: (cause) => Effect.fail(WikimediaError.make({ download, reason: AnswerUndecodable.make({ cause }) })),
		PlatformError: (cause) => Effect.fail(WikimediaError.make({ download, reason: FileFailed.make({ cause }) })),
	}));

/**
 * Writes `file.part`, then renames it to `file`. The part is a resource: any failure or interruption before the
 * rename removes it, so a saved answer is always whole.
 */
const writeAtomically = <E, R>(fs: FileSystem.FileSystem, file: string, write: (part: string) => Effect.Effect<void, E, R>) =>
	Effect.scoped(Effect.gen(function* () {
		const part = yield* Effect.acquireRelease(
			Effect.succeed(`${file}.part`),
			(path, exit) => (Exit.isSuccess(exit) ? Effect.void : Effect.ignore(fs.remove(path, { force: true })))
		);
		yield* write(part);
		yield* fs.rename(part, file);
	}));

const NEWLINE = 0x0a;

/** Streams a TSV answer to `file`. Every whole answer ends with a newline, so one that does not was cut off. */
const saveWhole = (fs: FileSystem.FileSystem, file: string) => (response: HttpClientResponse.HttpClientResponse) =>
	writeAtomically(fs, file, (part) => Effect.gen(function* () {
		let last: number | undefined;
		yield* response.stream.pipe(
			Stream.tap((chunk) => Effect.sync(() => { last = chunk.at(-1) ?? last; })),
			Stream.run(fs.sink(part))
		);
		return yield* (last === NEWLINE ? Effect.void : Effect.fail(AnswerCutOff.make({})));
	}));

// WDQS: a query that timed out at the gateway (504) would only time out again.
const gatewayTimeout = (input: unknown) => HttpClientError.isHttpClientError(input) && input.response?.status === 504;
const wdqsRetry = Schedule.spaced('5 seconds').pipe(Schedule.while(({ input }) => !gatewayTimeout(input)));

/**
 * The Action API client: reads each answer whole within its deadline, after the pacer, and waits out lagged replicas.
 * maxlag answers carry HTTP 200 and the MediaWiki-API-Error header.
 */
const actionApi = (client: HttpClient.HttpClient, pacer: Pacer['Service']) => client.pipe(
	HttpClient.tap((response) => (response.headers['mediawiki-api-error'] === 'maxlag' ? Effect.fail(DatabaseLagged.make({})) : Effect.void)),
	HttpClient.tap((response) => response.text),
	HttpClient.timeout(WIKIPEDIA_DEADLINE),
	HttpClient.transformResponse((send) => pacer.paced(send)),
	HttpClient.retryTransient({ schedule: Schedule.exponential('5 seconds'), times: WIKIPEDIA_RETRIES, while: (error) => error._tag === 'DatabaseLagged' })
);

/**
 * Wikidata Query Service and English Wikipedia downloads, saved as files and reused when present.
 * One request is in flight at a time. Every attempt, retries included, waits for its service's pacer.
 */
export class Wikimedia extends Context.Service<Wikimedia, {
	/** Saves the TSV answer to `dir/name.tsv` and returns that path. */
	readonly tsv: (dir: string, name: string, query: string) => Effect.Effect<string, WikimediaError>;
	/** Saves the Action API answer to `dir/name.json` and returns it decoded. */
	readonly wikipedia: (dir: string, name: string, params: Readonly<Record<string, string>>) => Effect.Effect<Answer, WikimediaError>;
}>()('site/scripts/wikimedia') {
	static readonly layerNoDeps: Layer.Layer<Wikimedia, never, HttpClient.HttpClient | FileSystem.FileSystem> = Layer.effect(Wikimedia, Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const inFlight = yield* Semaphore.make(1);
		const wdqsPacer = yield* Pacer.make(QUERY_GAP);
		const wikipediaPacer = yield* Pacer.make(WIKIPEDIA_GAP);
		const client = (yield* HttpClient.HttpClient).pipe(
			HttpClient.mapRequest(HttpClientRequest.setHeader('User-Agent', SITE_AGENT)),
			HttpClient.filterStatusOk
		);
		const wikipediaClient = actionApi(client, wikipediaPacer);

		const tsv = Effect.fn('Wikimedia.tsv')(function* (dir: string, name: string, query: string) {
			const file = `${dir}/${name}.tsv`;
			if (yield* fs.exists(file)) return file;
			yield* fs.makeDirectory(dir, { recursive: true });
			const request = HttpClientRequest.post(SPARQL).pipe(
				HttpClientRequest.setHeader('Accept', 'text/tab-separated-values'),
				HttpClientRequest.bodyUrlParams({ query: PREFIXES + query, timeout: '60s' })
			);
			yield* inFlight.withPermit(client.pipe(
				HttpClient.tap(saveWhole(fs, file)),
				HttpClient.timeout(WDQS_DEADLINE),
				HttpClient.transformResponse((send) => wdqsPacer.paced(send)),
				HttpClient.retryTransient({ schedule: wdqsRetry, times: 1, while: (error) => error._tag === 'AnswerCutOff' })
			).execute(request));
			return file;
		}, (effect, _dir, name) => named(name, effect));

		const wikipedia = Effect.fn('Wikimedia.wikipedia')(function* (dir: string, name: string, params: Readonly<Record<string, string>>) {
			const file = `${dir}/${name}.json`;
			const cached = yield* fs.exists(file);
			const text = cached
				? yield* fs.readFileString(file)
				: yield* inFlight.withPermit(wikipediaClient.execute(HttpClientRequest.get(WIKIPEDIA).pipe(
					HttpClientRequest.setUrlParams({ ...params, format: 'json', formatversion: '2', maxlag: '5' })
				)).pipe(Effect.flatMap((response) => response.text)));
			const { error, ...answer } = yield* decodeLead(text);
			if (error !== undefined) return yield* ApiRefused.make(error);
			if (!cached) {
				yield* fs.makeDirectory(dir, { recursive: true });
				yield* writeAtomically(fs, file, (part) => fs.writeFileString(part, text));
			}
			return answer;
		}, (effect, _dir, name) => named(name, effect));

		return Wikimedia.of({ tsv, wikipedia });
	}));

	static readonly layer = this.layerNoDeps.pipe(Layer.provide(FetchHttpClient.layer), Layer.provide(BunFileSystem.layer));
}

const escapes: Readonly<Record<string, string>> = { t: '\t', n: '\n', r: '\r' };
const unescape = (text: string): string => {
	let out = '';
	let rest = text;
	while (rest.length > 0) {
		const slash = Str.indexOf(rest, '\\');
		if (Option.isNone(slash) || slash.value + 1 >= rest.length) return out + rest;
		const after = Str.slice(rest, slash.value + 1);
		const codePoint = Str.codePointAt(after, 0);
		if (Option.isNone(codePoint)) return out + rest;
		const escaped = String.fromCodePoint(codePoint.value);
		out += Str.slice(rest, 0, slash.value) + Option.getOrElse(Rec.get(escapes, escaped), () => escaped);
		rest = Str.slice(after, escaped.length);
	}
	return out;
};

/** One TSV cell: an IRI shortened to its last segment, a literal's unescaped text, or the bare value. */
const term = (cell: string) => {
	if (Str.startsWith(cell, '<')) return Function.pipe(Str.slice(cell, 1, -1), Str.split('/'), Arr.lastNonEmpty);
	// A literal's text runs to its last quote; a language tag or datatype may follow.
	if (Str.startsWith(cell, '"')) return unescape(Function.pipe(Str.slice(cell, 1), Str.split('"'), Arr.initNonEmpty, Arr.join('"')));
	return cell;
};

/** Parses a TSV answer into rows keyed by variable name, with IRIs shortened to their last segment. */
export const parseTsv = (text: string): ReadonlyArray<Row> => {
	const lines = Function.pipe(Str.split(text, /\r?\n/u), Arr.filter((line) => line !== ''));
	if (!Arr.isArrayNonEmpty(lines)) return [];
	const names = Function.pipe(Str.split(Arr.headNonEmpty(lines), '\t'), Arr.map((name) => Str.replace(name, /^\?/u, '')));
	return Function.pipe(Arr.tailNonEmpty(lines), Arr.map((line) => {
		const cells = Str.split(line, '\t');
		return Rec.fromEntries(Function.pipe(names, Arr.map((name, i) => [name, Function.pipe(
			Arr.get(cells, i),
			Option.filter((cell) => cell !== ''),
			Option.map((cell) => term(cell)),
			Option.getOrUndefined
		)] as const)));
	}));
};

/** Reads a saved TSV answer. */
export const rows = Effect.fn('rows')(function* (file: string): Effect.fn.Return<ReadonlyArray<Row>, PlatformError.PlatformError, FileSystem.FileSystem> {
	const fs = yield* FileSystem.FileSystem;
	const text = yield* fs.readFileString(file);
	return parseTsv(text);
});

export const labelsOf = Effect.fn('labelsOf')(function* (dir: string, ids: ReadonlyArray<string>, tag: string): Effect.fn.Return<
	Map<string, string>, WikimediaError | PlatformError.PlatformError, Wikimedia | FileSystem.FileSystem
> {
	const wikimedia = yield* Wikimedia;
	const batches = Function.pipe(ids, Arr.dedupe, Arr.sort(Order.String), Arr.chunksOf(400));
	const files = yield* Effect.forEach(batches, (batch, i) => wikimedia.tsv(dir, `${tag}-${i}`, `SELECT ?x ?en ?mul WHERE {
  VALUES ?x { ${Function.pipe(batch, Arr.map((id) => `wd:${id}`), Arr.join(' '))} }
  OPTIONAL { ?x rdfs:label ?en . FILTER(LANG(?en) = "en") }
  OPTIONAL { ?x rdfs:label ?mul . FILTER(LANG(?mul) = "mul") }
}`), { concurrency: 'unbounded' });
	const out = new Map<string, string>();
	for (const file of files) {
		const answer = yield* rows(file);
		for (const row of answer) {
			const id = row['x'];
			const label = row['en'] ?? row['mul'];
			if (id !== undefined && label !== undefined && !out.has(id)) out.set(id, label);
		}
	}
	return out;
});
