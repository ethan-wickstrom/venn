import { fileURLToPath } from 'node:url';
import * as BunFileSystem from '@effect/platform-bun/BunFileSystem';
import * as BunRuntime from '@effect/platform-bun/BunRuntime';
import * as Arr from 'effect/Array';
import * as Console from 'effect/Console';
import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Function from 'effect/Function';
import * as Order from 'effect/Order';
import * as Result from 'effect/Result';
import * as S from 'effect/Schema';
import * as Str from 'effect/String';
import { titleOf } from '../src/lib/data/titles.ts';
import { labelsOf, Wikimedia } from './wikimedia.ts';

interface FactEntry {
	readonly property: string;
	readonly value: string;
}

interface Parsed {
	readonly cls: string | null;
	readonly facts: ReadonlyArray<FactEntry>;
}

interface Listed extends Parsed {
	readonly source: string;
	readonly id: string;
	readonly size: number;
}

const decodeHidden = S.decodeUnknownEffect(S.fromJsonString(S.Array(S.Struct({
	id: S.String, where: S.String, tags: S.Array(S.String), count: S.Finite
}))));
const reading = S.Struct({ facts: S.String.pipe(S.Array, S.optionalKey), size: S.Finite }).pipe(S.NullOr, S.optionalKey);
const decodeBaseline = S.decodeUnknownEffect(S.fromJsonString(S.Struct({
	results: S.Array(S.Struct({ id: S.String, final: reading, closestCandidate: reading }))
})));
const encodeJsonString = S.encodeEffect(S.fromJsonString(S.String));

const BENCH = new URL('../../bench/', import.meta.url);
const TARGET = fileURLToPath(new URL('../../research/titles-check.md', import.meta.url));
const RAW = '/tmp/titles-check';

