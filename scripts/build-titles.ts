import { writeFile, rm, stat } from 'node:fs/promises';
import { fetchTsv, fetchWikipedia, rows, labelsOf } from './wikimedia.ts';
import { BY_HAND } from '../src/lib/data/hand.ts';
import { plural, pluralWord, findWord } from '../src/lib/data/english.ts';
import type { TitleData } from '../src/lib/data/titles.ts';

type Labels = Map<string, string>;

type Lookup = Map<string | undefined, string>;

type Tally = Map<string, Map<string, number>>;

interface Source {
	prop: string;
	tag: string;
	title: (t: string) => string | null;
}

interface Job {
	source: Source;
	fetched: Set<string>;
	prop: string;
	prefix: string;
}
type Answered = Omit<Job, 'prefix'> & { file: string };

interface Raw {
	title: string | null;
	cls: string;
	quals: Map<string, Map<string, string | null>>;
	fromCategory: boolean;
}

type Qual =
	| { p: string; v: string; label: string; item: true }
	| { p: string; v: string; label: string; item: false; year?: number };

interface Statement {
	title: string;
	cls: string;
	quals: Qual[];
}

interface Span {
	start: number;
	end: number;
	slot: string;
	q?: Qual;
}

interface Words {
	form: Map<string, string>;
	lowerFirst: (word: string) => boolean;
	classPlural: (cls: string) => string | null;
	valuePlurals: (q: Qual) => string[];
}

interface StatementRow {
	st: string;
	title: string;
	class: string;
	q: string;
	v: string;
	en?: string;
	mul?: string;
}

interface Lead {
	query?: {
		pages?: { title: string; extract?: string }[];
		normalized?: { from: string; to: string }[];
		redirects?: { from: string; to: string }[];
	};
	continue?: Record<string, string>;
}

const RAW = '/tmp/titles';
const TARGET = new URL('../src/lib/data/titles.json', import.meta.url);
const KEEP = process.argv.includes('--keep');

const MIN_STATEMENTS = 3;
const MIN_TEMPLATE = 3;
const MAX_BYTES = 300_000;

const ANNOTATIONS = new Set(['P1545', 'P1810', 'P805', 'P3831', 'P5102', 'P1480', 'P1932', 'P2241', 'P7452', 'P1013', 'P4241', 'P580', 'P582', 'P813', 'P459', 'P1001']);

const EVENT_HEADS = new Set(['births', 'deaths', 'burials', 'suicides', 'establishments', 'disestablishments', 'events']);
const SLOT = /\{(?:C|P\d+(?:\.[ap])?)\}/g;

function usable(template: string) {
	if (/^\{P\d+\}$/.test(template)) return false;
	const words = template.replace(SLOT, ' ').split(/[\s-]+/).filter(Boolean);
	return !/[()\d]/.test(template.replace(SLOT, ' ')) && words.every((w) => w[0] === w[0].toLowerCase() && !EVENT_HEADS.has(w));
}

const split = (template: string) => (template.split(' ').length === 1 ? template : template.replace(/^\{[^}]*\}\s*/, '').split(' ')[0]);

const byNumber = (a: string, b: string) => Number(a.slice(1)) - Number(b.slice(1));
const isItem = (v: string) => /^Q\d+$/.test(v);
const bump = (map: Tally, key: string, sub: string, n = 1) => { const m = map.get(key) ?? map.set(key, new Map()).get(key)!; m.set(sub, (m.get(sub) ?? 0) + n); };
const top = (m: Map<string, number> | undefined, keep: (k: string) => boolean = () => true) => { let best: string | null = null, n = 0, all = 0; for (const [k, c] of m ?? []) { if (!keep(k)) continue; all += c; if (c > n || (c === n && k < best!)) { best = k; n = c; } } return { best, n, all }; };
const fail = (error: { message?: string }): never => { console.error(String(error.message ?? error)); process.exit(1); };
const need = <T>(value: T | Error) => (value instanceof Error ? fail(value) : value);

const SOURCES: Source[] = [
	{ prop: 'P4224', tag: 'st', title: (t) => (t.startsWith('Category:') ? t.slice('Category:'.length) : null) },
	{ prop: 'P360', tag: 'li', title: (t) => t.replace(/^(?:lists?|tables?|timelines?|index) of\s+/i, '') },
];

