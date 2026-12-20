import { fileURLToPath } from 'node:url';
import * as BunFileSystem from '@effect/platform-bun/BunFileSystem';
import * as BunRuntime from '@effect/platform-bun/BunRuntime';
import * as Arr from 'effect/Array';
import * as Clock from 'effect/Clock';
import * as Console from 'effect/Console';
import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Function from 'effect/Function';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Rec from 'effect/Record';
import * as S from 'effect/Schema';
import * as Str from 'effect/String';
import { labelsOf, rows, type Row, Wikimedia } from './wikimedia.ts';
import { BY_HAND } from '../src/lib/data/hand.ts';
import { plural, pluralWord, findWord } from '../src/lib/data/english.ts';

/** Counts per key of each sub-key seen with it, such as each wording seen for one property. */
interface Tally {
	readonly bump: (key: string, sub: string) => void;
	readonly keys: () => ReadonlyArray<string>;
	readonly of: (key: string) => ReadonlyMap<string, number>;
	readonly count: (key: string, sub: string) => number;
}

interface Source {
	readonly prop: string;
	readonly tag: string;
	readonly title: (t: string) => string | null;
}

interface Answered {
	readonly source: Source;
	readonly fetched: ReadonlySet<string>;
	readonly prop: string;
	readonly file: string;
}

interface Raw {
	readonly title: string | null;
	readonly cls: string;
	readonly quals: ReadonlyMap<string, ReadonlyMap<string, string | null>>;
	readonly fromCategory: boolean;
}

type Qual =
	| { readonly p: string; readonly v: string; readonly label: string; readonly item: true }
	| { readonly p: string; readonly v: string; readonly label: string; readonly item: false; readonly year?: number };

interface Statement {
	readonly title: string;
	readonly cls: string;
	readonly quals: ReadonlyArray<Qual>;
}

interface Span {
	readonly start: number;
	readonly end: number;
	readonly slot: string;
	readonly q?: Qual;
}

type Article = readonly [v: string, article: boolean, slot: string, label: string];

interface Words {
	readonly form: ReadonlyMap<string, string>;
	readonly lowerFirst: (word: string) => boolean;
	readonly classPlural: (cls: string) => string | null;
	readonly valuePlurals: (q: Qual) => ReadonlyArray<string>;
}

/** What the word pass learned, beyond the words themselves. */
interface Learned {
	readonly words: Words;
	readonly classLabel: ReadonlyMap<string, string>;
	readonly classPlural: ReadonlyMap<string, string>;
	readonly valuePlural: ReadonlyMap<string, string>;
}

/** What the template pass counted over every usable statement. */
interface Templates {
	readonly total: number;
	readonly matched: number;
	readonly tally: Tally;
	readonly anyTally: Tally;
	readonly theSeen: Tally;
	readonly theByWord: Tally;
	readonly namesByWord: Tally;
	readonly slotThe: Tally;
	readonly classOf: Tally;
	readonly valueProp: ReadonlyMap<string, string>;
	readonly stats: ReadonlyMap<string, { readonly n: number; readonly matched: number }>;
	readonly usedPlural: ReadonlyMap<string, string>;
	readonly usedForm: ReadonlySet<string>;
	readonly templateClasses: ReadonlyMap<string, ReadonlySet<string>>;
	readonly valueUses: ReadonlyMap<string, number>;
}

interface Specific {
	readonly key: string;
	readonly template: string;
	readonly n: number;
}

/** The wordings chosen from the tallies, before the lead sentences settle which names take "the". */
interface Chosen {
	readonly d: Readonly<Record<string, string>>;
	readonly t: Readonly<Record<string, string>>;
	readonly specific: ReadonlyArray<Specific>;
	readonly theProps: ReadonlySet<string>;
	readonly theWords: ReadonlyArray<string>;
	readonly the: ReadonlySet<string>;
	readonly bare: ReadonlySet<string>;
	readonly generalThe: ReadonlySet<string>;
}

interface Lead {
	readonly the: ReadonlySet<string>;
	readonly bare: ReadonlySet<string>;
	readonly labels: ReadonlyMap<string, string>;
	readonly slotted: ReadonlySet<string>;
}

const TitlesJson = S.fromJsonString(S.Struct({
	about: S.String,
	t: S.Record(S.String, S.String),
	d: S.Record(S.String, S.String),
	plural: S.Record(S.String, S.NullOr(S.String)),
	form: S.Record(S.String, S.String),
	the: S.Array(S.String),
	bare: S.Array(S.String),
	theWords: S.Array(S.String),
}));
const encodeTitles = S.encodeEffect(TitlesJson);
type TitlesFile = typeof TitlesJson.Type;

const RAW = '/tmp/titles';
const TARGET = fileURLToPath(new URL('../src/lib/data/titles.json', import.meta.url));
const KEEP = Arr.contains(process.argv, '--keep');

const MIN_STATEMENTS = 3;
const MIN_TEMPLATE = 3;
const MAX_BYTES = 300_000;

const ANNOTATIONS = new Set(['P1545', 'P1810', 'P805', 'P3831', 'P5102', 'P1480', 'P1932', 'P2241', 'P7452', 'P1013', 'P4241', 'P580', 'P582', 'P813', 'P459', 'P1001']);

const EVENT_HEADS = new Set(['births', 'deaths', 'burials', 'suicides', 'establishments', 'disestablishments', 'events']);
const SLOT = /\{(?:C|P\d+(?:\.[ap])?)\}/gu;