const JUDGED: Readonly<Record<string, readonly [string, 'fluent' | 'awkward' | 'wrong', string?]>> = {
	'hidden:films-ridley-scott:Q11424 P57=Q56005': ['Films directed by Ridley Scott', 'fluent'],
	'hidden:novels-orwell:Q7725634 P50=Q3335 P7937=Q8261': ['Novels by George Orwell', 'fluent'],
	'hidden:albums-radiohead:- P175=Q44190 P7937=Q208569': ['Radiohead studio albums', 'fluent'],
	'hidden:us-presidents:Q5 P39=Q11696': ['Presidents of the United States', 'fluent'],
	'hidden:us-states:Q35657': ['U.S. states', 'fluent'],
	'hidden:planets:Q634 P397=Q525': ['Planets of Sun', 'awkward', '"the Sun"'],
	'hidden:nba-teams:Q13393265 P118=Q155223': ['Basketball teams whose league or competition is the National Basketball Association', 'awkward', 'fallback wording'],
	'hidden:zelda-games:Q7889 P179=Q12393': ['The Legend of Zelda video games', 'fluent'],
	'hidden:films-ridley-scott-scifi:Q11424 P136=Q471839 P57=Q56005': ['Science fiction films by Ridley Scott', 'fluent'],
	'hidden:novels-agatha-christie:Q7725634 P50=Q35064 P7937=Q8261': ['Novels by Agatha Christie', 'fluent'],
	'hidden:members-beatles:- P463=Q1299': ['The Beatles members', 'fluent'],
	'hidden:nobel-physics:Q5 P166=Q38104': ['Recipients of the Nobel Prize in Physics', 'fluent'],
	'hidden:countries-south-america:Q6256 P30=Q18': ['Countries in South America', 'fluent'],
	'hidden:terrestrial-planets:Q128207 P397=Q525': ['Terrestrial planets of Sun', 'awkward', '"the Sun"'],
	'hidden:films-spielberg:Q11424 P57=Q8877': ['Films directed by Steven Spielberg', 'fluent'],
	'hidden:novels-hercule-poirot:Q7725634 P674=Q170534 P7937=Q8261': ['Novels featuring Hercule Poirot', 'fluent'],
	'hidden:operas-mozart:- P7937=Q1344 P86=Q254': ['Operas scored by Wolfgang Amadeus Mozart', 'awkward', '"scored" suits film music, operas are composed'],
	'hidden:apollo-moonwalkers:- P793=Q42882411': ['Things whose significant event is walk on the Moon', 'awkward', 'no class given, so "things"'],
	'hidden:eu-members:Q6256 P463=Q458': ['European Union members', 'fluent'],
	'hidden:moons-jupiter:Q2537 P397=Q319': ['Moons of Jupiter', 'fluent'],
	'hidden:films-nolan:Q11424 P57=Q25191': ['Films directed by Christopher Nolan', 'fluent'],
	'hidden:novels-dostoevsky:Q7725634 P50=Q991 P7937=Q8261': ['Novels by Fyodor Dostoevsky', 'fluent'],
	'hidden:impressionist-painters:- P106=Q1028181 P135=Q40415': ['Painters whose movement is Impressionism', 'awkward', 'fallback; editors would write "Impressionist painters"'],
	'hidden:nato-members:Q6256 P463=Q7184': ['NATO members', 'fluent'],
	'hidden:noble-gases:- P279=Q19609': ['Noble gases', 'fluent'],
	'hidden:films-kubrick:Q11424 P57=Q2001': ['Films directed by Stanley Kubrick', 'fluent'],
	'hidden:novels-harry-potter:Q7725634 P179=Q8337 P7937=Q8261': ['Harry Potter novels', 'fluent'],
	'hidden:wives-henry-viii:- P26=Q38370': ['Wives of Henry VIII of England', 'fluent'],
	'hidden:euro-countries:Q6256 P38=Q4916': ['Countries whose currency is euro', 'awkward', '"the euro"'],
	'hidden:constellations-iau:Q131403485': ['IAU constellations', 'fluent'],
	'baseline:films-ridley-scott-scifi:- P361=Q823422 P57=Q56005': ['Films of National Film Registry directed by Ridley Scott', 'awkward', '"the National Film Registry"'],
	'baseline:films-kubrick:- P437=Q723685 P57=Q2001': ['Films directed by Stanley Kubrick whose distribution format is video on demand', 'awkward', 'fallback wording'],
	'baseline:films-hitchcock:Q11424 P162=Q7374': ['Films produced by Alfred Hitchcock', 'fluent'],
	'baseline:films-tarantino:- P57=Q3772 P840=Q30': ['Films directed by Quentin Tarantino and set in the United States', 'fluent'],
	'baseline:films-miyazaki:Q20650540 P57=Q55400': ['Anime films directed by Hayao Miyazaki', 'fluent'],
	'baseline:films-studio-ghibli:- P179=Q104830727 P272=Q182950': ['Things that are part of the series Studio Ghibli Feature Films and whose production company is Studio Ghibli', 'awkward', 'no class given'],
	'baseline:films-pixar:- P179=Q2732470': ['Things that are part of the series list of Pixar films', 'awkward', 'the reading names a list item as the series'],
	'baseline:novels-agatha-christie:- P179=Q122441953': ['Things that are part of the series canon of Hercule Poirot', 'awkward', 'no class given'],
	'baseline:novels-hercule-poirot:- P674=Q170534 P7937=Q8261': ['Novels featuring Hercule Poirot', 'fluent'],
	'baseline:novels-dostoevsky:Q7725634 P1433=Q1850566': ['Literary works published in the Russian Messenger', 'fluent'],
	'baseline:novels-harry-potter:- P179=Q8337 P7937=Q8261': ['Harry Potter novels', 'fluent'],
	'baseline:plays-shakespeare:Q116476516 P50=Q692': ['Dramatic works by William Shakespeare', 'fluent'],
	'baseline:plays-shakespeare-tragedies:Q116476516 P136=Q80930 P50=Q692': ['Tragedy dramatic works by William Shakespeare', 'awkward', '"tragedies" would be the noun'],
	'baseline:albums-radiohead:Q482994 P175=Q44190': ['Radiohead albums', 'fluent'],
	'baseline:operas-mozart:- P179=Q1922620': ['Things that are part of the series list of operas by Wolfgang Amadeus Mozart', 'awkward', 'the reading names a list item as the series'],
	'baseline:us-presidents:Q5 P21=Q6581097 P39=Q862444': ['Male first families of the United States', 'wrong', 'says the families are male; the members are people'],
	'baseline:nobel-physics:- P1441=Q26963166': ['Things whose present in work is Marie Curie: The Courage of Knowledge', 'wrong', '"whose present in work is" is not English'],
	'baseline:f1-champions:- P1344=Q69713': ['1994 Formula One World Championship contestants', 'fluent'],
	'baseline:impressionist-painters:- P800=Q23402': ['Things whose notable work is Musée d\'Orsay', 'awkward', 'no class given'],
	'baseline:children-queen-victoria:- P22=Q152245': ['Children of Prince Albert of Saxe-Coburg and Gotha', 'fluent'],
	'baseline:twelve-olympians:Q113103481': ['Olympian gods', 'fluent'],
	'baseline:us-state-capitals:Q62049 P31=Q1549591': ['County seats that are big cities', 'fluent'],
	'baseline:countries-south-america:Q3624078 P30=Q18': ['Sovereign states in South America', 'fluent'],
	'baseline:eu-members:Q3624078 P463=Q141720': ['European Air Transport Command members', 'fluent'],
	'baseline:nato-members:Q3624078 P30=Q1349417 P463=Q7184': ['NATO members in Earth\'s surface', 'wrong', '"in Earth\'s surface" is not English'],
	'baseline:g7-members:- P463=Q1764511': ['G7 members', 'fluent'],
	'baseline:brics-members:Q859563': ['Secular states', 'fluent'],
	'baseline:ivy-league:- P463=Q49113': ['Ivy League members', 'fluent'],
	'baseline:olympic-host-cities:Q174844': ['Megacities', 'fluent'],
	'baseline:rivers-europe-long:Q4022 P131=Q985 P17=Q40': ['Rivers in Baden-Württemberg, Austria', 'fluent']
};

