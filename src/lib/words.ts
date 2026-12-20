import * as Arr from 'effect/Array';
import * as Fn from 'effect/Function';
import * as Match from 'effect/Match';
import * as Num from 'effect/Number';
import * as Option from 'effect/Option';
import * as Rec from 'effect/Record';
import * as Str from 'effect/String';
import type { GapKind, List, Outcome, View, Zone } from './contract.ts';
import { lowerFirst } from './engine/words.ts';
import { accepted, guessOf } from './view.ts';

export const tenths = (chance: number): number => Math.round(Num.clamp(chance, { minimum: 0, maximum: 1 }) * 10);

export function inTen(chance: number): string {
	const n = tenths(chance);
	if (n <= 0) return 'less than 1 in 10';
	if (n >= 10) return 'more than 9 in 10';
	return `about ${n} in 10`;
}

export function phrase(title: string): string {
	return lowerFirst(title);
}

const consequenceImpl = (outcome: Outcome, current: List | undefined): string => {
	if (outcome.guess === null) return 'No list I know would fit, so I’d ask you for one more thing.';
	const size = outcome.guessSize.toLocaleString('en');
	const end = outcome.done ? ' That would be my last question.' : '';
	if (current !== undefined && outcome.guess === current.key) return `My guess stays the same.${end}`;
	return `My guess becomes the ${size} ${phrase(outcome.guessTitle)}.${end}`;
};

export const consequence: {
	(current: List | undefined): (outcome: Outcome) => string;
	(outcome: Outcome, current: List | undefined): string;
} = Fn.dual(2, consequenceImpl);

const originOf = (item: List): 'Wikipedia' | 'Wikidata' =>
	item.source !== undefined && Str.includes(item.source.url, '/wiki/Category') ? 'Wikipedia' : 'Wikidata';

/** A linked article about a rule doesn't make Wikipedia the source of its members. */
const listQualifierImpl = (list: List, lists: ReadonlyArray<List>): string => {
	const peers = Arr.filter(lists, (other) => other.title === list.title);
	if (peers.length < 2) return '';
	const source = originOf(list);
	const ties = Arr.filter(peers, (other) => other.size === list.size && originOf(other) === source);
	if (ties.length <= 1) return source;
	const index = Option.getOrElse(Arr.findFirstIndex(ties, (other) => other.key === list.key), () => -1);
	return `${source} #${index + 1}`;
};

export const listQualifier: {
	(lists: ReadonlyArray<List>): (list: List) => string;
	(list: List, lists: ReadonlyArray<List>): string;
} = Fn.dual(2, listQualifierImpl);

const membershipTextImpl = (
	label: string,
	lists: ReadonlyArray<List>,
	on: ReadonlyArray<string>,
	partial: boolean,
	all: ReadonlyArray<List> = lists
): string => {
	const names = (included: boolean): string =>
		series(
			Arr.map(
				Arr.filter(lists, (list) => Arr.contains(on, list.key) === included),
				(list) => {
					const source = listQualifier(list, all);
					return Str.isNonEmpty(source) ? `the ${list.size.toLocaleString('en')}-item ${source} list` : `“${list.title}”`;
				}
			)
		);
	const holding = names(true);
	const lacking = names(false);
	const absent = partial ? 'not found on' : 'not on';
	if (Str.isEmpty(holding)) return Str.isNonEmpty(lacking) ? `${label} is ${absent} ${lacking}.` : '';
	return `${label} is on ${holding}${Str.isNonEmpty(lacking) ? `, but ${absent} ${lacking}` : ''}.`;
};

export const membershipText: {
	(lists: ReadonlyArray<List>, on: ReadonlyArray<string>, partial: boolean, all?: ReadonlyArray<List>): (label: string) => string;
	(label: string, lists: ReadonlyArray<List>, on: ReadonlyArray<string>, partial: boolean, all?: ReadonlyArray<List>): string;
} = Fn.dual((args: Readonly<ArrayLike<unknown>>) => args.length >= 4 && typeof args[0] === 'string' && Arr.isArray(args[1]), membershipTextImpl);

const checks: Readonly<Record<GapKind, string>> = {
	looks: 'names and article links',
	categories: 'Wikipedia categories',
	ancestors: 'broader groups on Wikidata',
	counts: 'how many entries match each clue',
	rules: 'Wikipedia list criteria',
	members: 'which entries match the clues',
	facts: 'facts on Wikidata',
	fame: 'how often entries appear across Wikimedia sites'
};

export function uncertainty({ partial, gaps }: View['status']): string {
	if (partial === undefined) return '';
	if (partial === 'membership') return 'I couldn’t check whether every example fits this list.';
	if (gaps === undefined || gaps.length === 0) return 'Some entries may be missing.';
	const missing = new Intl.ListFormat('en').format(Arr.map(gaps, (kind) => checks[kind]));
	return `I couldn’t check ${missing}. Some entries may be missing.`;
}