/** Whether the first UTF-16 unit of a word is already lower case. */
const startsLower = (word: string) => {
	const first = Str.slice(word, 0, 1);
	return first === Str.toLowerCase(first);
};

/** A cell that holds text: an unbound variable and an empty literal both count as missing. */
const cell = (row: Row, name: string) => {
	const value = row[name];
	return value === '' ? undefined : value;
};

function usable(template: string) {
	if (/^\{P\d+\}$/u.test(template)) return false;
	const text = Str.replaceAll(template, SLOT, ' ');
	const words = Arr.filter(Str.split(text, /[\s-]+/u), Str.isNonEmpty);
	return !/[()\d]/u.test(text) && Arr.every(words, (w) => startsLower(w) && !EVENT_HEADS.has(w));
}

const split = (template: string) => (Str.split(template, ' ').length === 1 ? template : Str.split(Str.replace(template, /^\{[^}]*\}\s*/u, ''), ' ')[0]);

const lastWord = (text: string) => Arr.lastNonEmpty(Str.split(text, ' '));
const byNumber: Order.Order<string> = Order.mapInput(Order.Number, (id: string) => Number(Str.slice(id, 1)));
const byCount: Order.Order<readonly [string, number]> = Order.flip(Order.mapInput(Order.Number, ([, n]: readonly [string, number]) => n));
const isItem = (v: string) => /^Q\d+$/u.test(v);

const makeTally = (): Tally => {
	const counts = new Map<string, Map<string, number>>();
	return {
		bump: (key, sub) => {
			const m = counts.getOrInsertComputed(key, () => new Map<string, number>());
			m.set(sub, (m.get(sub) ?? 0) + 1);
		},
		keys: () => Arr.fromIterable(counts.keys()),
		of: (key) => counts.get(key) ?? new Map<string, number>(),
		count: (key, sub) => counts.get(key)?.get(sub) ?? 0,
	};
};

const top = (m: ReadonlyMap<string, number>, keep: (k: string) => boolean = () => true) => {
	let best: string | null = null;
	let n = 0;
	let all = 0;
	for (const [k, c] of m) {
		if (!keep(k)) continue;
		all += c;
		if (c > n || (c === n && best !== null && k < best)) {
			best = k;
			n = c;
		}
	}
	return { best, n, all };
};

/** The `n` most common wordings in one tally, with their counts. */
const topWordings = (m: ReadonlyMap<string, number>, n: number) => Function.pipe(
	Arr.fromIterable(m),
	Arr.sort(byCount),
	Arr.take(n),
	Arr.map(([tpl, count]) => `${tpl} ${count}`),
	Arr.join(' | ')
);

const SOURCES: ReadonlyArray<Source> = [
	{ prop: 'P4224', tag: 'st', title: (t) => (Str.startsWith(t, 'Category:') ? Str.slice(t, 'Category:'.length) : null) },
	{ prop: 'P360', tag: 'li', title: (t) => Str.replace(t, /^(?:lists?|tables?|timelines?|index) of\s+/iu, '') },
];

const qualifierCounts = Effect.fnUntraced(function* (source: Source) {
	const wikimedia = yield* Wikimedia;
	const file = yield* wikimedia.tsv(RAW, source.prop === 'P4224' ? 'qualifiers' : `qualifiers-${source.prop}`, `SELECT ?q (COUNT(DISTINCT ?st) AS ?n) WHERE {
  ?cat p:${source.prop} ?st . ?st ?q ?v . FILTER(STRSTARTS(STR(?q), "http://www.wikidata.org/prop/qualifier/P"))
} GROUP BY ?q`);
	const out = new Map<string, number>();
	for (const r of yield* rows(file)) {
		const q = cell(r, 'q');
		const n = cell(r, 'n');
		if (q !== undefined && n !== undefined) out.set(q, Number(n));
	}
	return out;
});

const partsFor = (n: number): ReadonlyArray<string> => (n <= 12_000 ? [''] : n <= 90_000 ? Str.split('123456789', '') : Arr.makeBy(90, (i) => String(i + 10)));

const statementQuery = (source: Source, prop: string, prefix: string) => `SELECT ?st ?title ?class ?q ?v ?en ?mul WHERE {
  ?cat p:${source.prop} ?st . ?st pq:${prop} ?any . ?st ps:${source.prop} ?class .
  ${prefix === '' ? '' : `FILTER(STRSTARTS(STR(?cat), "http://www.wikidata.org/entity/Q${prefix}"))`}
  ?st ?q ?v . FILTER(STRSTARTS(STR(?q), "http://www.wikidata.org/prop/qualifier/P"))
  ?cat rdfs:label ?title . FILTER(LANG(?title) = "en")
  OPTIONAL { ?v rdfs:label ?en . FILTER(LANG(?en) = "en") }
  OPTIONAL { ?v rdfs:label ?mul . FILTER(LANG(?mul) = "mul") }
}`;

