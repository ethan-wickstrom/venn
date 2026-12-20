import { fileURLToPath } from 'node:url';
import { BunFileSystem, BunRuntime } from '@effect/platform-bun';
import { Console, DateTime, Effect, FileSystem } from 'effect';
import * as S from 'effect/Schema';
import { labelsOf, Wikimedia } from './wikimedia.ts';
import { titleOf } from '../src/lib/data/titles.ts';

interface Parsed {
	cls: string | null;
	facts: { property: string; value: string }[];
}

interface Listed extends Parsed {
	source: string;
	id: string;
	size: number;
}

const decodeHidden = S.decodeUnknownEffect(S.fromJsonString(S.Array(S.Struct({
	id: S.String, where: S.String, tags: S.Array(S.String), count: S.Number
}))));
const reading = S.optionalKey(S.NullOr(S.Struct({ facts: S.optionalKey(S.Array(S.String)), size: S.Number })));
const decodeBaseline = S.decodeUnknownEffect(S.fromJsonString(S.Struct({
	results: S.Array(S.Struct({ id: S.String, final: reading, closestCandidate: reading }))
})));

const BENCH = new URL('../../bench/', import.meta.url);
const TARGET = fileURLToPath(new URL('../../research/titles-check.md', import.meta.url));
const RAW = '/tmp/titles-check';