function parseWhere(where: string): Parsed | null {
	if (/VALUES|UNION|\?s |\?g |quantity|FILTER\(\?/u.test(where)) return null;
	let cls: string | null = null;
	const facts: Array<FactEntry> = [];
	const cleaned = Str.replaceAll(where, /FILTER NOT EXISTS \{[^}]*\}/gu, '');
	for (const match of Str.matchAll(cleaned, /(?:\?x wdt:|ps:)(P\d+)(?:\/wdt:P279\*)? wd:(Q\d+)/gu)) {
		const property = match[1];
		const value = match[2];
		if (property === undefined || value === undefined) continue;
		if (property === 'P31' && cls === null) cls = value;
		else facts.push({ property, value });
	}
	return facts.length > 0 || cls !== null ? { cls, facts } : null;
}

function parseFacts(keys: ReadonlyArray<string>): Parsed {
	let cls: string | null = null;
	const facts: Array<FactEntry> = [];
	for (const key of keys) {
		const item = /^(P\d+)\/P\d+\*=(Q\d+)$/u.exec(key);
		const years = /^(P\d+):(-?\d+\.\.-?\d+)$/u.exec(key);
		const itemProperty = item?.[1];
		const itemValue = item?.[2];
		if (itemProperty !== undefined && itemValue !== undefined) {
			if (itemProperty === 'P31' && cls === null) cls = itemValue;
			else facts.push({ property: itemProperty, value: itemValue });
			continue;
		}
		const yearProperty = years?.[1];
		const yearValue = years?.[2];
		if (yearProperty !== undefined && yearValue !== undefined) {
			facts.push({ property: yearProperty, value: yearValue });
		}
	}
	return { cls, facts };
}

const LIVE: ReadonlyArray<Listed> = Arr.map([
	{ id: 'registry-scott', cls: 'Q11424', facts: [{ property: 'P57', value: 'Q56005' }, { property: 'P361', value: 'Q823422' }], size: 3 },
	{ id: 'bbfc-15', cls: 'Q11424', facts: [{ property: 'P2629', value: 'Q4550895' }], size: 1580 },
	{ id: 'planets-sun', cls: 'Q634', facts: [{ property: 'P397', value: 'Q525' }], size: 8 },
	{ id: 'euro-countries', cls: 'Q6256', facts: [{ property: 'P38', value: 'Q4916' }], size: 20 }
], (entry) => ({ source: 'live', ...entry }));

const keyOf = (candidate: Parsed) => Function.pipe(
	[
		candidate.cls ?? '-',
		...Function.pipe(candidate.facts, Arr.map((fact) => `${fact.property}=${fact.value}`), Arr.sort(Order.String))
	],
	Arr.join(' ')
);

function roundRobin<T>(groups: ReadonlyMap<string, ReadonlyArray<T>>, n: number): ReadonlyArray<T> {
	const out: Array<T> = [];
	for (let i = 0; out.length < n; i++) {
		const before = out.length;
		for (const group of groups.values()) {
			const item = group[i];
			if (item !== undefined && out.length < n) out.push(item);
		}
		if (out.length === before) break;
	}
	return out;
}

const cell = (value: string) => Str.replaceAll(value, '|', '\\|');