const lexemePlurals = Effect.fnUntraced(function* () {
	const wikimedia = yield* Wikimedia;
	const file = yield* wikimedia.tsv(RAW, 'lexemes', `SELECT ?concept ?lemma ?plural WHERE {
  ?sense wdt:P5137 ?concept .
  ?lexeme ontolex:sense ?sense ; dct:language wd:Q1860 ; wikibase:lemma ?lemma ; ontolex:lexicalForm ?form .
  ?form wikibase:grammaticalFeature wd:Q146786 ; ontolex:representation ?plural .
  FILTER NOT EXISTS { ?form wikibase:grammaticalFeature wd:Q146233 }
}`);
	const out = new Map<string, { plurals: Array<string>; lemmas: Array<string> }>();
	for (const r of yield* rows(file)) {
		const concept = cell(r, 'concept');
		const form = cell(r, 'plural');
		const lemma = cell(r, 'lemma');
		if (concept === undefined || form === undefined || Str.endsWith(form, '\'')) continue;
		const entry = out.getOrInsertComputed(concept, () => ({ plurals: [], lemmas: [] }));
		if (!Arr.contains(entry.plurals, form)) entry.plurals.push(form);
		if (lemma !== undefined && !Arr.contains(entry.lemmas, lemma)) entry.lemmas.push(lemma);
	}
	return out;
});

const demonyms = Effect.fnUntraced(function* () {
	const wikimedia = yield* Wikimedia;
	const file = yield* wikimedia.tsv(RAW, 'demonyms', `SELECT ?x ?d WHERE { ?x wdt:P1549 ?d . FILTER(LANG(?d) = "en") }`);
	const out = new Map<string, Array<string>>();
	for (const r of yield* rows(file)) {
		const x = cell(r, 'x');
		const d = r['d'];
		if (x !== undefined && d !== undefined) out.getOrInsertComputed(x, () => []).push(d);
	}
	return out;
});

const statementsIn = Effect.fnUntraced(function* (file: string, source: Source) {
	const out = new Map<string, { readonly title: string | null; readonly cls: string; readonly quals: Map<string, Map<string, string | null>>; readonly fromCategory: boolean }>();
	for (const r of yield* rows(file)) {
		const st = cell(r, 'st');
		const title = cell(r, 'title');
		const cls = cell(r, 'class');
		const q = cell(r, 'q');
		const v = r['v'];
		if (st === undefined || title === undefined || cls === undefined || q === undefined || v === undefined) continue;
		const s = out.getOrInsertComputed(st, () => ({ title: source.title(title), cls, quals: new Map(), fromCategory: source.prop === 'P4224' }));
		const values = s.quals.getOrInsertComputed(q, () => new Map());
		const known = values.get(v);
		if (known === undefined || known === null || known === '') values.set(v, r['en'] ?? r['mul'] ?? null);
	}
	return out;
});

function prepare(s: Raw): Statement | null {
	if (s.title === null || s.title === '' || !isItem(s.cls)) return null;
	const quals: Array<Qual> = [];
	for (const [p, values] of s.quals) {
		if (ANNOTATIONS.has(p)) continue;
		const only = Arr.fromIterable(values)[0];
		if (values.size !== 1 || only === undefined) return null;
		const [v, label] = only;
		if (isItem(v)) {
			if (label === null || label === '') return null;
			quals.push({ p, v, label, item: true });
			continue;
		}
		const year = /^(-?\d+)-\d\d-\d\dT/u.exec(v)?.[1];
		if (year !== undefined) {
			if (Str.startsWith(year, '-')) return null;
			quals.push({ p, v, label: String(Number(year)), item: false, year: Number(year) });
			continue;
		}
		if (/^[a-z]+:|^_:|genid/u.test(v) || v.length > 60) return null;
		quals.push({ p, v, label: v, item: false });
	}
	if (quals.length === 0 || quals.length > 3) return null;
	return { title: s.title, cls: s.cls, quals };
}

// Reads one answer file at a time, so only that file's statements are in memory.
const eachStatement = Effect.fnUntraced(function* (files: ReadonlyArray<Answered>, visit: (s: Raw) => void) {
	for (const { source, fetched, prop, file } of files) {
		const statements = yield* statementsIn(file, source);
		for (const s of statements.values()) {
			const own = Function.pipe(Arr.fromIterable(s.quals.keys()), Arr.filter((p) => fetched.has(p)), Arr.sort(byNumber));
			if (own[0] === prop) visit(s);
		}
	}
});

function spansOf(st: Statement, words: Words): ReadonlyArray<Span> | null {
	const spans: Array<Span> = [];
	const free = (start: number, end: number) => Arr.every(spans, (s) => end <= s.start || start >= s.end);
	const place = (surface: string, tag: { readonly slot: string; readonly q?: Qual }) => {
		for (let i = findWord(st.title, surface); i !== -1; i = findWord(st.title, surface, i + 1)) {
			if (free(i, i + surface.length)) {
				spans.push({ start: i, end: i + surface.length, ...tag });
				return true;
			}
		}
		return false;
	};
	for (const q of Arr.sort(st.quals, Order.flip(Order.mapInput(Order.Number, (qual: Qual) => qual.label.length)))) {
		const surfaces: Array<readonly [surface: string, form: string]> = [[q.label, '']];
		if (q.item) {
			const form = words.form.get(q.v);
			if (form !== undefined) surfaces.push([form, '.a']);
			for (const pl of words.valuePlurals(q)) surfaces.push([pl, '.p']);
		} else if (q.year !== undefined && q.year % 10 === 0) surfaces.push([`${q.year}s`, '']);
		if (!Arr.some(surfaces, ([surface, form]) => place(surface, { slot: `{${q.p}${form}}`, q }))) return null;
	}
	const cp = words.classPlural(st.cls);
	if (cp !== null) place(cp, { slot: '{C}' });
	return Arr.sort(spans, Order.mapInput(Order.Number, (s: Span) => s.start));
}

