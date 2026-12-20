import * as Arr from 'effect/Array';
import * as Function from 'effect/Function';
import * as Num from 'effect/Number';
import * as Option from 'effect/Option';
import * as Rec from 'effect/Record';
import * as Str from 'effect/String';

const IRREGULAR: Record<string, string> = {
	man: 'men', woman: 'women', person: 'people', child: 'children', foot: 'feet', tooth: 'teeth', goose: 'geese',
	mouse: 'mice', louse: 'lice', ox: 'oxen', genus: 'genera', alumnus: 'alumni', alumna: 'alumnae', criterion: 'criteria',
	phenomenon: 'phenomena', datum: 'data', bacterium: 'bacteria', medium: 'media', stratum: 'strata', cactus: 'cacti',
	fungus: 'fungi', taxon: 'taxa', nucleus: 'nuclei', radius: 'radii', stimulus: 'stimuli', locus: 'loci', octopus: 'octopuses',
	index: 'indices', appendix: 'appendices', vertex: 'vertices', matrix: 'matrices', larva: 'larvae', alga: 'algae',
	hero: 'heroes', potato: 'potatoes', tomato: 'tomatoes', echo: 'echoes', veto: 'vetoes', torpedo: 'torpedoes',
	knife: 'knives', wife: 'wives', life: 'lives', leaf: 'leaves', wolf: 'wolves', half: 'halves', shelf: 'shelves',
	calf: 'calves', loaf: 'loaves', thief: 'thieves', elf: 'elves', self: 'selves', die: 'dice', quiz: 'quizzes',
	gas: 'gases', lens: 'lenses',
};

const UNCHANGED = new Set([
	'species', 'series', 'deer', 'sheep', 'fish', 'aircraft', 'spacecraft', 'hovercraft', 'offspring', 'swine', 'moose',
	'bison', 'salmon', 'trout', 'means', 'news', 'people', 'police', 'cattle', 'clothes', 'headquarters', 'crossroads',
	'equipment', 'information', 'software', 'hardware', 'music', 'art', 'literature', 'furniture', 'mathematics',
	'physics', 'economics', 'politics', 'athletics', 'gymnastics', 'chess', 'jewelry', 'jewellery', 'luggage',
]);

const NOT_MAN = new Set(['human', 'german', 'roman', 'norman', 'shaman', 'talisman', 'caiman', 'ottoman', 'oman', 'walkman', 'ataman', 'cayman', 'brahman', 'dolman', 'desman', 'turkoman', 'turkman', 'pullman', 'superman', 'batman', 'birdman', 'caveman']);

/**
 * Matched against `fold(text)`, which keeps every index. The words are ASCII, so folding first and matching lower
 * case keeps the old non-Unicode `i` flag's meaning: under `iu`, "ſ" would also match "s".
 */
const PREPOSITION = /\s(?:of|in|at|for|from|on|by|to|with|under|without|about|against|between|during)\s/u;

/** The first UTF-16 unit upper-cased, the rest unchanged. */
const upperFirst = (word: string): string => Str.toUpperCase(Str.takeLeft(word, 1)) + Str.slice(word, 1);

/** `word` with its first letter in the case of `like`'s first letter. */
const caseLike = (like: string, word: string): string => {
	const first = Str.takeLeft(like, 1);
	return first === Str.toLowerCase(first) ? word : upperFirst(word);
};

export function pluralWord(word: string): string {
	const lower = Str.toLowerCase(word);
	if (!/[a-zA-Z]$/u.test(word) || /^[A-Z0-9]{2,}$/u.test(word)) return `${word}s`;
	const irregular = Rec.get(IRREGULAR, lower);
	if (Option.isSome(irregular)) return caseLike(word, irregular.value);
	if (UNCHANGED.has(lower)) return word;
	if (/(?:ies|[sxz]es|[cs]hes|[^aeiousy'’]s)$/u.test(lower)) return word;
	if (!NOT_MAN.has(lower) && (Str.endsWith(lower, 'woman') || /[^aeiou]man$/u.test(lower))) return `${Str.slice(word, 0, -3)}men`;
	if (/[^aeiou]y$/u.test(lower)) return `${Str.slice(word, 0, -1)}ies`;
	if (/(?:s|x|z|ch|sh)$/u.test(lower)) return Str.endsWith(lower, 'sis') ? `${Str.slice(word, 0, -2)}es` : `${word}es`;
	if (/[^f]fe$/u.test(lower)) return `${Str.slice(word, 0, -2)}ves`;
	return `${word}s`;
}

export function plural(phrase: string): string {
	const text = Str.trim(phrase);
	if (Str.isEmpty(text)) return text;
	const bare = Str.replace(text, /\s*\([^()]*\)$/u, '');
	if (bare !== text && Str.isNonEmpty(bare)) return plural(bare);
	const at = PREPOSITION.exec(fold(text))?.index;
	const head = at === undefined ? text : Str.slice(text, 0, at);
	const rest = at === undefined ? '' : Str.slice(text, at);
	const last = Str.lastIndexOf(head, ' ').pipe(Option.map((space) => Num.increment(space)), Option.getOrElse(() => 0));
	return Str.slice(head, 0, last) + pluralWord(Str.slice(head, last)) + rest;
}

/** Lower case, one UTF-16 unit at a time, so every index in the result matches the same index in the input. */
export const fold = (text: string): string =>
	Arr.join(Arr.map(Str.split(text, ''), (unit) => {
		const lower = Str.toLowerCase(unit);
		return lower.length === 1 ? lower : unit;
	}), '');

const WORD = /[\p{L}\p{N}'’]/u;
const wordChar = (unit: string | undefined): boolean => unit !== undefined && WORD.test(unit);

function findWordAt(hay: string, needle: string, from = 0): number {
	if (Str.isEmpty(needle)) return -1;
	const folded = fold(hay), sought = fold(needle);
	for (let at = Str.indexOf(folded, sought, from); Option.isSome(at); at = Str.indexOf(folded, sought, at.value + 1)) {
		if (!wordChar(folded[at.value - 1]) && !wordChar(folded[at.value + sought.length])) return at.value;
	}
	return -1;
}

/** Where `needle` first stands as a whole word in `hay`, at or after `from`, ignoring case; -1 if nowhere. */
export const findWord: {
	(needle: string, from?: number): (hay: string) => number;
	(hay: string, needle: string, from?: number): number;
} = Function.dual((args: Readonly<ArrayLike<unknown>>) => typeof args[1] === 'string', findWordAt);

export const capital = (text: string): string => (Str.isEmpty(text) ? text : upperFirst(text));