async function qualifierCounts(source: Source) {
	const file = need(await fetchTsv(RAW, source.prop === 'P4224' ? 'qualifiers' : `qualifiers-${source.prop}`, `SELECT ?q (COUNT(DISTINCT ?st) AS ?n) WHERE {
  ?cat p:${source.prop} ?st . ?st ?q ?v . FILTER(STRSTARTS(STR(?q), "http://www.wikidata.org/prop/qualifier/P"))
} GROUP BY ?q`));
	const out = new Map<string, number>();
	for await (const r of rows<{ q: string; n: string }>(file)) out.set(r.q, Number(r.n));
	return out;
}

const partsFor = (n: number) => (n <= 12_000 ? [''] : n <= 90_000 ? '123456789'.split('') : Array.from({ length: 90 }, (_, i) => String(i + 10)));

const statementQuery = (source: Source, prop: string, prefix: string) => `SELECT ?st ?title ?class ?q ?v ?en ?mul WHERE {
  ?cat p:${source.prop} ?st . ?st pq:${prop} ?any . ?st ps:${source.prop} ?class .
  ${prefix ? `FILTER(STRSTARTS(STR(?cat), "http://www.wikidata.org/entity/Q${prefix}"))` : ''}
  ?st ?q ?v . FILTER(STRSTARTS(STR(?q), "http://www.wikidata.org/prop/qualifier/P"))
  ?cat rdfs:label ?title . FILTER(LANG(?title) = "en")
  OPTIONAL { ?v rdfs:label ?en . FILTER(LANG(?en) = "en") }
  OPTIONAL { ?v rdfs:label ?mul . FILTER(LANG(?mul) = "mul") }
}`;