function templateOf(st: Statement, spans: ReadonlyArray<Span>, words: Words) {
	let out = '';
	let at = 0;
	const the: Array<Article> = [];
	for (const s of spans) {
		let lit = Str.slice(st.title, at, s.start);
		const { q } = s;
		if (q?.item === true && !/^the\s/iu.test(q.label) && s.start > 0) {
			const article = /(?:^|\s)the\s$/iu.test(lit);
			the.push([q.v, article, s.slot, q.label]);
			if (article) lit = Str.replace(lit, /the\s$/iu, '');
		}
		out += lit + s.slot;
		at = s.end;
	}
	out = Str.trim(Str.replaceAll(out + Str.slice(st.title, at), /\s+/gu, ' '));
	if (!Str.startsWith(out, '{') && words.lowerFirst(Str.split(out, ' ')[0])) out = Str.toLowerCase(Str.slice(out, 0, 1)) + Str.slice(out, 1);
	return { template: out, the };
}

/** The values whose lead sentences are worth reading: the most used, the famous, and the most used values of each property. */
const namesToCheck = Effect.fnUntraced(function* (valueUses: ReadonlyMap<string, number>, props: ReadonlyArray<string>, theProps: ReadonlySet<string>, valueProp: ReadonlyMap<string, string>, generalThe: ReadonlySet<string>) {
	const wikimedia = yield* Wikimedia;
	const pick = new Set(Function.pipe(Arr.fromIterable(valueUses), Arr.sort(byCount), Arr.take(3000), Arr.map(([v]) => v)));
	const slotted = new Set(Function.pipe(Arr.fromIterable(valueProp), Arr.filter(([, p]) => theProps.has(p)), Arr.map(([v]) => v)));
	const famous = yield* wikimedia.tsv(RAW, 'famous', `SELECT ?x WHERE { ?x wikibase:sitelinks ?n . FILTER(?n >= 150) FILTER NOT EXISTS { ?x wdt:P31 wd:Q5 } }`);
	for (const r of yield* rows(famous)) {
		const x = cell(r, 'x');
		if (x !== undefined && isItem(x)) pick.add(x);
	}
	const hubProps = Function.pipe(Arr.fromIterable(new Set(props)), Arr.filter((p) => p !== 'P31' && p !== 'P279'), Arr.sort(byNumber));
	const hubs = yield* Effect.forEach(hubProps, (p) => wikimedia.tsv(RAW, `hubs-${p}`, `SELECT ?v WHERE { ?x wdt:${p} ?v . FILTER(isIRI(?v)) } GROUP BY ?v HAVING(COUNT(?x) >= 500) ORDER BY DESC(COUNT(?x)) LIMIT 1000`).pipe(
		Effect.catchTag('WikimediaError', (error) => Console.log(`  skipped the most used values of ${p}: ${Str.slice(error.message, 0, 120)}`).pipe(Effect.as(null)))
	), { concurrency: 'unbounded' });
	for (const [p, file] of Arr.zip(hubProps, hubs)) {
		if (file === null) continue;
		for (const r of yield* rows(file)) {
			const v = cell(r, 'v');
			if (v === undefined || !isItem(v)) continue;
			pick.add(v);
			if (generalThe.has(p)) slotted.add(v);
		}
	}
	return { pick, slotted };
});

/** The English Wikipedia article title of each value that has one, and the name each value goes by. */
const articleTitles = Effect.fnUntraced(function* (ids: ReadonlyArray<string>) {
	const wikimedia = yield* Wikimedia;
	const titleFiles = yield* Effect.forEach(Arr.chunksOf(ids, 400), (batch, i) => wikimedia.tsv(RAW, `enwiki-${i}`, `SELECT ?x ?title ?en ?mul WHERE {
  VALUES ?x { ${Function.pipe(batch, Arr.map((id) => `wd:${id}`), Arr.join(' '))} }
  ?article schema:about ?x ; schema:isPartOf <https://en.wikipedia.org/> ; schema:name ?title .
  OPTIONAL { ?x rdfs:label ?en . FILTER(LANG(?en) = "en") }
  OPTIONAL { ?x rdfs:label ?mul . FILTER(LANG(?mul) = "mul") }
}`), { concurrency: 'unbounded' });
	const byTitle = new Map<string, string>();
	const labels = new Map<string, string>();
	for (const file of titleFiles) {
		for (const r of yield* rows(file)) {
			const x = cell(r, 'x');
			const title = cell(r, 'title');
			if (x === undefined || title === undefined) continue;
			byTitle.set(title, x);
			labels.set(x, r['en'] ?? r['mul'] ?? Str.replace(title, /\s*\([^()]*\)$/u, ''));
		}
	}
	return { byTitle, labels };
});

/** The intro extract of each title in one chunk, following continuations, with the redirects that led to them. */
const extracts = Effect.fnUntraced(function* (chunk: ReadonlyArray<string>, i: number) {
	const wikimedia = yield* Wikimedia;
	const pages: Array<{ readonly title: string; readonly extract?: string }> = [];
	const links: Array<{ readonly from: string; readonly to: string }> = [];
	let more: Readonly<Record<string, string>> = {};
	for (let n = 0; n < 20; n++) {
		const answer = yield* wikimedia.wikipedia(RAW, `lead-${i}${n > 0 ? `-${n}` : ''}`, {
			action: 'query', prop: 'extracts', exintro: '1', explaintext: '1', exsentences: '1', exlimit: '20', redirects: '1', titles: Arr.join(chunk, '|'), ...more,
		});
		pages.push(...Arr.filter(answer.query?.pages ?? [], (page) => page.extract !== undefined));
		links.push(...(answer.query?.normalized ?? []), ...(answer.query?.redirects ?? []));
		if (answer.continue === undefined) break;
		more = answer.continue;
	}
	return { pages, links };
});