export function coverage(status: View['status']): string {
	const { limit } = status;
	const warnings: Array<string> = status.partial === undefined ? [] : [uncertainty(status)];
	if (limit !== undefined) {
		warnings.push(
			Match.value(limit).pipe(
				Match.tag('sample', ({ loaded, total }) => `I could check only ${loaded} of ${total} matches.`),
				Match.tag('unmatched', ({ articles }) => `I couldn’t match ${articles} Wikipedia ${articles === 1 ? 'article' : 'articles'} to a Wikidata entry.`),
				Match.exhaustive
			)
		);
	}
	return Arr.join(warnings, ' ');
}

export function announcement(view: View): string {
	const parts: Array<string> = [];
	const warning = coverage(view.status);
	if (Str.isNonEmpty(warning)) parts.push(warning);
	else if (view.change !== null) parts.push(view.change.text);
	const guess = guessOf(view);
	if (guess !== undefined && Str.isNonEmpty(warning)) parts.push(`I found ${guess.size} ${phrase(guess.title)}.`);
	else if (guess !== undefined) {
		parts.push(
			accepted(view)
				? `Your list is the ${guess.size} ${phrase(guess.title)}.`
				: `My guess is the ${guess.size} ${phrase(guess.title)}.`
		);
	} else if (view.status.phase === 'nothing' || view.status.phase === 'error') {
		parts.push(view.status.note);
	}
	if (view.question !== null) {
		parts.push(
			Match.value(view.question).pipe(
				Match.tag('thing', ({ thing }) => `Is ${thing.label} on your list?`),
				Match.tag('rule', 'closing', ({ text }) => text),
				Match.exhaustive
			)
		);
	}
	return Arr.join(parts, ' ');
}

const GROUP: Readonly<Record<Zone, string>> = { yours: 'On your list', sure: 'Sure', doubt: 'Maybe', out: 'Removed' };
const groupLabelImpl = (zone: Zone, partial: View['status']['partial']): string =>
	partial !== undefined && zone === 'sure' ? 'Likely matches' : GROUP[zone];

export const groupLabel: {
	(partial: View['status']['partial']): (zone: Zone) => string;
	(zone: Zone, partial: View['status']['partial']): string;
} = Fn.dual(2, groupLabelImpl);

export const gotIt = (asked: number): string =>
	asked === 0 ? 'Got it from your examples alone.' : asked === 1 ? 'Got it in one question.' : `Got it in ${asked} questions.`;

const upperFirst = (label: string): string =>
	Str.charAt(label, 0).pipe(Option.getOrElse(() => ''), Str.toUpperCase) + Str.slice(label, 1);

export const sentenceCase = (label: string): string => upperFirst(label);

export function series(names: ReadonlyArray<string>): string {
	if (names.length <= 1) return names[0] ?? '';
	const last = Option.getOrElse(Arr.last(names), () => '');
	return `${Arr.join(Arr.dropRight(names, 1), ', ')} and ${last}`;
}

/** A name as it heads a chip or a row. Wikidata writes common nouns in lower case ("lion", "snow leopard"); in a list
 *  they read better capitalized. A name with any capital of its own ("iPhone", "de Gaulle") stays as it is. */
export const display = (label: string): string => (label === Str.toLowerCase(label) ? upperFirst(label) : label);

const HEAD_END = /\s+(?:of|in|from|by|for|on|at|with|about|under|during|between|that|who|whose|which|named|set|based|directed|written|produced|released|published|composed|designed|discovered|awarded|made|won|nominated|held|played)\b/iu;
const NUMBER_WORDS = /^(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+/iu;
const SINGULAR: Readonly<Record<string, string>> = {
	people: 'person',
	wives: 'wife',
	gases: 'gas',
	taxa: 'taxon',
	children: 'child',
	men: 'man',
	women: 'woman',
	species: 'species',
	series: 'series'
};

/**
 * The head of the name column, from the guess's title: its head noun in the singular, e.g. "Films directed by Ridley
 * Scott" gives "Film", "Galilean moons" gives "Moon", "Countries in Asia" gives "Country". Wikidata's class label is the
 * fallback, which can be technical ("regular moon", "taxon").
 */
const nameHeadImpl = (title: string | undefined, fallback: string): string => {
	if (title === undefined || Str.isEmpty(title)) return fallback;
	const firstSegment = Arr.headNonEmpty(Str.split(title, HEAD_END));
	const head = Str.trim(Str.replace(firstSegment, NUMBER_WORDS, ''));
	const word = Arr.last(Str.split(head, /\s+/u)).pipe(Option.getOrElse(() => ''), Str.toLowerCase);
	let one = Option.getOrNull(Rec.get(SINGULAR, word));
	if (one === null && /[a-z]{3,}s$/u.test(word) && !/(?:ss|us|is)$/u.test(word)) {
		one = Str.endsWith(word, 'ies')
			? Str.replace(word, /ies$/u, 'y')
			: /(?:sses|xes|ches|shes)$/u.test(word)
				? Str.replace(word, /es$/u, '')
				: Str.replace(word, /s$/u, '');
	}
	return one !== null && Str.isNonEmpty(one) ? upperFirst(one) : fallback;
};

export const nameHead: {
	(fallback: string): (title: string | undefined) => string;
	(title: string | undefined, fallback: string): string;
} = Fn.dual(2, nameHeadImpl);