async function lexemePlurals() {
	const file = need(await fetchTsv(RAW, 'lexemes', `SELECT ?concept ?lemma ?plural WHERE {
  ?sense wdt:P5137 ?concept .
  ?lexeme ontolex:sense ?sense ; dct:language wd:Q1860 ; wikibase:lemma ?lemma ; ontolex:lexicalForm ?form .
  ?form wikibase:grammaticalFeature wd:Q146786 ; ontolex:representation ?plural .
  FILTER NOT EXISTS { ?form wikibase:grammaticalFeature wd:Q146233 }
}`));
	const out = new Map<string, { plurals: string[]; lemmas: string[] }>();
	for await (const r of rows<{ concept: string; lemma: string; plural: string }>(file)) {
		if (!r.plural || /'$/.test(r.plural)) continue;
		const entry = out.get(r.concept) ?? out.set(r.concept, { plurals: [], lemmas: [] }).get(r.concept)!;
		if (!entry.plurals.includes(r.plural)) entry.plurals.push(r.plural);
		if (r.lemma && !entry.lemmas.includes(r.lemma)) entry.lemmas.push(r.lemma);
	}
	return out;
}

async function demonyms() {
	const file = need(await fetchTsv(RAW, 'demonyms', `SELECT ?x ?d WHERE { ?x wdt:P1549 ?d . FILTER(LANG(?d) = "en") }`));
	const out = new Map<string, string[]>();
	for await (const r of rows<{ x: string; d: string }>(file)) (out.get(r.x) ?? out.set(r.x, []).get(r.x)!).push(r.d);
	return out;
}

async function statementsIn(file: string, source: Source) {
	const out = new Map<string, Raw>();
	for await (const r of rows<StatementRow>(file)) {
		if (!r.st || !r.title || !r.q || r.v === undefined) continue;
		const s = out.get(r.st) ?? out.set(r.st, { title: source.title(r.title), cls: r.class, quals: new Map(), fromCategory: source.prop === 'P4224' }).get(r.st)!;
		const values = s.quals.get(r.q) ?? s.quals.set(r.q, new Map()).get(r.q)!;
		const label = r.en ?? r.mul ?? null;
		if (!values.get(r.v)) values.set(r.v, label);
	}
	return out;
}

function prepare(s: Raw): Statement | null {
	if (!s.title || !isItem(s.cls)) return null;
	const quals: Qual[] = [];
	for (const [p, values] of s.quals) {
		if (ANNOTATIONS.has(p)) continue;
		if (values.size !== 1) return null;
		const [[v, label]] = values;
		if (isItem(v)) { if (!label) return null; quals.push({ p, v, label, item: true }); continue; }
		const date = /^(-?\d+)-\d\d-\d\dT/.exec(v);
		if (date) { if (date[1].startsWith('-')) return null; quals.push({ p, v, label: String(Number(date[1])), item: false, year: Number(date[1]) }); continue; }
		if (/^[a-z]+:|^_:|genid/.test(v) || v.length > 60) return null;
		quals.push({ p, v, label: v, item: false });
	}
	if (!quals.length || quals.length > 3) return null;
	return { title: s.title, cls: s.cls, quals };
}

async function* statements(files: Answered[]) {
	for (const { source, fetched, prop, file } of files) {
		for (const s of (await statementsIn(file, source)).values()) {
			const own = [...s.quals.keys()].filter((p) => fetched.has(p)).sort(byNumber);
			if (own[0] !== prop) continue;
			yield s;
		}
	}
}

function spansOf(st: Statement, words: Words): Span[] | null {
	const spans: Span[] = [];
	const free = (start: number, end: number) => spans.every((s) => end <= s.start || start >= s.end);
	const place = (surface: string, tag: { slot: string; q?: Qual }) => {
		for (let i = findWord(st.title, surface); i !== -1; i = findWord(st.title, surface, i + 1)) {
			if (free(i, i + surface.length)) { spans.push({ start: i, end: i + surface.length, ...tag }); return true; }
		}
		return false;
	};
	for (const q of [...st.quals].sort((a, b) => b.label.length - a.label.length)) {
		const surfaces: [surface: string, form: string][] = [[q.label, '']];
		if (q.item) {
			const form = words.form.get(q.v); if (form) surfaces.push([form, '.a']);
			for (const pl of words.valuePlurals(q)) surfaces.push([pl, '.p']);
		} else if (q.year !== undefined && q.year % 10 === 0) surfaces.push([q.year + 's', '']);
		if (!surfaces.some(([surface, form]) => place(surface, { slot: `{${q.p}${form}}`, q }))) return null;
	}
	const cp = words.classPlural(st.cls);
	if (cp) place(cp, { slot: '{C}' });
	return spans.sort((a, b) => a.start - b.start);
}

function templateOf(st: Statement, spans: Span[], words: Words) {
	let out = '', at = 0;
	const the: [v: string, article: boolean, slot: string, label: string][] = [];
	for (const s of spans) {
		let lit = st.title.slice(at, s.start);
		if (s.q?.item && !/^the\s/i.test(s.q.label) && s.start > 0) {
			const article = /(^|\s)the\s$/i.test(lit);
			the.push([s.q.v, article, s.slot, s.q.label]);
			if (article) lit = lit.replace(/the\s$/i, '');
		}
		out += lit + s.slot;
		at = s.end;
	}
	out = (out + st.title.slice(at)).replace(/\s+/g, ' ').trim();
	if (out[0] !== '{' && words.lowerFirst(out.split(' ')[0])) out = out[0].toLowerCase() + out.slice(1);
	return { template: out, the };
}

async function leadArticles(valueUses: Map<string, number>, props: string[], theProps: Set<string>, valueProp: Map<string, string>, generalThe: Set<string>) {
	const pick = new Set([...valueUses].sort((a, b) => b[1] - a[1]).slice(0, 3000).map(([v]) => v));
	const slotted = new Set([...valueProp].filter(([, p]) => theProps.has(p)).map(([v]) => v));
	const famous = need(await fetchTsv(RAW, 'famous', `SELECT ?x WHERE { ?x wikibase:sitelinks ?n . FILTER(?n >= 150) FILTER NOT EXISTS { ?x wdt:P31 wd:Q5 } }`));
	for await (const r of rows<{ x: string }>(famous)) if (isItem(r.x)) pick.add(r.x);
	const hubProps = [...new Set(props)].filter((p) => p !== 'P31' && p !== 'P279').sort(byNumber);
	const hubs = await Promise.all(hubProps.map((p) => fetchTsv(RAW, `hubs-${p}`, `SELECT ?v WHERE { ?x wdt:${p} ?v . FILTER(isIRI(?v)) } GROUP BY ?v HAVING(COUNT(?x) >= 500) ORDER BY DESC(COUNT(?x)) LIMIT 1000`)));
	for (const [i, file] of hubs.entries()) {
		if (file instanceof Error) { console.log(`  skipped the most used values of ${hubProps[i]}: ${file.message.slice(0, 120)}`); continue; }
		for await (const r of rows<{ v: string }>(file)) if (isItem(r.v)) { pick.add(r.v); if (generalThe.has(hubProps[i])) slotted.add(r.v); }
	}
	const ids = [...pick].sort(byNumber), batches: string[][] = [];
	for (let i = 0; i < ids.length; i += 400) batches.push(ids.slice(i, i + 400));
	const titleFiles = await Promise.all(batches.map((batch, i) => fetchTsv(RAW, `enwiki-${i}`, `SELECT ?x ?title ?en ?mul WHERE {
  VALUES ?x { ${batch.map((id) => 'wd:' + id).join(' ')} }
  ?article schema:about ?x ; schema:isPartOf <https://en.wikipedia.org/> ; schema:name ?title .
  OPTIONAL { ?x rdfs:label ?en . FILTER(LANG(?en) = "en") }
  OPTIONAL { ?x rdfs:label ?mul . FILTER(LANG(?mul) = "mul") }
}`)));
	const byTitle: Labels = new Map(), labels: Labels = new Map();
	for (const file of titleFiles) for await (const r of rows<{ x: string; title: string; en?: string; mul?: string }>(need(file))) {
		byTitle.set(r.title, r.x);
		labels.set(r.x, r.en ?? r.mul ?? r.title.replace(/\s*\([^()]*\)$/, ''));
	}
	const titles = [...byTitle.keys()].sort(), chunks: string[][] = [];
	for (let i = 0; i < titles.length; i += 20) chunks.push(titles.slice(i, i + 20));
	console.log(`${pick.size} names to check, ${titles.length} with an English Wikipedia article, ${chunks.length} extract requests`);
	const extracts = async (chunk: string[], i: number) => {
		const pages: { title: string; extract?: string }[] = [], links: { from: string; to: string }[] = [];
		let more: Record<string, string> = {};
		for (let n = 0; n < 20; n++) {
			const answer = await fetchWikipedia<Lead>(RAW, `lead-${i}${n ? `-${n}` : ''}`, {
				action: 'query', prop: 'extracts', exintro: '1', explaintext: '1', exsentences: '1', exlimit: '20', redirects: '1', titles: chunk.join('|'), ...more,
			});
			if (answer instanceof Error) return answer;
			pages.push(...(answer.query?.pages ?? []).filter((page) => page.extract !== undefined));
			links.push(...(answer.query?.normalized ?? []), ...(answer.query?.redirects ?? []));
			if (!answer.continue) break;
			more = answer.continue;
		}
		return { pages, links };
	};
	const answers = await Promise.all(chunks.map(extracts));
	const the = new Set<string>(), bare = new Set<string>();
	for (const answer of answers) {
		if (answer instanceof Error) { console.log(`  ${answer.message.slice(0, 160)}`); continue; }
		const back: Lookup = new Map(answer.links.map((x) => [x.to, x.from]));
		for (const page of answer.pages) {
			const v = byTitle.get(page.title) ?? (byTitle as Lookup).get(back.get(page.title)) ?? (byTitle as Lookup).get(back.get(back.get(page.title)));
			const text = (page.extract ?? '').trim(), name = (labels as Lookup).get(v);
			if (!v || !text || !name || /^the\s/i.test(name)) continue;
			if (findWord(text, 'The ' + name) === 0) the.add(v);
			else if (findWord(text, name) === 0) bare.add(v);
		}
	}
	const step = Math.max(1, Math.floor(the.size / 20)), sample = [...the].filter((_, i) => i % step === 0).slice(0, 20);
	console.log(`lead sentences: ${the.size} names take "the", ${bare.size} do not; an even sample: ${sample.map((v) => `the ${labels.get(v)} (${v})`).join(', ')}`);
	return { the, bare, labels, slotted };
}

async function main() {
	const started = Date.now();
	const jobs: Job[] = [];
	for (const source of SOURCES) {
		const counts = await qualifierCounts(source);
		const props = [...counts].filter(([p, n]) => n >= MIN_STATEMENTS && !ANNOTATIONS.has(p)).map(([p]) => p).sort(byNumber);
		const fetched = new Set(props);
		console.log(`${counts.size} qualifier properties on ${source.prop} statements, ${props.length} used ${MIN_STATEMENTS} or more times`);
		for (const prop of props) for (const prefix of partsFor(counts.get(prop)!)) jobs.push({ source, fetched, prop, prefix });
	}
	let done = 0;
	const files = await Promise.all(jobs.map(async ({ source, fetched, prop, prefix }) => {
		const file = need(await fetchTsv(RAW, `${source.tag}-${prop}-${prefix || 'all'}`, statementQuery(source, prop, prefix)));
		if (++done % 50 === 0 || done === jobs.length) console.log(`  ${done} of ${jobs.length} statement queries done`);
		return { source, fetched, prop, file };
	}));

	const classes = new Set<string>();
	for await (const s of statements(files)) if (isItem(s.cls)) classes.add(s.cls);
	const [classLabel, lexemes, demonym] = await Promise.all([labelsOf(RAW, [...classes], 'classes'), lexemePlurals(), demonyms()]);
	need(classLabel);
	console.log(`${classes.size} classes, ${lexemes.size} items with English lexeme plurals, ${demonym.size} items with demonyms`);

	const classSeen: Tally = new Map(), valueSeen: Tally = new Map(), formSeen: Tally = new Map(), caseSeen = new Map<string, [lower: number, upper: number]>();
	const classCandidates = (cls: string) => {
		const label = (classLabel as Labels).get(cls), lex = lexemes.get(cls);
		if (!label) return [];
		const own = lex ? [...lex.plurals, ...lex.lemmas.filter((w) => pluralWord(w) === w)] : [];
		return [...new Set([plural(label), ...own])];
	};
	const valuePlurals = (q: Qual) => [...new Set([plural(q.label), ...(lexemes.get(q.v)?.plurals ?? [])])];
	for await (const s of statements(files)) {
		const st = prepare(s);
		if (!st) continue;
		for (const c of classCandidates(st.cls)) if (findWord(st.title, c) !== -1) bump(classSeen, st.cls, c);
		for (const w of st.title.split(/\s+/).slice(1)) {
			const word = w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
			if (word) { const c = caseSeen.get(word.toLowerCase()) ?? caseSeen.set(word.toLowerCase(), [0, 0]).get(word.toLowerCase())!; c[word[0] === word[0].toLowerCase() ? 0 : 1]++; }
		}
		for (const q of st.quals) {
			if (!q.item || findWord(st.title, q.label) !== -1) continue;
			for (const pl of valuePlurals(q)) if (findWord(st.title, pl) !== -1) bump(valueSeen, q.v, pl);
			for (const d of demonym.get(q.v) ?? []) if (findWord(st.title, d) !== -1) bump(formSeen, q.v, d);
		}
	}
	const classPlural: Labels = new Map(), valuePlural: Labels = new Map(), form: Labels = new Map();
	for (const [cls, m] of classSeen) { const t = top(m); if (t.n >= 2) classPlural.set(cls, t.best!); }
	for (const [v, m] of valueSeen) { const t = top(m); valuePlural.set(v, t.best!); }
	for (const [v, m] of formSeen) { const t = top(m); if (t.n >= 2) form.set(v, t.best!); }
	const common = new Set<string>();
	for (const { plurals, lemmas } of lexemes.values()) for (const w of [...plurals, ...lemmas]) if (w[0] === w[0].toLowerCase()) common.add(w);
	const words: Words = {
		form,
		lowerFirst: (word) => {
			const w = word.replace(/[^\p{L}]+$/u, '').toLowerCase(), c = caseSeen.get(w);
			return common.has(w) || !c || c[0] >= c[1];
		},
		classPlural: (cls) => classPlural.get(cls) ?? ((classLabel as Labels).get(cls) ? plural((classLabel as Labels).get(cls)!) : null),
		valuePlurals: (q) => (valuePlural.has(q.v) ? [valuePlural.get(q.v)!] : [plural(q.label)]),
	};

	const tally: Tally = new Map(), theSeen: Tally = new Map(), theByWord: Tally = new Map(), namesByWord: Tally = new Map(), slotThe: Tally = new Map(), valueProp: Labels = new Map(), classOf: Tally = new Map(), stats = new Map<string, { n: number; matched: number }>();
	let total = 0, matched = 0;
	const usedPlural: Labels = new Map(), usedForm = new Set<string>(), anyTally: Tally = new Map(), templateClasses = new Map<string, Set<string>>(), valueUses = new Map<string, number>();
	for await (const s of statements(files)) {
		const st = prepare(s);
		if (!st) continue;
		total++;
		const ps = st.quals.map((q) => q.p).sort(byNumber), key = ps.join('+');
		const stat = stats.get(key) ?? stats.set(key, { n: 0, matched: 0 }).get(key)!;
		stat.n++;
		if (ps.length === 1 && s.fromCategory) bump(classOf, key, st.cls);
		for (const q of st.quals) if (q.item) valueUses.set(q.v, (valueUses.get(q.v) ?? 0) + 1);
		const spans = spansOf(st, words);
		if (!spans) continue;
		const { template, the } = templateOf(st, spans, words);
		if (template.length > 90 || !/\{P/.test(template)) continue;
		matched++; stat.matched++;
		for (const [v, article, slot, label] of the) {
			bump(theSeen, v, article ? 'the' : 'none');
			bump(theByWord, label.split(' ').pop()!, article ? 'the' : 'none');
			if (label.includes(' ')) bump(namesByWord, label.split(' ').pop()!, v);
			bump(slotThe, `${template}\t${slot}`, article ? 'the' : 'none');
			valueProp.set(v, slot.slice(1, -1).split('.')[0]);
		}
		for (const s2 of spans) if (s2.q) { if (s2.slot.endsWith('.p}')) usedPlural.set(s2.q.v, s2.q.label); if (s2.slot.endsWith('.a}')) usedForm.add(s2.q.v); }
		bump(tally, `${st.cls} ${key}`, template);
		bump(anyTally, key, template);
		const spread = templateClasses.get(`${key}\t${template}`) ?? templateClasses.set(`${key}\t${template}`, new Set()).get(`${key}\t${template}`)!;
		if (spread.size < 3) spread.add(st.cls);
		if (template.includes('{C}')) bump(tally, key, template);
	}
	console.log(`${matched} of ${total} usable statements gave a template`);

	const d: TitleData['d'] = {};
	for (const [key, m] of classOf) { const best = top(m); if (best.all >= 5 && best.n / best.all >= 0.8) d[key] = best.best!; }

	const t: TitleData['t'] = {};
	for (const [key, m] of anyTally) {
		const named = top(tally.get(key), usable), any = top(m, usable);
		const seenWith = [...(templateClasses.get(`${key}\t${any.best}`) ?? [])];
		const noun = any.best ? split(any.best).toLowerCase() : '';
		const wide = seenWith.length >= 3 && !seenWith.some((c) => (words.classPlural(c) ?? '').toLowerCase().split(' ').pop() === noun);
		const own = any.best && !any.best.includes('{C}') && !key.includes('+') && any.n >= 3 * named.n && (wide || (/^\{P[^}]*\}$/.test(split(any.best)) && !!d[key]));
		const best = own ? any : named;
		if (best.n >= MIN_TEMPLATE && (best.n >= 10 || (best.n >= 5 && best.n >= 0.34 * best.all))) t[key] = best.best!;
	}
	const specific: { key: string; template: string; n: number }[] = [];
	for (const [key, m] of tally) {
		if (!key.includes(' ')) continue;
		const best = top(m, usable), generic = t[key.split(' ')[1]];
		if (best.n >= MIN_TEMPLATE && best.best !== generic && best.n / best.all >= 0.2) specific.push({ key, template: best.best!, n: best.n });
	}

	const withThe = (template: string) => template.replace(/\{P\d+(?:\.[ap])?\}/g, (slot: string, at: number) => {
		const m = slotThe.get(`${template}\t${slot}`), y = m?.get('the') ?? 0, n = m?.get('none') ?? 0;
		return at > 0 && y >= 3 && y >= 0.6 * (y + n) ? `the ${slot}` : slot;
	});
	for (const key of Object.keys(t)) t[key] = withThe(t[key]);
	for (const s of specific) s.template = withThe(s.template);
	const theProps = new Set([...Object.values(t), ...specific.map((s) => s.template)].flatMap((tpl) => [...tpl.matchAll(/the \{(P\d+)/g)].map((m) => m[1])));
	const theWords: string[] = [];
	for (const [w, m] of theByWord) { const y = m.get('the') ?? 0, n = m.get('none') ?? 0; if (y >= 5 && y >= 0.8 * (y + n) && /^\p{Lu}/u.test(w) && (namesByWord.get(w)?.size ?? 0) >= 3) theWords.push(w); }
	const theSet = new Set<string>(), bareSet = new Set<string>();
	for (const [v, m] of theSeen) {
		const y = m.get('the') ?? 0, n = m.get('none') ?? 0;
		if (y >= 2 && y > n) theSet.add(v);
		else if (n >= 2 && y === 0 && theProps.has(valueProp.get(v)!)) bareSet.add(v);
	}
	const generalThe = new Set(Object.entries(t).filter(([k, tpl]) => /^P\d+$/.test(k) && tpl.includes(`the {${k}`)).map(([k]) => k));
	const lead = await leadArticles(valueUses, [...Object.keys(t).filter((k) => /^P\d+$/.test(k)), ...Object.keys(d), ...Object.keys(BY_HAND)], theProps, valueProp, generalThe);
	for (const v of lead.the) { theSet.add(v); bareSet.delete(v); }
	for (const v of lead.bare) { theSet.delete(v); if (lead.slotted.has(v) || theWords.includes(lead.labels.get(v)?.split(' ').pop()!)) bareSet.add(v); }
	const the = [...theSet], bare = [...bareSet];

	const pluralOut: TitleData['plural'] = {};
	for (const [cls, pl] of classPlural) if (pl !== plural((classLabel as Labels).get(cls) ?? '')) pluralOut[cls] = pl;
	for (const cls of Object.values(d)) pluralOut[cls] ??= words.classPlural(cls);
	for (const [v, label] of usedPlural) if (valuePlural.has(v) && valuePlural.get(v) !== plural(label)) pluralOut[v] = valuePlural.get(v)!;
	const formOut: TitleData['form'] = {};
	for (const v of usedForm) formOut[v] = form.get(v)!;

	specific.sort((a, b) => b.n - a.n || (a.key < b.key ? -1 : 1));
	const build = (k: number): TitleData & { about: string } => {
		const templates = { ...t };
		for (const s of specific.slice(0, k)) templates[s.key] = s.template;
		const sorted = Object.fromEntries(Object.entries(templates).sort(([a], [b]) => (a < b ? -1 : 1)));
		return {
			about: `Built ${new Date().toISOString().slice(0, 10)} by scripts/build-titles.ts from ${total} qualified Wikidata "category contains" (P4224) and "is a list of" (P360) statements with English titles; ${matched} gave a wording.`,
			t: sorted, d, plural: pluralOut, form: formOut, the: the.sort(byNumber), bare: bare.sort(byNumber), theWords: theWords.sort(),
		};
	};
	let k = specific.length, json = JSON.stringify(build(k));
	while (json.length > MAX_BYTES && k > 0) { k = Math.floor(k * 0.9); json = JSON.stringify(build(k)); }
	await writeFile(TARGET, json + '\n');
	const size = (await stat(TARGET)).size;
	console.log(`wrote titles.json, ${size} bytes: ${Object.keys(t).length} property wordings, ${k} of ${specific.length} class-specific wordings, ${Object.keys(d).length} usual classes, ${Object.keys(pluralOut).length} plurals, ${Object.keys(formOut).length} adjectives, ${the.length} names with "the", ${bare.length} without, ${theWords.length} last words that take it`);

	const summary = [...stats].filter(([key]) => !key.includes('+')).sort((a, b) => b[1].n - a[1].n).slice(0, 40)
		.map(([key, s]) => `${key.padEnd(7)} ${String(s.n).padStart(7)} ${String(Math.round((100 * s.matched) / s.n)).padStart(3)}%  ${t[key] ?? '-'}  [${[...(anyTally.get(key) ?? [])].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([tpl, n]) => `${tpl} ${n}`).join(' | ')}]`);
	console.log('property, statements, share matched, chosen wording, top wordings for any class\n' + summary.join('\n'));
	const show = process.argv.find((a) => a.startsWith('--show='))?.slice('--show='.length).split(',') ?? [];
	for (const key of show) console.log(`${key}: ${[...(anyTally.get(key) ?? [])].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([tpl, n]) => `${tpl} ${n}`).join(' | ')}`);
	if (!KEEP) await rm(RAW, { recursive: true, force: true });
	console.log(`done in ${Math.round((Date.now() - started) / 1000)} s`);
}

main().catch(fail);