const leadArticles = Effect.fnUntraced(function* (valueUses: ReadonlyMap<string, number>, props: ReadonlyArray<string>, theProps: ReadonlySet<string>, valueProp: ReadonlyMap<string, string>, generalThe: ReadonlySet<string>) {
	const { pick, slotted } = yield* namesToCheck(valueUses, props, theProps, valueProp, generalThe);
	const { byTitle, labels } = yield* articleTitles(Arr.sort(Arr.fromIterable(pick), byNumber));
	const chunks = Arr.chunksOf(Arr.sort(Arr.fromIterable(byTitle.keys()), Order.String), 20);
	yield* Console.log(`${pick.size} names to check, ${byTitle.size} with an English Wikipedia article, ${chunks.length} extract requests`);
	const answers = yield* Effect.forEach(chunks, (chunk, i) => extracts(chunk, i).pipe(
		Effect.catchTag('WikimediaError', (error) => Console.log(`  ${Str.slice(error.message, 0, 160)}`).pipe(Effect.as(null)))
	), { concurrency: 'unbounded' });
	const the = new Set<string>();
	const bare = new Set<string>();
	for (const answer of answers) {
		if (answer === null) continue;
		const back = new Map(Arr.map(answer.links, (x) => [x.to, x.from] as const));
		for (const page of answer.pages) {
			let title: string | undefined = page.title;
			let v = byTitle.get(title);
			for (let i = 0; i < 2 && v === undefined && title !== undefined; i++) {
				title = back.get(title);
				if (title !== undefined) v = byTitle.get(title);
			}
			if (v === undefined) continue;
			const text = Str.trim(page.extract ?? '');
			const name = labels.get(v);
			if (text === '' || name === undefined || name === '' || /^the\s/iu.test(name)) continue;
			if (findWord(text, `The ${name}`) === 0) the.add(v);
			else if (findWord(text, name) === 0) bare.add(v);
		}
	}
	const step = Math.max(1, Math.floor(the.size / 20));
	const sample = Function.pipe(Arr.fromIterable(the), Arr.filter((_, i) => i % step === 0), Arr.take(20), Arr.map((v) => `the ${labels.get(v) ?? ''} (${v})`), Arr.join(', '));
	yield* Console.log(`lead sentences: ${the.size} names take "the", ${bare.size} do not; an even sample: ${sample}`);
	return { the, bare, labels, slotted };
});

/** Asks for every qualified statement whose qualifier is used often enough, split so that no answer grows too large. */
const fetchStatements = Effect.fnUntraced(function* () {
	const jobs: Array<{ readonly source: Source; readonly fetched: ReadonlySet<string>; readonly prop: string; readonly prefix: string }> = [];
	for (const source of SOURCES) {
		const counts = yield* qualifierCounts(source);
		const props = Function.pipe(Arr.fromIterable(counts), Arr.filter(([p, n]) => n >= MIN_STATEMENTS && !ANNOTATIONS.has(p)), Arr.sort(Order.mapInput(byNumber, ([p]: readonly [string, number]) => p)));
		const fetched = new Set(Arr.map(props, ([p]) => p));
		yield* Console.log(`${counts.size} qualifier properties on ${source.prop} statements, ${props.length} used ${MIN_STATEMENTS} or more times`);
		for (const [prop, count] of props) for (const prefix of partsFor(count)) jobs.push({ source, fetched, prop, prefix });
	}
	const wikimedia = yield* Wikimedia;
	let done = 0;
	return yield* Effect.forEach(jobs, ({ source, fetched, prop, prefix }) => Effect.gen(function* () {
		const file = yield* wikimedia.tsv(RAW, `${source.tag}-${prop}-${prefix === '' ? 'all' : prefix}`, statementQuery(source, prop, prefix));
		done += 1;
		if (done % 50 === 0 || done === jobs.length) yield* Console.log(`  ${done} of ${jobs.length} statement queries done`);
		return { source, fetched, prop, file };
	}), { concurrency: 'unbounded' });
});

/** Learns from the titles themselves which plurals, adjectives and capitals English editors use. */
const learnWords = Effect.fnUntraced(function* (files: ReadonlyArray<Answered>) {
	const classes = new Set<string>();
	yield* eachStatement(files, (s) => {
		if (isItem(s.cls)) classes.add(s.cls);
	});
	const [classLabel, lexemes, demonym] = yield* Effect.all([labelsOf(RAW, Arr.fromIterable(classes), 'classes'), lexemePlurals(), demonyms()], { concurrency: 'unbounded' });
	yield* Console.log(`${classes.size} classes, ${lexemes.size} items with English lexeme plurals, ${demonym.size} items with demonyms`);

	const classSeen = makeTally();
	const valueSeen = makeTally();
	const formSeen = makeTally();
	const caseSeen = new Map<string, [lower: number, upper: number]>();
	const classCandidates = (cls: string) => {
		const label = classLabel.get(cls);
		const lex = lexemes.get(cls);
		if (label === undefined) return [];
		const own = lex === undefined ? [] : [...lex.plurals, ...Arr.filter(lex.lemmas, (w) => pluralWord(w) === w)];
		return Arr.dedupe([plural(label), ...own]);
	};
	const valuePlurals = (q: Qual) => Arr.dedupe([plural(q.label), ...(lexemes.get(q.v)?.plurals ?? [])]);
	yield* eachStatement(files, (s) => {
		const st = prepare(s);
		if (st === null) return;
		for (const c of classCandidates(st.cls)) if (findWord(st.title, c) !== -1) classSeen.bump(st.cls, c);
		for (const w of Arr.drop(Str.split(st.title, /\s+/u), 1)) {
			const word = Str.replaceAll(w, /^\P{L}+|\P{L}+$/gu, '');
			if (word === '') continue;
			const seen = caseSeen.getOrInsertComputed(Str.toLowerCase(word), () => [0, 0]);
			seen[startsLower(word) ? 0 : 1] += 1;
		}
		for (const q of st.quals) {
			if (!q.item || findWord(st.title, q.label) !== -1) continue;
			for (const pl of valuePlurals(q)) if (findWord(st.title, pl) !== -1) valueSeen.bump(q.v, pl);
			for (const d of demonym.get(q.v) ?? []) if (findWord(st.title, d) !== -1) formSeen.bump(q.v, d);
		}
	});
	return { classLabel, lexemes, caseSeen, classSeen, valueSeen, formSeen };
});

