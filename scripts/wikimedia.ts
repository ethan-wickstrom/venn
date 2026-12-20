import { BunFileSystem } from '@effect/platform-bun';
import { Context, Duration, Effect, Exit, FileSystem, Layer, Match, type PlatformError, Schedule, Semaphore, Stream } from 'effect';
import * as S from 'effect/Schema';
import { FetchHttpClient, HttpClient, HttpClientError, HttpClientRequest, type HttpClientResponse } from 'effect/http';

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
	error: S.optionalKey(S.Struct({ code: S.String, info: S.String })),
	query: S.optionalKey(S.Struct({
		pages: S.optionalKey(S.Array(S.Struct({ title: S.String, extract: S.optionalKey(S.String) }))),
		normalized: S.optionalKey(S.Array(link)), redirects: S.optionalKey(S.Array(link))
	})),
	continue: S.optionalKey(S.Record(S.String, S.Union([S.String, S.flip(S.FiniteFromString)])))
});
const decodeLead = S.decodeUnknownEffect(S.fromJsonString(Lead));
export type Answer = Omit<typeof Lead.Type, 'error'>;

export class RequestFailed extends S.TaggedError<RequestFailed>()('RequestFailed', { status: S.optionalKey(S.Number), detail: S.String }) {}
/** The answer ended before its last row did. */
export class AnswerCutOff extends S.TaggedError<AnswerCutOff>()('AnswerCutOff', {}) {}
/** Wikipedia's replicas lagged past `maxlag` on every try. */
export class DatabaseLagged extends S.TaggedError<DatabaseLagged>()('DatabaseLagged', {}) {}
export class ApiRefused extends S.TaggedError<ApiRefused>()('ApiRefused', { code: S.String, info: S.String }) {}
export class AnswerUndecodable extends S.TaggedError<AnswerUndecodable>()('AnswerUndecodable', { cause: S.Defect() }) {}
export class FileFailed extends S.TaggedError<FileFailed>()('FileFailed', { cause: S.Defect() }) {}

const Reason = S.Union([RequestFailed, AnswerCutOff, DatabaseLagged, ApiRefused, AnswerUndecodable, FileFailed]);

const describe = (reason: typeof Reason.Type) => Match.value(reason).pipe(Match.tagsExhaustive({
	RequestFailed: ({ status, detail }) => (status === undefined ? detail : `${status} ${detail}`),
	AnswerCutOff: () => 'answer cut off',
	DatabaseLagged: () => `database lagged on all ${WIKIPEDIA_RETRIES + 1} tries`,
	ApiRefused: ({ code, info }) => `${code} ${info}`,
	AnswerUndecodable: ({ cause }) => String(cause),
	FileFailed: ({ cause }) => String(cause),
}));

/** Why one named download failed. */
export class WikimediaError extends S.TaggedError<WikimediaError>()('WikimediaError', { download: S.String, reason: Reason }) {
	override get message() { return `${this.download}: ${describe(this.reason)}`; }
}

// The status text of a failed request is the only explanation WDQS gives for a malformed query.
const requestFailed = Effect.fnUntraced(function* (error: HttpClientError.HttpClientError) {
	const { response } = error;
	if (!response) return new RequestFailed({ detail: error.message });
	const text = yield* Effect.orElseSucceed(response.text, () => '');
	return new RequestFailed({ status: response.status, detail: text.slice(0, 300).replace(/\s+/g, ' ') });
});

/** Gives every failure of one download a reason, so callers handle a single error type. */
const named = <A, R>(download: string, effect: Effect.Effect<A, HttpClientError.HttpClientError | AnswerCutOff | DatabaseLagged | ApiRefused | S.SchemaError | PlatformError.PlatformError, R>) =>
	effect.pipe(Effect.catchTags({
		HttpClientError: (error) => Effect.flatMap(requestFailed(error), (reason) => Effect.fail(new WikimediaError({ download, reason }))),
		AnswerCutOff: (reason) => Effect.fail(new WikimediaError({ download, reason })),
		DatabaseLagged: (reason) => Effect.fail(new WikimediaError({ download, reason })),
		ApiRefused: (reason) => Effect.fail(new WikimediaError({ download, reason })),
		SchemaError: (cause) => Effect.fail(new WikimediaError({ download, reason: new AnswerUndecodable({ cause }) })),
		PlatformError: (cause) => Effect.fail(new WikimediaError({ download, reason: new FileFailed({ cause }) })),
	}));

/**
 * Writes `file.part`, then renames it to `file`. The part is a resource: any failure or interruption before the
 * rename removes it, so a saved answer is always whole.
 */
const writeAtomically = <E, R>(fs: FileSystem.FileSystem, file: string, write: (part: string) => Effect.Effect<void, E, R>) =>
	Effect.scoped(Effect.gen(function* () {
		const part = yield* Effect.acquireRelease(
			Effect.succeed(`${file}.part`),
			(part, exit) => (Exit.isSuccess(exit) ? Effect.void : Effect.ignore(fs.remove(part, { force: true })))
		);
		yield* write(part);
		yield* fs.rename(part, file);
	}));

// WDQS: a query that timed out at the gateway (504) would only time out again.
const gatewayTimeout = (input: unknown) => HttpClientError.isHttpClientError(input) && input.response?.status === 504;
const wdqsRetry = Schedule.spaced('5 seconds').pipe(Schedule.while(({ input }) => !gatewayTimeout(input)));

/**
 * Wikidata Query Service and English Wikipedia downloads, saved as files and reused when present.
 * One request is in flight at a time. Every attempt, retries included, waits for its service's pacer.
 */
