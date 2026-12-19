import { createReadStream, createWriteStream } from 'node:fs';
import { access, mkdir, rename, rm, open, readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import * as S from 'effect/Schema';

import { queryPacer, SITE_AGENT as USER_AGENT, SPARQL } from '../src/lib/engine/wdqs.ts';

const pace = queryPacer();
const IN_FLIGHT = 1;
const DEADLINE_MS = 75_000;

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

type Row = Record<string, string | undefined>;

type Posted =
	| 'ok'
	| { wait: number | null; why?: undefined; fatal?: undefined }
	| { why: string; fatal?: boolean; wait?: undefined };

const link = S.Struct({ from: S.String, to: S.String });
const decodeLead = S.decodeUnknownSync(S.Struct({
	error: S.optionalKey(S.Struct({ code: S.String, info: S.String })),
	query: S.optionalKey(S.Struct({
		pages: S.optionalKey(S.Array(S.Struct({ title: S.String, extract: S.optionalKey(S.String) }))),
		normalized: S.optionalKey(S.Array(link)), redirects: S.optionalKey(S.Array(link))
	})),
	continue: S.optionalKey(S.Record(S.String, S.Union([S.String, S.flip(S.FiniteFromString)])))
}));

let active = 0;
const queue: (() => void)[] = [];
const acquire = () => (active < IN_FLIGHT ? (active++, Promise.resolve()) : new Promise<void>((go) => queue.push(go)));
const release = () => { const next = queue.shift(); if (next) next(); else active--; };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const exists = (file: string) => access(file).then(() => true, () => false);

const retryAfter = (value: string | null) => {
	if (!value) return null;
	const s = Number(value);
	if (Number.isFinite(s)) return s;
	const at = Date.parse(value);
	return Number.isFinite(at) ? Math.max(0, (at - Date.now()) / 1000) : null;
};

async function complete(file: string) {
	const handle = await open(file, 'r');
	try {
		const { size } = await handle.stat();
		if (size === 0) return false;
		const { buffer } = await handle.read(Buffer.alloc(1), 0, 1, size - 1);
		return buffer[0] === 0x0a;
	} finally { await handle.close(); }
}

async function post(query: string, file: string): Promise<Posted> {
	const body = new URLSearchParams({ query, timeout: '60s' });
	let res: Response;
	try {
		res = await fetch(SPARQL, {
			method: 'POST', body, signal: AbortSignal.timeout(DEADLINE_MS),
			headers: { 'User-Agent': USER_AGENT, Accept: 'text/tab-separated-values' },
		});
	} catch (error) {
		if (!(error instanceof Error)) return { why: String(error) };
		if (error.name === 'TimeoutError') return { why: 'timeout' };
		const { cause } = error;
		const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
		return { why: String(code ?? error.message) };
	}
	if (res.status === 429 || res.status === 503) { await res.body?.cancel(); return { wait: retryAfter(res.headers.get('retry-after')) }; }
	if (res.status !== 200) {
		const text = (await res.text().catch(() => '')).slice(0, 300).replace(/\s+/g, ' ');
		return { why: `${res.status} ${text}`, fatal: res.status < 500 || res.status === 504 };
	}
	const part = file + '.part';
	try {
		if (!res.body) throw new Error('missing body');
		await pipeline(res.body, createWriteStream(part));
	} catch (error) {
		await rm(part, { force: true });
		return { why: 'cut off: ' + (error instanceof Error ? error.message : String(error)) };
	}
	if (!(await complete(part))) { await rm(part, { force: true }); return { why: 'answer cut off' }; }
	await rename(part, file);
	return 'ok';
}

export async function fetchTsv(dir: string, name: string, query: string): Promise<string | Error> {
	const file = `${dir}/${name}.tsv`;
	if (await exists(file)) return file;
	await mkdir(dir, { recursive: true });
	await acquire();
	try {
		for (let attempt = 0; ; attempt++) {
			await pace();
			const r = await post(PREFIXES + query, file);
			if (r === 'ok') return file;
			if (r.fatal) return new Error(`${name}: ${r.why}`);
			if (!attempt || r.wait !== undefined) await sleep(1000 * (r.wait || 5));
			if (attempt) return new Error(`${name}: ${r.why ?? 'query service busy'}`);
		}
	} finally { release(); }
}

const escapes: Record<string, string | undefined> = { t: '\t', n: '\n', r: '\r' };
const term = (cell: string | undefined) => {
	if (cell === undefined || cell === '') return undefined;
	if (cell[0] === '<') return cell.slice(cell.lastIndexOf('/') + 1, -1);
	if (cell[0] === '"') {
		const end = cell.lastIndexOf('"');
		return cell.slice(1, end).replace(/\\(.)/g, (_: string, c: string) => escapes[c] ?? c);
	}
	return cell;
};

export async function* rows(file: string): AsyncGenerator<Row> {
	const lines = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
	let head: string[] | null = null;
	for await (const line of lines) {
		if (!line) continue;
		const cells = line.split('\t');
		if (!head) { head = cells.map((h) => h.replace(/^\?/, '')); continue; }
		const row: Row = {};
		for (let i = 0; i < head.length; i++) row[head[i]] = term(cells[i]);
		yield row;
	}
}

export async function labelsOf(dir: string, ids: string[], tag = 'labels'): Promise<Map<string, string> | Error> {
	const out = new Map<string, string>(), list = [...new Set(ids)].sort();
	const batches: string[][] = [];
	for (let i = 0; i < list.length; i += 400) batches.push(list.slice(i, i + 400));
	const files = await Promise.all(batches.map((batch, i) => fetchTsv(dir, `${tag}-${i}`, `SELECT ?x ?en ?mul WHERE {
  VALUES ?x { ${batch.map((id) => 'wd:' + id).join(' ')} }
  OPTIONAL { ?x rdfs:label ?en . FILTER(LANG(?en) = "en") }
  OPTIONAL { ?x rdfs:label ?mul . FILTER(LANG(?mul) = "mul") }
}`)));
	for (const file of files) {
		if (file instanceof Error) return file;
		for await (const r of rows(file)) {
			const label = r.en ?? r.mul;
			if (r.x && label && !out.get(r.x)) out.set(r.x, label);
		}
	}
	return out;
}

let lastAction = 0;

export async function fetchWikipedia(dir: string, name: string, params: Record<string, string>) {
	const file = `${dir}/${name}.json`;
	if (await exists(file)) return decodeLead(JSON.parse(await readFile(file, 'utf8')));
	await mkdir(dir, { recursive: true });
	const url = 'https://en.wikipedia.org/w/api.php?' + new URLSearchParams({ ...params, format: 'json', formatversion: '2', maxlag: '5' });
	await acquire();
	try {
		for (let attempt = 0; attempt < 6; attempt++) {
			const now = Date.now(), at = Math.max(now, lastAction + 400);
			lastAction = at;
			if (at > now) await sleep(at - now);
			let res: Response;
			try { res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(30_000) }); }
			catch { await sleep(5000 * 2 ** attempt); continue; }
			if (res.status === 429 || res.status >= 500) { await res.body?.cancel(); await sleep(1000 * (retryAfter(res.headers.get('retry-after')) ?? 5 * 2 ** attempt)); continue; }
			const body = await res.text();
			if (res.status !== 200) return new Error(`${name}: ${res.status} ${body.slice(0, 200)}`);
			const json = decodeLead(JSON.parse(body));
			if (json.error?.code === 'maxlag') { await sleep(5000); continue; }
			if (json.error) return new Error(`${name}: ${json.error.code} ${json.error.info}`);
			await writeFile(file, body);
			return json;
		}
		return new Error(`${name}: no answer after 6 tries`);
	} finally { release(); }
}