/** Settles the plurals and adjectives the titles use most, and how each word is capitalized. */
const settleWords = Effect.fnUntraced(function* (files: ReadonlyArray<Answered>) {
	const { classLabel, lexemes, caseSeen, classSeen, valueSeen, formSeen } = yield* learnWords(files);
	const classPlural = new Map<string, string>();
	const valuePlural = new Map<string, string>();
	const form = new Map<string, string>();
	for (const cls of classSeen.keys()) {
		const t = top(classSeen.of(cls));
		if (t.best !== null && t.n >= 2) classPlural.set(cls, t.best);
	}
	for (const v of valueSeen.keys()) {
		const t = top(valueSeen.of(v));
		if (t.best !== null) valuePlural.set(v, t.best);
	}
	for (const v of formSeen.keys()) {
		const t = top(formSeen.of(v));
		if (t.best !== null && t.n >= 2) form.set(v, t.best);
	}
	const common = new Set<string>();
	for (const { plurals, lemmas } of lexemes.values()) for (const w of [...plurals, ...lemmas]) if (startsLower(w)) common.add(w);
	const words: Words = {
		form,
		lowerFirst: (word) => {
			const w = Str.toLowerCase(Str.replace(word, /\P{L}+$/u, ''));
			const seen = caseSeen.get(w);
			return common.has(w) || seen === undefined || seen[0] >= seen[1];
		},
		classPlural: (cls) => {
			const label = classLabel.get(cls);
			return classPlural.get(cls) ?? (label === undefined ? null : plural(label));
		},
		valuePlurals: (q) => [valuePlural.get(q.v) ?? plural(q.label)],
	};
	return { words, classLabel, classPlural, valuePlural } satisfies Learned;
});

/** Counts, for every usable statement, the wording its title gives each set of qualifiers and where it says "the". */
const tallyTemplates = Effect.fnUntraced(function* (files: ReadonlyArray<Answered>, words: Words) {
	const counted = {
		tally: makeTally(), anyTally: makeTally(), theSeen: makeTally(), theByWord: makeTally(), namesByWord: makeTally(), slotThe: makeTally(), classOf: makeTally(),
		valueProp: new Map<string, string>(), stats: new Map<string, { n: number; matched: number }>(), usedPlural: new Map<string, string>(),
		usedForm: new Set<string>(), templateClasses: new Map<string, Set<string>>(), valueUses: new Map<string, number>(),
	};
	let total = 0;
	let matched = 0;
	yield* eachStatement(files, (s) => {
		const st = prepare(s);
		if (st === null) return;
		total += 1;
		const ps = Arr.sort(Arr.map(st.quals, (q) => q.p), byNumber);
		const key = Arr.join(ps, '+');
		const stat = counted.stats.getOrInsertComputed(key, () => ({ n: 0, matched: 0 }));
		stat.n += 1;
		if (ps.length === 1 && s.fromCategory) counted.classOf.bump(key, st.cls);
		for (const q of st.quals) if (q.item) counted.valueUses.set(q.v, (counted.valueUses.get(q.v) ?? 0) + 1);
		const spans = spansOf(st, words);
		if (spans === null) return;
		const { template, the } = templateOf(st, spans, words);
		if (template.length > 90 || !Str.includes(template, '{P')) return;
		matched += 1;
		stat.matched += 1;
		for (const [v, article, slot, label] of the) {
			const said = article ? 'the' : 'none';
			const word = lastWord(label);
			counted.theSeen.bump(v, said);
			counted.theByWord.bump(word, said);
			if (Str.includes(label, ' ')) counted.namesByWord.bump(word, v);
			counted.slotThe.bump(`${template}\t${slot}`, said);
			counted.valueProp.set(v, Str.split(Str.slice(slot, 1, -1), '.')[0]);
		}
		for (const { q, slot } of spans) {
			if (q === undefined) continue;
			if (Str.endsWith(slot, '.p}')) counted.usedPlural.set(q.v, q.label);
			if (Str.endsWith(slot, '.a}')) counted.usedForm.add(q.v);
		}
		counted.tally.bump(`${st.cls} ${key}`, template);
		counted.anyTally.bump(key, template);
		const spread = counted.templateClasses.getOrInsertComputed(`${key}\t${template}`, () => new Set());
		if (spread.size < 3) spread.add(st.cls);
		if (Str.includes(template, '{C}')) counted.tally.bump(key, template);
	});
	yield* Console.log(`${matched} of ${total} usable statements gave a template`);
	return { ...counted, total, matched } satisfies Templates;
});