const JUDGED: Record<string, [string, 'fluent' | 'awkward' | 'wrong', string?]> = {
	"hidden:films-ridley-scott:Q11424 P57=Q56005": ["Films directed by Ridley Scott", 'fluent'],
	"hidden:novels-orwell:Q7725634 P50=Q3335 P7937=Q8261": ["Novels by George Orwell", 'fluent'],
	"hidden:albums-radiohead:- P175=Q44190 P7937=Q208569": ["Radiohead studio albums", 'fluent'],
	"hidden:us-presidents:Q5 P39=Q11696": ["Presidents of the United States", 'fluent'],
	"hidden:us-states:Q35657": ["U.S. states", 'fluent'],
	"hidden:planets:Q634 P397=Q525": ["Planets of Sun", 'awkward', "\"the Sun\""],
	"hidden:nba-teams:Q13393265 P118=Q155223": ["Basketball teams whose league or competition is the National Basketball Association", 'awkward', "fallback wording"],
	"hidden:zelda-games:Q7889 P179=Q12393": ["The Legend of Zelda video games", 'fluent'],
	"hidden:films-ridley-scott-scifi:Q11424 P136=Q471839 P57=Q56005": ["Science fiction films by Ridley Scott", 'fluent'],
	"hidden:novels-agatha-christie:Q7725634 P50=Q35064 P7937=Q8261": ["Novels by Agatha Christie", 'fluent'],
	"hidden:members-beatles:- P463=Q1299": ["The Beatles members", 'fluent'],
	"hidden:nobel-physics:Q5 P166=Q38104": ["Recipients of the Nobel Prize in Physics", 'fluent'],
	"hidden:countries-south-america:Q6256 P30=Q18": ["Countries in South America", 'fluent'],
	"hidden:terrestrial-planets:Q128207 P397=Q525": ["Terrestrial planets of Sun", 'awkward', "\"the Sun\""],
	"hidden:films-spielberg:Q11424 P57=Q8877": ["Films directed by Steven Spielberg", 'fluent'],
	"hidden:novels-hercule-poirot:Q7725634 P674=Q170534 P7937=Q8261": ["Novels featuring Hercule Poirot", 'fluent'],
	"hidden:operas-mozart:- P7937=Q1344 P86=Q254": ["Operas scored by Wolfgang Amadeus Mozart", 'awkward', "\"scored\" suits film music, operas are composed"],
	"hidden:apollo-moonwalkers:- P793=Q42882411": ["Things whose significant event is walk on the Moon", 'awkward', "no class given, so \"things\""],
	"hidden:eu-members:Q6256 P463=Q458": ["European Union members", 'fluent'],
	"hidden:moons-jupiter:Q2537 P397=Q319": ["Moons of Jupiter", 'fluent'],
	"hidden:films-nolan:Q11424 P57=Q25191": ["Films directed by Christopher Nolan", 'fluent'],
	"hidden:novels-dostoevsky:Q7725634 P50=Q991 P7937=Q8261": ["Novels by Fyodor Dostoyevsky", 'fluent'],
	"hidden:impressionist-painters:- P106=Q1028181 P135=Q40415": ["Painters whose movement is Impressionism", 'awkward', "fallback; editors would write \"Impressionist painters\""],
	"hidden:nato-members:Q6256 P463=Q7184": ["NATO members", 'fluent'],
	"hidden:noble-gases:- P279=Q19609": ["Noble gases", 'fluent'],
	"hidden:films-kubrick:Q11424 P57=Q2001": ["Films directed by Stanley Kubrick", 'fluent'],
	"hidden:novels-harry-potter:Q7725634 P179=Q8337 P7937=Q8261": ["Harry Potter novels", 'fluent'],
	"hidden:wives-henry-viii:- P26=Q38370": ["Wives of Henry VIII of England", 'fluent'],
	"hidden:euro-countries:Q6256 P38=Q4916": ["Countries whose currency is euro", 'awkward', "\"the euro\""],
	"hidden:constellations-iau:Q131403485": ["IAU constellations", 'fluent'],
	"baseline:films-ridley-scott-scifi:- P361=Q823422 P57=Q56005": ["Films of National Film Registry directed by Ridley Scott", 'awkward', "\"the National Film Registry\""],
	"baseline:films-kubrick:- P437=Q723685 P57=Q2001": ["Films directed by Stanley Kubrick whose distribution format is video on demand", 'awkward', "fallback wording"],
	"baseline:films-hitchcock:Q11424 P162=Q7374": ["Films produced by Alfred Hitchcock", 'fluent'],
	"baseline:films-tarantino:- P57=Q3772 P840=Q30": ["Films directed by Quentin Tarantino and set in the United States", 'fluent'],
	"baseline:films-miyazaki:Q20650540 P57=Q55400": ["Anime films directed by Hayao Miyazaki", 'fluent'],
	"baseline:films-studio-ghibli:- P179=Q104830727 P272=Q182950": ["Things that are part of the series Studio Ghibli Feature Films and whose production company is Studio Ghibli", 'awkward', "no class given"],
	"baseline:films-pixar:- P179=Q2732470": ["Things that are part of the series list of Pixar films", 'awkward', "the reading names a list item as the series"],
	"baseline:novels-agatha-christie:- P179=Q122441953": ["Things that are part of the series canon of Hercule Poirot", 'awkward', "no class given"],
	"baseline:novels-hercule-poirot:- P674=Q170534 P7937=Q8261": ["Novels featuring Hercule Poirot", 'fluent'],
	"baseline:novels-dostoevsky:Q7725634 P1433=Q1850566": ["Literary works published in the Russian Messenger", 'fluent'],
	"baseline:novels-harry-potter:- P179=Q8337 P7937=Q8261": ["Harry Potter novels", 'fluent'],
	"baseline:plays-shakespeare:Q116476516 P50=Q692": ["Dramatic works by William Shakespeare", 'fluent'],
	"baseline:plays-shakespeare-tragedies:Q116476516 P136=Q80930 P50=Q692": ["Tragedy dramatic works by William Shakespeare", 'awkward', "\"tragedies\" would be the noun"],
	"baseline:albums-radiohead:Q482994 P175=Q44190": ["Radiohead albums", 'fluent'],
	"baseline:operas-mozart:- P179=Q1922620": ["Things that are part of the series list of operas by Wolfgang Amadeus Mozart", 'awkward', "the reading names a list item as the series"],
	"baseline:us-presidents:Q5 P21=Q6581097 P39=Q862444": ["Male first families of the United States", 'wrong', "says the families are male; the members are people"],
	"baseline:nobel-physics:- P1441=Q26963166": ["Things whose present in work is Marie Curie: The Courage of Knowledge", 'wrong', "\"whose present in work is\" is not English"],
	"baseline:f1-champions:- P1344=Q69713": ["1994 Formula One World Championship contestants", 'fluent'],
	"baseline:impressionist-painters:- P800=Q23402": ["Things whose notable work is Musée d'Orsay", 'awkward', "no class given"],
	"baseline:children-queen-victoria:- P22=Q152245": ["Children of Prince Albert of Saxe-Coburg and Gotha", 'fluent'],
	"baseline:twelve-olympians:Q113103481": ["Olympian gods", 'fluent'],
	"baseline:us-state-capitals:Q62049 P31=Q1549591": ["County seats that are big cities", 'fluent'],
	"baseline:countries-south-america:Q3624078 P30=Q18": ["Sovereign states in South America", 'fluent'],
	"baseline:eu-members:Q3624078 P463=Q141720": ["European Air Transport Command members", 'fluent'],
	"baseline:nato-members:Q3624078 P30=Q1349417 P463=Q7184": ["NATO members in Earth's surface", 'wrong', "\"in Earth's surface\" is not English"],
	"baseline:g7-members:- P463=Q1764511": ["G7 members", 'fluent'],
	"baseline:brics-members:Q859563": ["Secular states", 'fluent'],
	"baseline:ivy-league:- P463=Q49113": ["Ivy League members", 'fluent'],
	"baseline:olympic-host-cities:Q174844": ["Megacities", 'fluent'],
	"baseline:rivers-europe-long:Q4022 P131=Q985 P17=Q40": ["Rivers in Baden-Württemberg, Austria", 'fluent'],
};

