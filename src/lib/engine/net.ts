import * as Effect from 'effect/Effect';
import { dict, list, object, text } from './parse.ts';
import type { Parser } from './parse.ts';

const SERVICE_NAMES: Record<string, string> = { 'query.wikidata.org': 'Wikidata’s query service', 'query-next.wikidata.org': 'Wikidata’s new query service', 'qlever.dev': 'QLever’s copy of Wikidata' };
const serviceName = (url: string) => { const host = new URL(url).host; return SERVICE_NAMES[host] ?? host; };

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

/** One solution of a SELECT. A variable bound inside OPTIONAL, by SAMPLE or in one branch of a UNION may be absent. */
export type Row = Readonly<Partial<Record<string, string>>>;
/** A solution that binds every variable in K. */
export type Bound<K extends string> = Readonly<Record<K, string>> & Row;

/** The rows, if every one binds every variable in need, else an Error that names the first one missing. */
export function bound<K extends string>(rows: readonly Row[], need: readonly K[]): Bound<K>[] | Error {
	const has = (row: Row): row is Bound<K> => need.every((k) => row[k] !== undefined);
	for (const [i, row] of rows.entries()) { const k = need.find((k) => row[k] === undefined); if (k !== undefined) return new Error(`row ${i} of the answer does not bind ?${k}`); }
	return rows.filter(has);
}

const SPARQL = object({ results: object({ bindings: list(dict(object({ value: text }))) }) });

type Thrown = { name?: unknown } | null | undefined;

export class TooSlow extends Error { constructor(message = 'ran out of time') { super(message); this.name = 'TooSlow'; } }

const late = (e: Thrown) => e?.name === 'TimeoutError' || e?.name === 'AbortError';

/** What the engine does outside itself. Its caller gives each one, so the engine reaches for none. */
export interface Platform {
	fetch: typeof fetch;
	/** The time in milliseconds. The engine only ever subtracts two of them. */
	wait(ms: number): Promise<void>;
}

export interface ClientOptions {
	endpoints: string[];
	headers?: Record<string, string>;
	parallel?: number;
	onSlow?: (text: string, recovered?: boolean) => void;
}

function throttled(error: unknown) {
	return error !== null && typeof error === 'object' && 'code' in error &&
		(error.code === 'maxlag' || error.code === 'ratelimited');
}

export function createClient({ fetch, wait }: Platform, { endpoints, headers = {}, parallel = 4, onSlow = () => {} }: ClientOptions) {
	const memo = new Map<string, Promise<unknown>>();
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
	let active = 0;
	const waiting: (() => void)[] = [];
	const slot = async <T>(job: () => Promise<T>): Promise<T> => {
		while (active >= parallel) await new Promise<void>((go) => waiting.push(go));
		active++;
		try { return await job(); } finally { active--; waiting.shift()?.(); }
	};

	function sparql(body: string, limitMs = 30000, optional = false): Promise<Row[] | Error> {
		const key = 'sparql ' + body;
		if (memo.has(key)) return memo.get(key) as Promise<Row[] | Error>;
		const answer = slot(async (): Promise<Row[] | Error> => {
			let lastError: Error | null = null;
			for (const endpoint of endpoints) {
				for (let attempt = 0; attempt < 2; attempt++) {
					if (cooling.has(new URL(endpoint).host)) break;
					try {
						const r = await fetch(endpoint, {
							method: 'POST',
							headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/sparql-results+json', ...headers },
							body: new URLSearchParams({ query: PREFIXES + '\n' + body }),
							signal: AbortSignal.timeout(limitMs),
						});
						if (r.status === 429 || r.status === 503) {
							const { gate, delay } = pause(endpoint, r);
							if (attempt || delay > limitMs) break;
							await gate;
							continue;
						}
						if (!r.ok) { lastError = new Error(`${new URL(endpoint).host} answered ${r.status}`); break; }
						// A body that is not a SELECT's answer counts as this service refusing, so the next one is asked.
						const json = SPARQL(await r.json());
						if (json instanceof Error) { lastError = new Error(`${new URL(endpoint).host} sent ${json.message}`); break; }
						if (endpoint !== endpoints[0]) onSlow(`${serviceName(endpoints[0])} didn’t answer, so I asked ${serviceName(endpoint)}.`, true);
						return json.results.bindings.map((row): Row => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v.value])));
					} catch (e) {
						if (late(e as Thrown)) {
							if (!optional) onSlow(`One lookup took too long. I’m continuing with the answers I have.`);
							return new TooSlow();
						}
						lastError = e instanceof Error ? e : new Error(String(e));
						break;
					}
				}
				if (lastError) {
					const last = endpoint === endpoints[endpoints.length - 1];
					onSlow(last ? 'One lookup failed. I’m continuing with the answers I have.' : `${serviceName(endpoint)} isn’t answering, so I’m trying another copy of Wikidata.`);
				}
			}
			return lastError ?? new Error('every query service answered "too many requests"');
		});
		memo.set(key, answer);
		answer.then((value) => { if (value instanceof Error) memo.delete(key); });
		return answer;
	}

	// Interactive requests must not queue behind inference or its retry delays.
	function search<T>(url: string, parse: Parser<T>): Promise<T | Error> {
		if (cooling.has(new URL(url).host)) return Promise.resolve(new Error('Search paused'));
		return Effect.runPromise(Effect.tryPromise({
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
		}).pipe(Effect.timeout('5 seconds'), Effect.catch((error) => Effect.succeed(error))));
	}
	const api = <T>(params: Record<string, string>, parse: Parser<T>) => search(API + '?' + new URLSearchParams({ format: 'json', origin: '*', ...params }), parse);

	/** The parsed answer, or an Error. An answer that does not parse is not asked for again. */
	function get<T>(url: string, parse: Parser<T>): Promise<T | Error> {
		const key = 'get ' + url;
		if (memo.has(key)) return memo.get(key) as Promise<T | Error>;
		const answer = slot(async (): Promise<T | Error> => {
			const lastError = new Error(`${new URL(url).host} did not answer`);
			for (let attempt = 0; attempt < 2; attempt++) {
				if (cooling.has(new URL(url).host)) break;
				try {
					const r = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
					if (r.ok) {
						const body: unknown = await r.json();
						if (!body || typeof body !== 'object' || !('error' in body)) return parse(body);
						if (!throttled(body.error)) return lastError;
					} else if (r.status !== 429 && r.status !== 503) return new Error(`${new URL(url).host} answered ${r.status}`);
					const { gate, delay } = pause(url, r, 5000);
					if (attempt || delay > 8000) break;
					await gate;
				} catch (e) {
					return e instanceof Error ? e : new Error(String(e));
				}
			}
			return lastError;
		});
		memo.set(key, answer);
		answer.then((value) => { if (value instanceof Error) memo.delete(key); });
		return answer;
	}

	return { sparql, api, get, search };
}