/** Each property's usual class, when nearly every category with only that qualifier names the same one. */
const usualClasses = (classOf: Tally) => {
	const d: Record<string, string> = {};
	for (const key of classOf.keys()) {
		const best = top(classOf.of(key));
		if (best.best !== null && best.all >= 5 && best.n / best.all >= 0.8) d[key] = best.best;
	}
	return d;
};

/** The wording for each set of qualifiers, and the class-specific wordings that differ from it. */
const wordings = (counted: Templates, words: Words, d: Readonly<Record<string, string>>) => {
	const t: Record<string, string> = {};
	for (const key of counted.anyTally.keys()) {
		const named = top(counted.tally.of(key), usable);
		const any = top(counted.anyTally.of(key), usable);
		const seenWith = Arr.fromIterable(counted.templateClasses.get(`${key}\t${String(any.best)}`) ?? []);
		const noun = any.best === null ? '' : Str.toLowerCase(split(any.best));
		const wide = seenWith.length >= 3 && !Arr.some(seenWith, (c) => lastWord(Str.toLowerCase(words.classPlural(c) ?? '')) === noun);
		const own = any.best !== null && !Str.includes(any.best, '{C}') && !Str.includes(key, '+') && any.n >= 3 * named.n && (wide || (/^\{P[^}]*\}$/u.test(split(any.best)) && d[key] !== undefined));
		const best = own ? any : named;
		if (best.best !== null && best.n >= MIN_TEMPLATE && (best.n >= 10 || (best.n >= 5 && best.n >= 0.34 * best.all))) t[key] = best.best;
	}
	const specific: Array<Specific> = [];
	for (const key of counted.tally.keys()) {
		const property = Str.split(key, ' ')[1];
		if (property === undefined) continue;
		const best = top(counted.tally.of(key), usable);
		if (best.best !== null && best.n >= MIN_TEMPLATE && best.best !== t[property] && best.n / best.all >= 0.2) specific.push({ key, template: best.best, n: best.n });
	}
	return { t, specific };
};

/** Puts "the" before each slot that the titles with this wording mostly give one. */
const withThe = (slotThe: Tally, template: string) => {
	let out = '';
	let at = 0;
	for (const [i, part] of Str.split(template, /(\{P\d+(?:\.[ap])?\})/u).entries()) {
		const y = slotThe.count(`${template}\t${part}`, 'the');
		const n = slotThe.count(`${template}\t${part}`, 'none');
		out += i % 2 === 1 && at > 0 && y >= 3 && y >= 0.6 * (y + n) ? `the ${part}` : part;
		at += part.length;
	}
	return out;
};