function parseWhere(where: string): Parsed | null {
	if (/VALUES|UNION|\?s |\?g |quantity|FILTER\(\?/.test(where)) return null;
	let cls: string | null = null;
	const facts: Parsed['facts'] = [];
	for (const m of where.replaceAll(/FILTER NOT EXISTS \{[^}]*\}/g, '').matchAll(/(?:\?x wdt:|ps:)(P\d+)(?:\/wdt:P279\*)? wd:(Q\d+)/g)) {
		if (m[1] === 'P31' && !cls) cls = m[2];
		else facts.push({ property: m[1], value: m[2] });
	}
	return facts.length || cls ? { cls, facts } : null;
}

function parseFacts(keys: readonly string[]): Parsed {
	let cls: string | null = null;
	const facts: Parsed['facts'] = [];
	for (const key of keys) {
		const item = /^(P\d+)\/P\d+\*=(Q\d+)$/.exec(key), years = /^(P\d+):(-?\d+\.\.-?\d+)$/.exec(key);
		if (item && item[1] === 'P31' && !cls) cls = item[2];
		else if (item) facts.push({ property: item[1], value: item[2] });
		else if (years) facts.push({ property: years[1], value: years[2] });
	}
	return { cls, facts };
}

const LIVE: Listed[] = [
	{ id: 'registry-scott', cls: 'Q11424', facts: [{ property: 'P57', value: 'Q56005' }, { property: 'P361', value: 'Q823422' }], size: 3 },
	{ id: 'bbfc-15', cls: 'Q11424', facts: [{ property: 'P2629', value: 'Q4550895' }], size: 1580 },
	{ id: 'planets-sun', cls: 'Q634', facts: [{ property: 'P397', value: 'Q525' }], size: 8 },
	{ id: 'euro-countries', cls: 'Q6256', facts: [{ property: 'P38', value: 'Q4916' }], size: 20 },
].map((l) => ({ source: 'live', ...l }));

const keyOf = (c: Parsed) => [c.cls ?? '-', ...c.facts.map((f) => `${f.property}=${f.value}`).sort()].join(' ');

function roundRobin<T>(groups: Map<string, T[]>, n: number): T[] {
	const out: T[] = [];
	for (let i = 0; out.length < n; i++) {
		const before = out.length;
		for (const group of groups.values()) if (i < group.length && out.length < n) out.push(group[i]);
		if (out.length === before) break;
	}
	return out;
}

