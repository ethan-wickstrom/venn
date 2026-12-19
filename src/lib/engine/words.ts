import { INSTANCE_OF } from './facts.ts';
import type { Fact } from './facts.ts';

export type Name = (id: string) => string;

const PHRASES: Record<string, string> = {
	P57: 'directed by %s', P50: 'written by %s', P58: 'written by %s', P86: 'composed by %s', P175: 'by %s', P162: 'produced by %s',
	P272: 'made by %s', P170: 'created by %s', P176: 'made by %s', P178: 'developed by %s', P123: 'published by %s', P264: 'released on %s',
	P463: 'that are members of %s', P166: 'that won the %s', P1411: 'nominated for the %s', P361: 'that are part of %s', P179: 'in the %s series',
	P495: 'from %s', P17: 'in %s', P131: 'in %s', P30: 'in %s', P27: 'who are citizens of %s', P135: 'of the %s movement',
	P39: 'who held the office of %s', P26: 'who married %s', P22: 'whose father is %s', P25: 'whose mother is %s', P40: 'whose child is %s',
	P397: 'that orbit %s', P171: 'in the group %s', P54: 'who played for %s', P118: 'in the %s', P69: 'educated at %s', P108: 'who worked for %s',
	P19: 'born in %s', P20: 'who died in %s', P140: 'of the %s religion', P793: 'that took part in %s', P1344: 'that took part in %s',
	P921: 'about %s', P840: 'set in %s', P915: 'filmed in %s', P364: 'in %s', P407: 'in %s', P1441: 'that appear in %s', P674: 'featuring %s',
	P937: 'who worked in %s', P101: 'who work in %s', P641: 'in %s', P2348: 'from the %s', P1412: 'who spoke %s', P136: 'in the genre %s',
	P1346: 'won by %s', P710: 'with %s taking part', P1830: 'owning %s', P127: 'owned by %s', P749: 'whose parent organization is %s',
	P276: 'in %s', P706: 'in %s', P4552: 'in the %s range', P206: 'by %s', P469: 'on the shores of %s', P59: 'in the constellation %s',
	P144: 'based on %s', P1435: 'listed as %s', P36: 'with the capital %s', P35: 'whose head of state is %s', P38: 'that use the %s',
};
const KIND_PROPERTIES = new Set([INSTANCE_OF, 'P106', 'P7937', 'P105']);

const IRREGULAR: Record<string, string> = { human: 'people', person: 'people', man: 'men', woman: 'women', child: 'children', deity: 'deities', species: 'species', series: 'series', fish: 'fish', sheep: 'sheep', mouse: 'mice', goose: 'geese', criterion: 'criteria', phenomenon: 'phenomena', datum: 'data', genus: 'genera', taxon: 'taxa', cactus: 'cacti', fungus: 'fungi', bacterium: 'bacteria', alumnus: 'alumni', medium: 'media', aircraft: 'aircraft', spacecraft: 'spacecraft', deer: 'deer' };

export function plural(phrase: string): string {
	const of = phrase.match(/^(.+?)( (?:of|in|on|for|by|from) .+)$/);
	if (of) return plural(of[1]) + of[2];
	const words = phrase.split(' '), last = words.pop()!;
	const lower = last.toLowerCase();
	let out;
	if (IRREGULAR[lower]) out = IRREGULAR[lower];
	else if (/[^aeiou]y$/i.test(last)) out = last.slice(0, -1) + 'ies';
	else if (/(s|x|z|ch|sh)$/i.test(last)) out = last + 'es';
	else if (/(?:^|[^aeiou])man$/i.test(last)) out = last.slice(0, -3) + 'men';
	else out = last + 's';
	return [...words, out].join(' ');
}

const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function conditionText(f: Fact, name: Name) {
	if (f.kind === 'year') return `with ${name(f.p)} from ${f.lo} to ${f.hi}`;
	const value = name(f.v);
	const phrase = PHRASES[f.p];
	return phrase ? phrase.replace('%s', value) : `with ${name(f.p)} ${value}`;
}