/** Chooses every wording, and from the titles alone, which names take "the". */
const choose = (counted: Templates, words: Words): Chosen => {
	const d = usualClasses(counted.classOf);
	const chosen = wordings(counted, words, d);
	const t = Rec.map(chosen.t, (template) => withThe(counted.slotThe, template));
	const specific = Arr.map(chosen.specific, (s) => ({ ...s, template: withThe(counted.slotThe, s.template) }));
	const theProps = new Set<string>();
	for (const tpl of [...Rec.values(t), ...Arr.map(specific, (s) => s.template)]) {
		for (const m of Str.matchAll(tpl, /the \{(P\d+)/gu)) if (m[1] !== undefined) theProps.add(m[1]);
	}
	const theWords: Array<string> = [];
	for (const w of counted.theByWord.keys()) {
		const y = counted.theByWord.count(w, 'the');
		const n = counted.theByWord.count(w, 'none');
		if (y >= 5 && y >= 0.8 * (y + n) && /^\p{Lu}/u.test(w) && counted.namesByWord.of(w).size >= 3) theWords.push(w);
	}
	const the = new Set<string>();
	const bare = new Set<string>();
	for (const v of counted.theSeen.keys()) {
		const y = counted.theSeen.count(v, 'the');
		const n = counted.theSeen.count(v, 'none');
		if (y >= 2 && y > n) the.add(v);
		else if (n >= 2 && y === 0 && theProps.has(counted.valueProp.get(v) ?? '')) bare.add(v);
	}
	const generalThe = new Set(Arr.filter(Rec.keys(t), (k) => /^P\d+$/u.test(k) && Str.includes(t[k] ?? '', `the {${k}`)));
	return { d, t, specific, theProps, theWords, the, bare, generalThe };
};

/** Lets the lead sentences overrule the titles on which names take "the". */
const settleArticles = (chosen: Chosen, lead: Lead) => {
	const the = new Set(chosen.the);
	const bare = new Set(chosen.bare);
	for (const v of lead.the) {
		the.add(v);
		bare.delete(v);
	}
	for (const v of lead.bare) {
		the.delete(v);
		if (lead.slotted.has(v) || Arr.contains(chosen.theWords, lastWord(lead.labels.get(v) ?? ''))) bare.add(v);
	}
	return { the: Arr.fromIterable(the), bare: Arr.fromIterable(bare) };
};

/** The plurals and adjectives the wordings need that the page's own rules would not produce. */
const exceptions = (chosen: Chosen, learned: Learned, counted: Templates) => {
	const pluralOut: Record<string, string | null> = {};
	for (const [cls, pl] of learned.classPlural) if (pl !== plural(learned.classLabel.get(cls) ?? '')) pluralOut[cls] = pl;
	for (const cls of Rec.values(chosen.d)) pluralOut[cls] ??= learned.words.classPlural(cls);
	for (const [v, label] of counted.usedPlural) {
		const pl = learned.valuePlural.get(v);
		if (pl !== undefined && pl !== plural(label)) pluralOut[v] = pl;
	}
	const formOut: Record<string, string> = {};
	for (const v of counted.usedForm) {
		const adjective = learned.words.form.get(v);
		if (adjective !== undefined) formOut[v] = adjective;
	}
	return { plural: pluralOut, form: formOut };
};

/** Encodes the titles file with as many class-specific wordings as fit, dropping the rarest tenth until it does. */
const encodeFitting = Effect.fnUntraced(function* (most: number, build: (k: number) => TitlesFile) {
	let k = most;
	let json = yield* encodeTitles(build(k));
	while (json.length > MAX_BYTES && k > 0) {
		k = Math.floor(k * 0.9);
		json = yield* encodeTitles(build(k));
	}
	return { json, k };
});

const writeTitles = Effect.fnUntraced(function* (chosen: Chosen, learned: Learned, counted: Templates, lead: Lead, today: string) {
	const { the, bare } = settleArticles(chosen, lead);
	const { plural: pluralOut, form: formOut } = exceptions(chosen, learned, counted);
	const specific = Arr.sort(chosen.specific, Order.combine(Order.flip(Order.mapInput(Order.Number, (s: Specific) => s.n)), Order.mapInput(Order.String, (s: Specific) => s.key)));
	const build = (k: number): TitlesFile => {
		const templates: Record<string, string> = { ...chosen.t };
		for (const s of Arr.take(specific, k)) templates[s.key] = s.template;
		return {
			about: `Built ${today} by scripts/build-titles.ts. Templates use Wikidata labels and qualified P4224/P360 statements (${counted.matched} of ${counted.total} matched). English Wikipedia intro extracts supply the/bare overrides.`,
			t: Rec.fromEntries(Arr.sort(Rec.toEntries(templates), Order.mapInput(Order.String, ([key]: readonly [string, string]) => key))),
			d: chosen.d, plural: pluralOut, form: formOut, the: Arr.sort(the, byNumber), bare: Arr.sort(bare, byNumber), theWords: Arr.sort(chosen.theWords, Order.String),
		};
	};
	const { json, k } = yield* encodeFitting(specific.length, build);
	const fs = yield* FileSystem.FileSystem;
	yield* fs.writeFileString(TARGET, `${json}\n`);
	const { size } = yield* fs.stat(TARGET);
	yield* Console.log(`wrote titles.json, ${size} bytes: ${Rec.keys(chosen.t).length} property wordings, ${k} of ${specific.length} class-specific wordings, ${Rec.keys(chosen.d).length} usual classes, ${Rec.keys(pluralOut).length} plurals, ${Rec.keys(formOut).length} adjectives, ${the.length} names with "the", ${bare.length} without, ${chosen.theWords.length} last words that take it`);
});

const report = Effect.fnUntraced(function* (chosen: Chosen, counted: Templates) {
	const summary = Function.pipe(
		Arr.fromIterable(counted.stats),
		Arr.filter(([key]) => !Str.includes(key, '+')),
		Arr.sort(Order.flip(Order.mapInput(Order.Number, ([, s]: readonly [string, { readonly n: number }]) => s.n))),
		Arr.take(40),
		Arr.map(([key, s]) => `${Str.padEnd(key, 7)} ${Str.padStart(String(s.n), 7)} ${Str.padStart(String(Math.round((100 * s.matched) / s.n)), 3)}%  ${chosen.t[key] ?? '-'}  [${topWordings(counted.anyTally.of(key), 3)}]`)
	);
	yield* Console.log(`property, statements, share matched, chosen wording, top wordings for any class\n${Arr.join(summary, '\n')}`);
	const show = Function.pipe(
		Arr.findFirst(process.argv, (a) => Str.startsWith(a, '--show=')),
		Option.match({ onNone: (): ReadonlyArray<string> => [], onSome: (a) => Str.split(Str.slice(a, '--show='.length), ',') })
	);
	for (const key of show) yield* Console.log(`${key}: ${topWordings(counted.anyTally.of(key), 6)}`);
});

const main = Effect.gen(function* () {
	const started = yield* Clock.currentTimeMillis;
	const now = yield* DateTime.now;
	const files = yield* fetchStatements();
	const learned = yield* settleWords(files);
	const counted = yield* tallyTemplates(files, learned.words);
	const chosen = choose(counted, learned.words);
	const leadProps = [...Arr.filter(Rec.keys(chosen.t), (k) => /^P\d+$/u.test(k)), ...Rec.keys(chosen.d), ...Rec.keys(BY_HAND)];
	const lead = yield* leadArticles(counted.valueUses, leadProps, chosen.theProps, counted.valueProp, chosen.generalThe);
	yield* writeTitles(chosen, learned, counted, lead, DateTime.formatIsoDate(now));
	yield* report(chosen, counted);
	const fs = yield* FileSystem.FileSystem;
	if (!KEEP) yield* fs.remove(RAW, { recursive: true, force: true });
	const finished = yield* Clock.currentTimeMillis;
	yield* Console.log(`done in ${Math.round((finished - started) / 1000)} s`);
});

BunRuntime.runMain(main.pipe(Effect.provide([Wikimedia.layer, BunFileSystem.layer])));