const main = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const bench = (name: string) => fs.readFileString(fileURLToPath(new URL(name, BENCH)));
	const hiddenText = yield* bench('hidden-lists.json');
	const hidden = yield* decodeHidden(hiddenText);
	const baselineText = yield* bench('results-baseline.json');
	const baseline = yield* decodeBaseline(baselineText);

	const byTag = new Map<string, Array<Listed>>();
	for (const entry of hidden) {
		const parsed = parseWhere(entry.where);
		if (parsed === null) continue;
		const tag = entry.tags[0];
		if (tag === undefined) continue;
		byTag.getOrInsertComputed(tag, () => []).push({ source: 'hidden', id: entry.id, ...parsed, size: entry.count });
	}
	const fromHidden = roundRobin(byTag, 30);
	const seen = new Set(Arr.map(fromHidden, keyOf));

	const readings: Array<Listed> = [];
	Arr.forEach(baseline.results, (result, index) => {
		const order = index % 2 === 0 ? [result.closestCandidate, result.final] : [result.final, result.closestCandidate];
		for (const candidate of order) {
			if (candidate !== undefined && candidate !== null && candidate.facts !== undefined && candidate.facts.length > 0) {
				readings.push({ source: 'baseline', id: result.id, ...parseFacts(candidate.facts), size: candidate.size });
			}
		}
	});
	const fromBaseline: Array<Listed> = [];
	for (const pass of [0, 1]) {
		for (let i = pass; i < readings.length && fromBaseline.length < 30; i += 2) {
			const candidate = readings[i];
			if (candidate === undefined) continue;
			const key = keyOf(candidate);
			if (!seen.has(key)) {
				seen.add(key);
				fromBaseline.push(candidate);
			}
		}
	}
	const lists: ReadonlyArray<Listed> = [...fromHidden, ...fromBaseline, ...LIVE];

	const ids = new Set<string>();
	for (const entry of lists) {
		if (entry.cls !== null) ids.add(entry.cls);
		for (const fact of entry.facts) {
			ids.add(fact.property);
			if (/^Q\d+$/u.test(fact.value)) ids.add(fact.value);
		}
	}
	const labels = yield* labelsOf(RAW, [...ids], 'check').pipe(
		Effect.ensuring(Effect.ignore(fs.remove(RAW, { recursive: true, force: true })))
	);

	const counts = { fluent: 0, awkward: 0, wrong: 0, 'not judged': 0 };
	const lines: Array<string> = [];
	const printKeys = Arr.contains(process.argv, '--keys');
	for (const [index, entry] of lists.entries()) {
		const rendered = Result.match(titleOf(entry, labels), {
			onFailure: (error) => ({ title: `Error: ${error.message}`, phrase: '' }),
			onSuccess: (value) => value
		});
		const title = rendered.title;
		const phrase = rendered.phrase;
		const words = Function.pipe(
			[
				entry.cls === null ? 'no class' : `class ${labels.get(entry.cls)}`,
				...Arr.map(entry.facts, (fact) => `${labels.get(fact.property) ?? fact.property} = ${labels.get(fact.value) ?? fact.value}`)
			],
			Arr.join('; ')
		);
		const key = `${entry.source}:${entry.id}:${keyOf(entry)}`;
		const judged = JUDGED[key];
		const judgment = judged !== undefined && judged[0] === title ? judged[1] : 'not judged';
		counts[judgment]++;
		const note = judged !== undefined && judged[0] === title && judged[2] !== undefined && judged[2] !== '' ? `, ${cell(judged[2])}` : '';
		lines.push(`| ${index + 1} | ${entry.source} ${entry.id} | ${cell(words)} | ${cell(title)} | ${cell(phrase)} | ${judgment}${note} |`);
		if (printKeys) {
			const encodedKey = yield* encodeJsonString(key);
			const encodedTitle = yield* encodeJsonString(title);
			yield* Console.log(encodedKey, encodedTitle);
		}
	}

	const now = yield* DateTime.now;
	const today = DateTime.formatIsoDate(now);
	const notJudged = counts['not judged'] > 0 ? `, not judged ${counts['not judged']}` : '';
	const md = `# Titles from titleOf on 64 candidate lists

Written by site/scripts/check-titles.ts on ${today}. Lists 1 to 30 are hidden benchmark lists, their defining query read as a class and facts. Lists 31 to 60 are readings the baseline engine produced, final or closest, with their facts as the engine stated them, e.g. "part of" where a hierarchy was walked. Lists 61 to 64 come from live runs of the page whose titles once read badly. Size is the count the benchmark or the engine gave. Labels were read from Wikidata when the script ran.

Fluent means a reader would take it for an editor's title. Awkward means it is correct but reads as machine wording. Wrong means it misstates the list or breaks English.

Fluent ${counts.fluent}, awkward ${counts.awkward}, wrong ${counts.wrong}${notJudged}.

| # | List | Class and facts | Title | Phrase | Judgment |
|---|---|---|---|---|---|
${Arr.join(lines, '\n')}
`;
	yield* fs.writeFileString(TARGET, md);
	yield* Console.log(`wrote ${TARGET}: fluent ${counts.fluent}, awkward ${counts.awkward}, wrong ${counts.wrong}, not judged ${counts['not judged']}`);
});

BunRuntime.runMain(main.pipe(Effect.provide([Wikimedia.layer, BunFileSystem.layer])));