const PREDICATES: Record<string, string> = {
	P57: 'were directed by %s', P50: 'were written by %s', P58: 'were written by %s', P86: 'were composed by %s', P175: 'were performed by %s',
	P162: 'were produced by %s', P272: 'were made by %s', P170: 'were created by %s', P176: 'were made by %s', P178: 'were developed by %s',
	P123: 'were published by %s', P264: 'were released on %s', P463: 'are members of %s', P166: 'won the %s', P1411: 'were nominated for the %s',
	P361: 'are in %s', P179: 'are in the %s series', P495: 'come from %s', P17: 'are in %s', P131: 'are in %s', P30: 'are in %s',
	P27: 'are citizens of %s', P135: 'belong to the %s movement', P39: 'held the office of %s', P26: 'married %s', P22: 'are children of %s',
	P25: 'are children of %s', P40: 'are parents of %s', P397: 'orbit %s', P171: 'belong to %s', P54: 'played for %s', P118: 'play in the %s',
	P69: 'were educated at %s', P108: 'worked for %s', P19: 'were born in %s', P20: 'died in %s', P140: 'follow %s', P793: 'took part in %s',
	P1344: 'took part in %s', P921: 'are about %s', P840: 'are set in %s', P915: 'were filmed in %s', P364: 'are in %s', P407: 'are in %s',
	P1441: 'appear in %s', P674: 'feature %s', P937: 'worked in %s', P101: 'work in %s', P641: 'are in %s', P136: 'are %s',
	P1412: 'speak %s', P2348: 'are from the %s', P276: 'are in %s', P706: 'are in %s', P4552: 'are in the %s range', P206: 'lie by %s',
	P38: 'use the %s', P36: 'have %s as capital', P1346: 'were won by %s', P144: 'are based on %s', P1435: 'are listed as %s',
	P61: 'were discovered or invented by %s', P84: 'were designed by %s', P112: 'were founded by %s', P127: 'are owned by %s',
	P138: 'are named after %s', P149: 'are in the %s style', P186: 'are made of %s', P287: 'were designed by %s', P449: 'first aired on %s',
	P750: 'are distributed by %s', P1050: 'had %s', P1408: 'are licensed to %s', P2789: 'connect with %s', P1532: 'compete for %s',
	P1552: 'have the characteristic %s', P279: 'are kinds of %s', P1034: 'eat mainly %s', P9714: 'live in %s', P527: 'include %s',
	P183: 'are native to %s', P2341: 'are native to %s', P1056: 'make %s', P452: 'work in %s', P1303: 'play %s', P412: 'sing %s',
	P106: 'work as %s', P800: 'made %s', P1269: 'are about %s', P31: 'are %s', P2596: 'belong to the %s culture', P141: 'are listed as %s',
};

const NAMES_WITH_THE = new Set(['Sun', 'Moon', 'Milky Way', 'Solar System', 'inner Solar System', 'outer Solar System', 'inner and outer Solar System']);

const YEAR_PREDICATES: Record<string, string> = {
	P569: 'were born in %s', P570: 'died in %s', P577: 'came out in %s', P575: 'were discovered or invented in %s', P571: 'began in %s',
	P580: 'began in %s', P582: 'ended in %s', P585: 'took place in %s', P1191: 'premiered in %s', P1619: 'opened in %s', P729: 'entered service in %s',
	P730: 'left service in %s', P1249: 'were first written in %s', P2031: 'began their careers in %s',
};
const span = (lo: number, hi: number) => (lo === hi ? String(lo) : lo % 10 === 0 && hi === lo + 9 && lo > 0 ? `the ${lo}s` : `between ${lo} and ${hi}`);

const THE_WORDS = new Set(['Registry', 'League', 'Union', 'Organization', 'Organisation', 'Council', 'Society', 'Institute', 'Agency', 'Alliance', 'Commission', 'Committee', 'Federation', 'Foundation', 'Prize', 'Treaty', 'Area', 'Zone', 'Community', 'Conference', 'Academy', 'Corps']);

export interface TheData { the?: Set<string>; bare?: Set<string>; theWords?: Set<string> }

export function takesThe(id: string, label: string, data: TheData | null = null) {
	if (/^the\s/i.test(label) || data?.bare?.has(id)) return false;
	if (NAMES_WITH_THE.has(label)) return true;
	if (data?.the?.has(id)) return true;
	const last = label.split(' ').pop() ?? '';
	return label.split(' ').length > 1 && /^[A-Z]/.test(last) && (THE_WORDS.has(last) || !!data?.theWords?.has(last));
}

const WITH_THE = new Set(['P361', 'P463', 'P179', 'P118', 'P1344', 'P793', 'P2348', 'P1441', 'P397', 'P276', 'P706']);