const main = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const bench = (name: string) => fs.readFileString(fileURLToPath(new URL(name, BENCH)));
	const hidden = yield* decodeHidden(yield* bench('hidden-lists.json'));
	const baseline = yield* decodeBaseline(yield* bench('results-baseline.json'));

	const byTag = new Map<string, Listed[]>();
	for (const h of hidden) {
		const parsed = parseWhere(h.where);
		if (!parsed) continue;
		const tag = h.tags[0];
		byTag.getOrInsertComputed(tag, () => []).push({ source: 'hidden', id: h.id, ...parsed, size: h.count });
	}
	const fromHidden = roundRobin(byTag, 30);
	const seen = new Set(fromHidden.map(keyOf));

	const readings: Listed[] = [];
	baseline.results.forEach((r, i) => {
		const order = i % 2 ? [r.final, r.closestCandidate] : [r.closestCandidate, r.final];
		for (const c of order) if (c?.facts?.length) readings.push({ source: 'baseline', id: r.id, ...parseFacts(c.facts), size: c.size });
	});
	const fromBaseline: Listed[] = [];
	for (const pass of [0, 1]) for (let i = pass; i < readings.length && fromBaseline.length < 30; i += 2) {
		const k = keyOf(readings[i]);
		if (!seen.has(k)) { seen.add(k); fromBaseline.push(readings[i]); }
	}
	const lists = [...fromHidden, ...fromBaseline, ...LIVE];

	const ids = new Set<string>();
	for (const l of lists) { if (l.cls) ids.add(l.cls); for (const f of l.facts) { ids.add(f.property); if (/^Q\d+$/.test(f.value)) ids.add(f.value); } }
	const labels = yield* labelsOf(RAW, [...ids], 'check').pipe(Effect.ensuring(Effect.ignore(fs.remove(RAW, { recursive: true, force: true }))));

	const counts = { fluent: 0, awkward: 0, wrong: 0, 'not judged': 0 };
	const lines: string[] = [];
	for (const [i, l] of lists.entries()) {
		const out = titleOf(l, labels);
		const title = out instanceof Error ? `Error: ${out.message}` : out.title, phrase = out instanceof Error ? '' : out.phrase;
		const words = [l.cls ? `class ${labels.get(l.cls)}` : 'no class', ...l.facts.map((f) => `${labels.get(f.property) ?? f.property} = ${labels.get(f.value) ?? f.value}`)].join('; ');
		const key = `${l.source}:${l.id}:${keyOf(l)}`;
		const judged = JUDGED[key];
		const judgment = judged && judged[0] === title ? judged[1] : 'not judged';
		counts[judgment]++;
		const cell = (s: string) => String(s).replaceAll('|', '\\|');
		lines.push(`| ${i + 1} | ${l.source} ${l.id} | ${cell(words)} | ${cell(title)} | ${cell(phrase)} | ${judgment}${judged && judged[0] === title && judged[2] ? `, ${cell(judged[2])}` : ''} |`);
		if (process.argv.includes('--keys')) yield* Console.log(JSON.stringify(key), JSON.stringify(title));
	}

	const today = DateTime.formatIsoDate(yield* DateTime.now);
	const md = `# Titles from titleOf on 64 candidate lists

Written by site/scripts/check-titles.ts on ${today}. Lists 1 to 30 are hidden benchmark lists, their defining query read as a class and facts. Lists 31 to 60 are readings the baseline engine produced, final or closest, with their facts as the engine stated them, e.g. "part of" where a hierarchy was walked. Lists 61 to 64 come from live runs of the page whose titles once read badly. Size is the count the benchmark or the engine gave. Labels were read from Wikidata when the script ran.

Fluent means a reader would take it for an editor's title. Awkward means it is correct but reads as machine wording. Wrong means it misstates the list or breaks English.

Fluent ${counts.fluent}, awkward ${counts.awkward}, wrong ${counts.wrong}${counts['not judged'] ? `, not judged ${counts['not judged']}` : ''}.

| # | List | Class and facts | Title | Phrase | Judgment |
|---|---|---|---|---|---|
${lines.join('\n')}
`;
	yield* fs.writeFileString(TARGET, md);
	yield* Console.log(`wrote ${TARGET}: fluent ${counts.fluent}, awkward ${counts.awkward}, wrong ${counts.wrong}, not judged ${counts['not judged']}`);
});

BunRuntime.runMain(main.pipe(Effect.provide([Wikimedia.layer, BunFileSystem.layer])));
