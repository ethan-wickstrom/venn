import * as Arr from 'effect/Array';
import * as Function from 'effect/Function';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Rec from 'effect/Record';
import * as Str from 'effect/String';
import { INSTANCE_OF, type Fact, type ItemFact } from './facts.ts';

export type Name = (id: string) => string;

const PHRASES: Readonly<Record<string, string>> = {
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

const IRREGULAR: Readonly<Record<string, string>> = { human: 'people', person: 'people', man: 'men', woman: 'women', child: 'children', deity: 'deities', species: 'species', series: 'series', fish: 'fish', sheep: 'sheep', mouse: 'mice', goose: 'geese', criterion: 'criteria', phenomenon: 'phenomena', datum: 'data', genus: 'genera', taxon: 'taxa', cactus: 'cacti', fungus: 'fungi', bacterium: 'bacteria', alumnus: 'alumni', medium: 'media', aircraft: 'aircraft', spacecraft: 'spacecraft', deer: 'deer' };

export function plural(phrase: string): string {
	const of = /^(.+?)( (?:of|in|on|for|by|from) .+)$/u.exec(phrase);
	if (of !== null && of[1] !== undefined && of[2] !== undefined) return plural(of[1]) + of[2];
	const words = Str.split(phrase, ' ');
	const last = Arr.lastNonEmpty(words);
	const prefix = Arr.initNonEmpty(words);
	const lower = Str.toLowerCase(last);
	const out = Option.getOrElse(Rec.get(IRREGULAR, lower), () => {
		if (/[^aeiou]y$/iu.test(last)) return Str.slice(last, 0, -1) + 'ies';
		if (/(s|x|z|ch|sh)$/iu.test(last)) return last + 'es';
		if (/(?:^|[^aeiou])man$/iu.test(last)) return Str.slice(last, 0, -3) + 'men';
		return last + 's';
	});
	return Arr.join([...prefix, out], ' ');
}

const cap = (text: string) => Option.match(Str.charAt(text, 0), {
	onNone: () => text,
	onSome: (first) => Str.toUpperCase(first) + Str.slice(text, 1)
});

export const conditionText: {
	(name: Name): (f: Fact) => string;
	(f: Fact, name: Name): string;
} = Function.dual(2, (f: Fact, name: Name): string => Match.value(f).pipe(
	Match.tagsExhaustive({
		year: (year) => `with ${name(year.p)} from ${year.lo} to ${year.hi}`,
		item: (item) => {
			const value = name(item.v);
			return Option.match(Rec.get(PHRASES, item.p), {
				onNone: () => `with ${name(item.p)} ${value}`,
				onSome: (phrase) => Str.replace(phrase, '%s', value)
			});
		}
	})
));

const PREDICATES: Readonly<Record<string, string>> = {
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

const YEAR_PREDICATES: Readonly<Record<string, string>> = {
	P569: 'were born in %s', P570: 'died in %s', P577: 'came out in %s', P575: 'were discovered or invented in %s', P571: 'began in %s',
	P580: 'began in %s', P582: 'ended in %s', P585: 'took place in %s', P1191: 'premiered in %s', P1619: 'opened in %s', P729: 'entered service in %s',
	P730: 'left service in %s', P1249: 'were first written in %s', P2031: 'began their careers in %s',
};
const span = (lo: number, hi: number) => (lo === hi ? String(lo) : lo % 10 === 0 && hi === lo + 9 && lo > 0 ? `the ${lo}s` : `between ${lo} and ${hi}`);

const THE_WORDS = new Set(['Registry', 'League', 'Union', 'Organization', 'Organisation', 'Council', 'Society', 'Institute', 'Agency', 'Alliance', 'Commission', 'Committee', 'Federation', 'Foundation', 'Prize', 'Treaty', 'Area', 'Zone', 'Community', 'Conference', 'Academy', 'Corps']);

export interface TheData { readonly the?: ReadonlySet<string>; readonly bare?: ReadonlySet<string>; readonly theWords?: ReadonlySet<string> }

export const takesThe: {
	(label: string, data?: TheData | null): (id: string) => boolean;
	(id: string, label: string, data?: TheData | null): boolean;
} = Function.dual(
	(args) => typeof args[1] === 'string',
	(id: string, label: string, data: TheData | null = null): boolean => {
		if (/^the\s/iu.test(label) || data?.bare?.has(id) === true) return false;
		if (NAMES_WITH_THE.has(label)) return true;
		if (data?.the?.has(id) === true) return true;
		const parts = Str.split(label, ' ');
		const last = Arr.lastNonEmpty(parts);
		return parts.length > 1 && /^[A-Z]/u.test(last) && (THE_WORDS.has(last) || data?.theWords?.has(last) === true);
	}
);

const WITH_THE = new Set(['P361', 'P463', 'P179', 'P118', 'P1344', 'P793', 'P2348', 'P1441', 'P397', 'P276', 'P706']);

export const predicateText: {
	(name: Name, data?: TheData | null): (f: Fact) => string;
	(f: Fact, name: Name, data?: TheData | null): string;
} = Function.dual(
	(args) => typeof args[1] === 'function',
	(f: Fact, name: Name, data: TheData | null = null): string => Match.value(f).pipe(
		Match.tagsExhaustive({
			year: (year) => Option.match(Rec.get(YEAR_PREDICATES, year.p), {
				onNone: () => year.lo === year.hi ? `have ${name(year.p)} ${year.lo}` : `have ${name(year.p)} from ${year.lo} to ${year.hi}`,
				onSome: (words) => Str.replace(words, '%s', span(year.lo, year.hi))
			}),
			item: (item) => {
				if (KIND_PROPERTIES.has(item.p) || item.p === 'P136') return `are ${plural(name(item.v))}`;
				const value = name(item.v);
				if (item.p === 'P361' && /[a-z]s$/u.test(value) && !Str.endsWith(value, 'ss') && !/^the\s/iu.test(value)) return `are among the ${value}`;
				const phrase = Rec.get(PREDICATES, item.p);
				const phraseText = Option.getOrElse(phrase, () => '');
				const the = WITH_THE.has(item.p) && takesThe(item.v, value, data) && !/\bthe %s/u.test(phraseText) ? `the ${value}` : value;
				if (Option.isSome(phrase)) return Str.replace(phrase.value, '%s', the);
				const label = name(item.p);
				return /^has /iu.test(label)
					? `have ${value} as a ${Function.pipe(label, Str.replace(/^has /iu, ''), Str.replace(/\(s\)$/u, ''))}`
					: `have ${value} as their ${label}`;
			}
		})
	)
);

export const factText: {
	(name: Name): (f: Fact) => string;
	(f: Fact, name: Name): string;
} = Function.dual(2, (f: Fact, name: Name): string => Match.value(f).pipe(
	Match.tagsExhaustive({
		item: (item) => KIND_PROPERTIES.has(item.p)
			? `${/^[aeiou]/iu.test(name(item.v)) ? 'an' : 'a'} ${name(item.v)}`
			: conditionText(item, name),
		year: (year) => conditionText(year, name)
	})
));

export const titleOf: {
	(name: Name): (list: { readonly kind: Fact | null; readonly facts: ReadonlyArray<Fact>; readonly size: number }) => { readonly title: string; readonly phrase: string };
	(list: { readonly kind: Fact | null; readonly facts: ReadonlyArray<Fact>; readonly size: number }, name: Name): { readonly title: string; readonly phrase: string };
} = Function.dual(2, (list: { readonly kind: Fact | null; readonly facts: ReadonlyArray<Fact>; readonly size: number }, name: Name) => {
	const kindFacts = Arr.filter(list.facts, (f): f is ItemFact => f._tag === 'item' && KIND_PROPERTIES.has(f.p));
	const kind = Option.getOrNull(Arr.head(kindFacts)) ?? list.kind;
	const conditions = Arr.filter(list.facts, (f) => !Arr.contains(kindFacts, f) && f !== kind);
	const baseNoun = kind !== null && kind._tag === 'item' ? name(kind.v) : 'things';
	const nounLast = Arr.lastNonEmpty(Str.split(Str.toLowerCase(baseNoun), ' '));
	const genre = Arr.findFirst(conditions, (f): f is ItemFact => f._tag === 'item' && f.p === 'P136' && Str.endsWith(Str.toLowerCase(name(f.v)), nounLast));
	const rest = Arr.filter(conditions, (f) => !Option.exists(genre, (g) => f === g));
	const noun = Option.match(genre, {
		onNone: () => baseNoun,
		onSome: (g) => name(g.v)
	});
	const extraKinds = Arr.map(Arr.drop(kindFacts, 1), (f) => name(f.v));
	const nonEmptyExtra = Arr.filter(extraKinds, (k) => k !== '');
	const nounPlural = (noun === 'things' ? noun : plural(noun))
		+ (nonEmptyExtra.length > 0 ? ` that are ${Arr.join(Arr.map(nonEmptyExtra, (k) => `${/^[aeiou]/iu.test(k) ? 'an ' : 'a '}${k}`), ' and ')}` : '');
	const words = Str.replaceAll(Arr.join([nounPlural, ...Arr.map(rest, (f) => conditionText(f, name))], ' '), /\s+/gu, ' ');
	return { title: cap(words), phrase: `the ${list.size.toLocaleString('en-US')} ${words}` };
});

const COMMON = new Set(['human', 'urban', 'suburban', 'woman', 'veteran', 'pagan', 'organ', 'caravan', 'pelican', 'toucan', 'slogan', 'ocean', 'clean', 'cheese', 'fish', 'radish', 'dish', 'wish', 'publish', 'parish', 'taxi', 'safari', 'sushi', 'chili']);
/**
 * A title as it reads inside a sentence: "Films directed by Ridley Scott" becomes "films directed by Ridley Scott".
 * The first word keeps its capital when it is a name: an initialism ("G20"), a word with an inner capital
 * ("iPhone", "McLaren"), or a proper adjective ("Galilean moons", "Japanese films", "British monarchs").
 * Wikipedia capitalizes every title's first letter, so the title alone cannot say which it is.
 */
export function lowerFirst(title: string) {
	const first = Arr.headNonEmpty(Str.split(title, /\s/u));
	const proper = /^[A-Z][A-Z0-9]/u.test(first) || /^[A-Z][a-z]+[A-Z]/u.test(first)
		|| (/^[A-Z][a-z]{2,}(ean|ian|an|ese|ish|i)$/u.test(first) && !COMMON.has(Str.toLowerCase(first)));
	return proper ? title : Option.match(Str.charAt(title, 0), {
		onNone: () => title,
		onSome: (initial) => Str.toLowerCase(initial) + Str.slice(title, 1)
	});
}

export const keptTitle = (label: string) => cap(Function.pipe(label, Str.replace(/^Category:/u, ''), Str.replace(/^[Ll]ist of /u, '')));
