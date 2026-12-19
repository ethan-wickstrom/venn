import type { List, Outcome, View, Zone } from './contract.ts';
import { lowerFirst } from './engine/words.ts';
import { accepted, guessOf } from './view.ts';

export const tenths = (chance: number): number => Math.round(Math.min(1, Math.max(0, chance)) * 10);

export function inTen(chance: number): string {
	const n = tenths(chance);
	if (n <= 0) return 'less than 1 in 10';
	if (n >= 10) return 'more than 9 in 10';
	return `about ${n} in 10`;
}

export function phrase(title: string): string {
	return lowerFirst(title);
}

export function consequence(outcome: Outcome, current: List | undefined): string {
	if (outcome.guess === null) return 'No list I know would fit, so I’d ask you for one more thing.';
	const size = outcome.guessSize.toLocaleString('en');
	const end = outcome.done ? ' That would be my last question.' : '';
	if (current && outcome.guess === current.key) return `My guess stays the same.${end}`;
	return `My guess becomes the ${size} ${phrase(outcome.guessTitle)}.${end}`;
}

/** A linked article about a rule doesn't make Wikipedia the source of its members. */
export function listQualifier(list: List, lists: List[]): string {
	const peers = lists.filter((other) => other.title === list.title);
	if (peers.length < 2) return '';
	const origin = (item: List) => item.source?.url.includes('/wiki/Category') ? 'Wikipedia' : 'Wikidata';
	const source = origin(list);
	const ties = peers.filter((other) => other.size === list.size && origin(other) === source);
	return ties.length > 1 ? `${source} #${ties.findIndex((other) => other.key === list.key) + 1}` : source;
}

export function membershipText(label: string, lists: List[], on: string[], partial: boolean, all = lists): string {
	const names = (included: boolean) => series(lists.filter((list) => on.includes(list.key) === included).map((list) => {
		const source = listQualifier(list, all);
		return source ? `the ${list.size.toLocaleString('en')}-item ${source} list` : `“${list.title}”`;
	}));
	const holding = names(true), lacking = names(false);
	const absent = partial ? 'not found on' : 'not on';
	if (!holding) return lacking ? `${label} is ${absent} ${lacking}.` : '';
	return `${label} is on ${holding}${lacking ? `, but ${absent} ${lacking}` : ''}.`;
}

export const uncertainty = {
	list: 'Some entries may be missing. I couldn’t check every source.',
	membership: 'I couldn’t check whether every example fits this list.'
};

export function coverage({ partial, limit }: View['status']): string {
	const warnings = partial ? [uncertainty[partial]] : [];
	if (limit?.kind === 'sample') warnings.push(`I could check only ${limit.loaded} of ${limit.total} matches.`);
	if (limit?.kind === 'unmatched') warnings.push(`I couldn’t match ${limit.articles} Wikipedia ${limit.articles === 1 ? 'article' : 'articles'} to a Wikidata entry.`);
	return warnings.join(' ');
}

export function announcement(view: View): string {
	const parts: string[] = [];
	const warning = coverage(view.status);
	if (warning) parts.push(warning);
	else if (view.change) parts.push(view.change.text);
	const guess = guessOf(view);
	if (guess && accepted(view)) parts.push(`Your list: ${guess.title}. ${view.table.rows.filter(row => row.zone !== 'out').length} rows in the table.`);
	else if (guess && warning) parts.push(`I found ${guess.size} ${phrase(guess.title)}.`);
	else if (guess) {
		parts.push(`My guess is the ${guess.size} ${phrase(guess.title)}.`);
	} else if (view.status.phase === 'nothing' || view.status.phase === 'error') {
		parts.push(view.status.note);
	}
	if (view.question?.kind === 'thing') parts.push(`Is ${view.question.thing.label} on your list?`);
	else if (view.question) parts.push(view.question.text);
	return parts.join(' ');
}

const GROUP: Record<Zone, string> = { yours: 'On your list', sure: 'Sure', doubt: 'Maybe', out: 'Removed' };
export const groupLabel = (zone: Zone, partial?: View['status']['partial']): string => partial && zone === 'sure' ? 'Likely matches' : GROUP[zone];

export const gotIt = (asked: number): string =>
	asked === 0 ? 'Got it from your examples alone.' : asked === 1 ? 'Got it in one question.' : `Got it in ${asked} questions.`;

export const sentenceCase = (label: string): string => label.charAt(0).toUpperCase() + label.slice(1);

export function series(names: string[]): string {
	if (names.length <= 1) return names[0] ?? '';
	return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** A name as it heads a chip or a row. Wikidata writes common nouns in lower case ("lion", "snow leopard"); in a list
 *  they read better capitalized. A name with any capital of its own ("iPhone", "de Gaulle") stays as it is. */
export const display = (label: string): string => (label === label.toLowerCase() ? label.charAt(0).toUpperCase() + label.slice(1) : label);

const HEAD_END = /\s+(?:of|in|from|by|for|on|at|with|about|under|during|between|that|who|whose|which|named|set|based|directed|written|produced|released|published|composed|designed|discovered|awarded|made|won|nominated|held|played)\b/i;
const NUMBER_WORDS = /^(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+/i;
const SINGULAR: Record<string, string> = { people: 'person', wives: 'wife', gases: 'gas', taxa: 'taxon', children: 'child', men: 'man', women: 'woman', species: 'species', series: 'series' };

/**
 * The head of the name column, from the guess's title: its head noun in the singular, e.g. "Films directed by Ridley
 * Scott" gives "Film", "Galilean moons" gives "Moon", "Countries in Asia" gives "Country". Wikidata's class label is the
 * fallback, which can be technical ("regular moon", "taxon").
 */
export function nameHead(title: string | undefined, fallback: string): string {
	if (!title) return fallback;
	const head = title.split(HEAD_END)[0]!.replace(NUMBER_WORDS, '').trim();
	const word = (head.split(/\s+/).pop() ?? '').toLowerCase();
	let one: string | null = SINGULAR[word] ?? null;
	if (!one && /[a-z]{3,}s$/.test(word) && !/(ss|us|is)$/.test(word))
		one = /ies$/.test(word) ? word.replace(/ies$/, 'y') : /(sses|xes|ches|shes)$/.test(word) ? word.replace(/es$/, '') : word.replace(/s$/, '');
	return one ? one.charAt(0).toUpperCase() + one.slice(1) : fallback;
}