export class Wikimedia extends Context.Service<Wikimedia, {
	/** Saves the TSV answer to `dir/name.tsv` and returns that path. */
	readonly tsv: (dir: string, name: string, query: string) => Effect.Effect<string, WikimediaError>;
	/** Saves the Action API answer to `dir/name.json` and returns it decoded. */
	readonly wikipedia: (dir: string, name: string, params: Readonly<Record<string, string>>) => Effect.Effect<Answer, WikimediaError>;
}>()('venn/scripts/Wikimedia') {
	static readonly layerNoDeps: Layer.Layer<Wikimedia, never, HttpClient.HttpClient | FileSystem.FileSystem> = Layer.effect(Wikimedia, Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const inFlight = yield* Semaphore.make(1);
		const wdqsPacer = yield* Pacer.make(QUERY_GAP);
		const wikipediaPacer = yield* Pacer.make(WIKIPEDIA_GAP);
		const client = (yield* HttpClient.HttpClient).pipe(
			HttpClient.mapRequest(HttpClientRequest.setHeader('User-Agent', SITE_AGENT)),
			HttpClient.filterStatusOk
		);
		// maxlag answers carry HTTP 200 and the MediaWiki-API-Error header.
		const wikipediaClient = client.pipe(
			HttpClient.tap((response) => (response.headers['mediawiki-api-error'] === 'maxlag' ? Effect.fail(new DatabaseLagged()) : Effect.void)),
			HttpClient.tap((response) => response.text),
			HttpClient.timeout(WIKIPEDIA_DEADLINE),
			HttpClient.transformResponse((send) => wikipediaPacer.paced(send)),
			HttpClient.retryTransient({ schedule: Schedule.exponential('5 seconds'), times: WIKIPEDIA_RETRIES, while: (error) => error._tag === 'DatabaseLagged' })
		);

		const save = (file: string) => (response: HttpClientResponse.HttpClientResponse) => writeAtomically(fs, file, (part) => Effect.gen(function* () {
			let last: number | undefined;
			yield* response.stream.pipe(
				Stream.tap((chunk) => Effect.sync(() => { last = chunk.at(-1) ?? last; })),
				Stream.run(fs.sink(part))
			);
			if (last !== 0x0a) return yield* new AnswerCutOff();
		}));

		const tsv = Effect.fn('Wikimedia.tsv')(function* (dir: string, name: string, query: string) {
			const file = `${dir}/${name}.tsv`;
			if (yield* fs.exists(file)) return file;
			yield* fs.makeDirectory(dir, { recursive: true });
			const request = HttpClientRequest.post(SPARQL).pipe(
				HttpClientRequest.setHeader('Accept', 'text/tab-separated-values'),
				HttpClientRequest.bodyUrlParams({ query: PREFIXES + query, timeout: '60s' })
			);
			yield* inFlight.withPermit(client.pipe(
				HttpClient.tap(save(file)),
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
				: yield* inFlight.withPermit(Effect.flatMap(
					wikipediaClient.execute(HttpClientRequest.get(WIKIPEDIA).pipe(
						HttpClientRequest.setUrlParams({ ...params, format: 'json', formatversion: '2', maxlag: '5' })
					)),
					(response) => response.text
				));
			const { error, ...answer } = yield* decodeLead(text);
			if (error) return yield* new ApiRefused(error);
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

const escapes: Readonly<Record<string, string | undefined>> = { t: '\t', n: '\n', r: '\r' };
const term = (cell: string | undefined) => {
	if (cell === undefined || cell === '') return undefined;
	if (cell[0] === '<') return cell.slice(cell.lastIndexOf('/') + 1, -1);
	if (cell[0] === '"') {
		const end = cell.lastIndexOf('"');
		return cell.slice(1, end).replace(/\\(.)/g, (_: string, c: string) => escapes[c] ?? c);
	}
	return cell;
};

/** Parses a TSV answer into rows keyed by variable name, with IRIs shortened to their last segment. */
export const parseTsv = (text: string): ReadonlyArray<Row> => {
	const [head, ...lines] = text.split(/\r?\n/).filter((line) => line !== '');
	if (head === undefined) return [];
	const names = head.split('\t').map((name) => name.replace(/^\?/, ''));
	return lines.map((line) => {
		const cells = line.split('\t');
		return Object.fromEntries(names.map((name, i) => [name, term(cells[i])]));
	});
};

/** Reads a saved TSV answer. */
export const rows = Effect.fn('rows')(function* (file: string): Effect.fn.Return<ReadonlyArray<Row>, PlatformError.PlatformError, FileSystem.FileSystem> {
	const fs = yield* FileSystem.FileSystem;
	return parseTsv(yield* fs.readFileString(file));
});

export const labelsOf = Effect.fn('labelsOf')(function* (dir: string, ids: ReadonlyArray<string>, tag: string): Effect.fn.Return<
	Map<string, string>, WikimediaError | PlatformError.PlatformError, Wikimedia | FileSystem.FileSystem
> {
	const wikimedia = yield* Wikimedia;
	const list = [...new Set(ids)].sort(), batches: string[][] = [];
	for (let i = 0; i < list.length; i += 400) batches.push(list.slice(i, i + 400));
	const files = yield* Effect.forEach(batches, (batch, i) => wikimedia.tsv(dir, `${tag}-${i}`, `SELECT ?x ?en ?mul WHERE {
  VALUES ?x { ${batch.map((id) => 'wd:' + id).join(' ')} }
  OPTIONAL { ?x rdfs:label ?en . FILTER(LANG(?en) = "en") }
  OPTIONAL { ?x rdfs:label ?mul . FILTER(LANG(?mul) = "mul") }
}`), { concurrency: 'unbounded' });
	const out = new Map<string, string>();
	for (const file of files) for (const r of yield* rows(file)) {
		const label = r.en ?? r.mul;
		if (r.x && label && !out.get(r.x)) out.set(r.x, label);
	}
	return out;
});