export function predicateText(f: Fact, name: Name, data: TheData | null = null) {
	if (f.kind === 'year') {
		const words = YEAR_PREDICATES[f.p];
		if (words) return words.replace('%s', span(f.lo, f.hi));
		return f.lo === f.hi ? `have ${name(f.p)} ${f.lo}` : `have ${name(f.p)} from ${f.lo} to ${f.hi}`;
	}
	if (KIND_PROPERTIES.has(f.p)) return `are ${plural(name(f.v))}`;
	if (f.p === 'P136') return `are ${plural(name(f.v))}`;
	const value = name(f.v);
	if (f.p === 'P361' && /[a-z]s$/.test(value) && !/ss$/.test(value) && !/^the\s/i.test(value)) return `are among the ${value}`;
	const phrase = PREDICATES[f.p];
	const the = WITH_THE.has(f.p) && takesThe(f.v, value, data) && !/\bthe %s/.test(phrase ?? '') ? `the ${value}` : value;
	if (phrase) return phrase.replace('%s', the);
	const label = name(f.p);
	return /^has /i.test(label) ? `have ${value} as a ${label.replace(/^has /i, '').replace(/\(s\)$/, '')}` : `have ${value} as their ${label}`;
}

export function factText(f: Fact, name: Name) {
	if (f.kind === 'item' && KIND_PROPERTIES.has(f.p)) return `${/^[aeiou]/i.test(name(f.v)) ? 'an' : 'a'} ${name(f.v)}`;
	return conditionText(f, name);
}

export function titleOf(list: { kind: Fact | null; facts: Fact[]; size: number }, name: Name) {
	const kindFacts = list.facts.filter((f) => f.kind === 'item' && KIND_PROPERTIES.has(f.p));
	const kind = kindFacts[0] ?? list.kind;
	const conditions = list.facts.filter((f) => !kindFacts.includes(f) && f !== kind);
	let noun = kind && kind.kind === 'item' ? name(kind.v) : 'things';
	const genre = conditions.find((f) => f.kind === 'item' && f.p === 'P136' && name(f.v).toLowerCase().endsWith(noun.toLowerCase().split(' ').pop()!));
	const rest = conditions.filter((f) => f !== genre);
	if (genre && genre.kind === 'item') noun = name(genre.v);
	const extraKinds = kindFacts.slice(1).map((f) => f.kind === 'item' ? name(f.v) : '').filter(x => Boolean(x));
	const nounPlural = (noun === 'things' ? noun : plural(noun)) + (extraKinds.length ? ` that are ${extraKinds.map((k) => (/^[aeiou]/i.test(k) ? 'an ' : 'a ') + k).join(' and ')}` : '');
	const words = [nounPlural, ...rest.map((f) => conditionText(f, name))].join(' ').replace(/\s+/g, ' ');
	return { title: cap(words), phrase: `the ${list.size.toLocaleString('en-US')} ${words}` };
}

const COMMON = new Set(['human', 'urban', 'suburban', 'woman', 'veteran', 'pagan', 'organ', 'caravan', 'pelican', 'toucan', 'slogan', 'ocean', 'clean', 'cheese', 'fish', 'radish', 'dish', 'wish', 'publish', 'parish', 'taxi', 'safari', 'sushi', 'chili']);
/**
 * A title as it reads inside a sentence: "Films directed by Ridley Scott" becomes "films directed by Ridley Scott".
 * The first word keeps its capital when it is a name: an initialism ("G20"), a word with an inner capital
 * ("iPhone", "McLaren"), or a proper adjective ("Galilean moons", "Japanese films", "British monarchs").
 * Wikipedia capitalizes every title's first letter, so the title alone cannot say which it is.
 */
export function lowerFirst(title: string) {
	const first = title.split(/\s/, 1)[0] ?? '';
	const proper = /^[A-Z][A-Z0-9]/.test(first) || /^[A-Z][a-z]+[A-Z]/.test(first)
		|| (/^[A-Z][a-z]{2,}(ean|ian|an|ese|ish|i)$/.test(first) && !COMMON.has(first.toLowerCase()));
	return proper ? title : title.charAt(0).toLowerCase() + title.slice(1);
}

export const keptTitle = (label: string) => cap(label.replace(/^Category:/, '').replace(/^[Ll]ist of /, ''));
