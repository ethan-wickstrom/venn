import * as Arr from 'effect/Array';
import * as Fn from 'effect/Function';
import * as Num from 'effect/Number';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Predicate from 'effect/Predicate';
import * as Rec from 'effect/Record';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as Str from 'effect/String';
import type { ItemId } from '../contract.ts';
import { capital, plural } from './english.ts';
import { BY_HAND, THE_NAMES } from './hand.ts';
import DATA from './titles.json' with { type: 'json' };

export interface Fact {
	readonly property: string;
	readonly value: string | number;
}
export interface Candidate {
	readonly cls?: string | null;
	readonly facts: ReadonlyArray<Fact>;
	readonly size?: number;
}
export type Labels = Readonly<Record<string, string>> | ReadonlyMap<string, string>;
export interface Title {
	readonly title: string;
	readonly phrase: string;
	readonly natural?: true;
}
export interface TitleData {
	readonly t: Readonly<Record<string, string>>;
	readonly d: Readonly<Record<string, string>>;
	readonly plural: Readonly<Record<string, string | null>>;
	readonly form: Readonly<Record<string, string>>;
	readonly the: ReadonlyArray<string>;
	readonly bare: ReadonlyArray<string>;
	readonly theWords: ReadonlyArray<string>;
}

/** A list candidate could not be worded into a title. */
export class TitleError extends Schema.TaggedError<TitleError, { readonly brand: unique symbol }>()('TitleError', { message: Schema.String }) {}

interface WordSets {
	readonly the: ReadonlySet<string>;
	readonly bare: ReadonlySet<string>;
	readonly theWords: ReadonlySet<string>;
}

interface Split {
	readonly _tag: 'split';
	readonly pre: string;
	readonly head: string;
	readonly post: string;
}
interface Tail {
	readonly _tag: 'tail';
	readonly tail: string;
}
type Part = Split | Tail;

interface Value {
	text: string;
	readonly the: boolean;
}

const isItem = (value: unknown): value is ItemId => typeof value === 'string' && /^Q\d+$/u.test(value);
const isProperty = (value: string): boolean => /^P\d+$/u.test(value);
const propertyOrder: Order.Order<string> = Order.mapInput(Num.Order, (prop: string) => Number(Str.slice(prop, 1)));

const MARK_OPEN = '\uE000';
const MARK_CLOSE = '\uE001';
const SLOT = /\{(C|P\d+)(\.[ap])?\}/gu;
const MARK = /\uE000(\d+)\uE001/gu;
const MARKED = /\uE000\d+\uE001/u;
const VALUE_OF = /^\uE000(\d+)\uE001$/u;
const AGENT = /^(\S+) by (\uE000\d+\uE001)$/u;
const ARTICLE_BEFORE_SLOT = /(^|\s)the (\{(P\d+)[^}]*\})/gu;
const LINK = /^(?:of|from|in|at|by|for|on|to|with|who|that|whose|under|about|against|between|during)$/iu;
const IRREGULAR_PAST: Readonly<Record<string, string>> = {
	written: 'wrote',
	drawn: 'drew',
	sung: 'sang',
	made: 'made',
	built: 'built',
	won: 'won',
	held: 'held',
	taught: 'taught',
	shot: 'shot',
	led: 'led',
	sold: 'sold',
	given: 'gave'
};

const sets = new WeakMap<TitleData, WordSets>();
const setsOf = (data: TitleData): WordSets => {
	const cached = sets.get(data);
	if (cached !== undefined) return cached;
	const built: WordSets = {
		the: new Set(data.the),
		bare: new Set(data.bare),
		theWords: new Set(data.theWords)
	};
	sets.set(data, built);
	return built;
};

/** Which names take "the", for the engine's own wording of the facts things share. */
export const theData: WordSets = setsOf(DATA);

const nonEmpty = (value: string): Option.Option<string> => (Str.isNonEmpty(value) ? Option.some(value) : Option.none());
const getString = (record: Readonly<Record<string, string>>, key: string): Option.Option<string> =>
	Option.flatMap(Rec.get(record, key), nonEmpty);
const getNullableString = (record: Readonly<Record<string, string | null>>, key: string): Option.Option<string> =>
	Rec.get(record, key).pipe(Option.flatMap(Option.fromNullishOr), Option.flatMap(nonEmpty));
const lastWordOf = (text: string): string =>
	Arr.last(Str.split(Str.trim(text), /\s+/u)).pipe(Option.getOrElse(() => ''), Str.toLowerCase);
const lastSpaceWord = (text: string): string =>
	Option.getOrElse(Arr.last(Str.split(text, ' ')), () => '');
const keepNonEmpty = (items: ReadonlyArray<string>): ReadonlyArray<string> => Arr.filter(items, Str.isNonEmpty);

/** Replaces every match of a global RegExp using `render`, collecting pieces in order. */
function replaceMatches(text: string, pattern: Readonly<RegExp>, render: (match: ReadonlyArray<string | undefined>, at: number, whole: string) => string): string {
	const regex = new RegExp(pattern.source, pattern.flags);
	let cursor = 0;
	let out = '';
	for (let match = regex.exec(text); match !== null; match = regex.exec(text)) {
		out += Str.slice(text, cursor, match.index);
		out += render(match, match.index, text);
		cursor = match.index + match[0].length;
	}
	return out + Str.slice(text, cursor);
}

function literal(value: string | number): Option.Option<string> {
	const text = String(value);
	const range = Str.match(text, /^(-?\d+)\.\.(-?\d+)$/u);
	if (Option.isSome(range)) {
		const lo = Number(range.value[1]);
		const hi = Number(range.value[2]);
		if (lo === hi) return Option.some(String(lo));
		if (lo % 10 === 0 && hi === lo + 9 && lo > 0) return Option.some(`${lo}s`);
		return Option.none();
	}
	const date = Str.match(text, /^(\d{1,4})-\d\d(?:-\d\d)?(?:T|$)/u);
	return Option.isSome(date) ? Option.some(String(Number(date.value[1]))) : Option.some(text);
}

const between = (value: string | number): Option.Option<string> =>
	Option.map(Str.match(String(value), /^(-?\d+)\.\.(-?\d+)$/u), (match) => `between ${match[1]} and ${match[2]}`);

function splitTemplate(template: string): Split {
	const at = Str.indexOf(template, '{C}');
	if (Option.isSome(at)) {
		return {
			_tag: 'split',
			pre: Str.trim(Str.slice(template, 0, at.value)),
			head: '{C}',
			post: Str.trim(Str.slice(template, at.value + 3))
		};
	}
	const words = Str.split(template, ' ');
	const second = words[1];
	if (words.length === 1 || second === undefined) {
		return { _tag: 'split', pre: '', head: template, post: '' };
	}
	const first = words[0];
	if (Str.startsWith(first, '{P') && !LINK.test(second)) {
		return { _tag: 'split', pre: first, head: Arr.join(Arr.drop(words, 1), ' '), post: '' };
	}
	const link = Arr.findFirstIndex(words, (word, index) => index > 0 && LINK.test(word));
	if (Option.isNone(link)) return { _tag: 'split', pre: '', head: template, post: '' };
	return {
		_tag: 'split',
		pre: '',
		head: Arr.join(Arr.take(words, link.value), ' '),
		post: Arr.join(Arr.drop(words, link.value), ' ')
	};
}

function clause(propertyLabel: string, mark: string, range: Option.Option<string>): string {
	const label = Str.trim(propertyLabel);
	if (Option.isSome(range)) return `whose ${label} is ${range.value}`;
	const has = Str.match(label, /^has (.+)$/iu);
	if (Option.isSome(has)) return `with ${has.value[1]} ${mark}`;
	if (/\s(?:of|in|at|by|for|on|to|from|with|after)$/iu.test(label)) {
		return /^\S+ed\s/iu.test(label) ? `${label} ${mark}` : `that are ${label} ${mark}`;
	}
	if (/^part of\s/iu.test(label)) return `that are ${label} ${mark}`;
	return /[^su]s$/u.test(label) && !/(?:series|species)$/iu.test(label)
		? `whose ${label} include ${mark}`
		: `whose ${label} is ${mark}`;
}

const stripLeadingThe = (text: string): string => Str.replace(text, /^the\s+/iu, '');
const isReadonlyMap = (labels: Labels): labels is ReadonlyMap<string, string> => Predicate.isMap(labels);

function titleOfImpl(candidate: Candidate, labels: Labels, data: TitleData = DATA): Result.Result<Title, TitleError> {
	const labelOf = (id: string): Option.Option<string> => {
		const raw = isReadonlyMap(labels) ? Option.fromUndefinedOr(labels.get(id)) : Rec.get(labels, id);
		return Option.flatMap(raw, nonEmpty);
	};
	const requireLabel = (id: string): Result.Result<string, TitleError> =>
		Option.match(labelOf(id), {
			onNone: () => Result.fail(TitleError.make({ message: `no label for ${id}` })),
			onSome: Result.succeed
		});

	for (const fact of candidate.facts) {
		if (!isProperty(fact.property)) {
			return Result.fail(TitleError.make({ message: `not a property: ${fact.property}` }));
		}
	}

	let cls: string | null = candidate.cls ?? null;
	let own: ReadonlyArray<Fact> = Arr.filter(candidate.facts, (fact) => !(fact.property === 'P31' && fact.value === cls));
	if (cls === null) {
		const stated = Option.orElse(
			Arr.findFirst(own, (fact) => fact.property === 'P31' && isItem(fact.value)),
			() => Arr.findFirst(own, (fact) => fact.property === 'P279' && isItem(fact.value))
		);
		const picked = Option.getOrUndefined(stated);
		if (picked !== undefined && isItem(picked.value)) {
			cls = picked.value;
			own = Arr.filter(own, (fact) => fact !== picked);
		} else {
			cls = Option.getOrNull(Arr.findFirst(Arr.getSomes(Arr.map(own, (fact) => getString(data.d, fact.property))), () => true));
		}
	}
	if (cls === null && Arr.isReadonlyArrayEmpty(own)) {
		return Result.fail(TitleError.make({ message: 'a list needs a class or a fact' }));
	}
	if (cls !== null && Option.isNone(labelOf(cls)) && Option.isNone(getNullableString(data.plural, cls))) {
		return Result.fail(TitleError.make({ message: `no label for ${cls}` }));
	}
	for (const fact of own) {
		if (isItem(fact.value) && Option.isNone(labelOf(fact.value))) {
			return Result.fail(TitleError.make({ message: `no label for ${fact.value}` }));
		}
	}

	const classLabel = cls === null ? Option.none<string>() : labelOf(cls);
	const classPlural = cls === null
		? 'things'
		: Option.getOrElse(
			getNullableString(data.plural, cls),
			() => Option.match(classLabel, { onNone: () => 'things', onSome: plural })
		);

	const firstOwn = own[0];
	const partLabel = own.length === 1 && firstOwn !== undefined && firstOwn.property === 'P361' && isItem(firstOwn.value)
		? labelOf(firstOwn.value)
		: Option.none<string>();
	if (Option.isSome(partLabel) && cls !== null) {
		const tailWord = lastWordOf(partLabel.value);
		if (tailWord === lastWordOf(classPlural) && Str.endsWith(tailWord, 's')) {
			const name = /^the\s/iu.test(partLabel.value) ? stripLeadingThe(partLabel.value) : partLabel.value;
			const sizePrefix = candidate.size === undefined ? '' : `${candidate.size.toLocaleString('en-US')} `;
			return Result.succeed({ title: capital(name), phrase: `the ${sizePrefix}${name}`, natural: true });
		}
	}

	const { the, bare, theWords } = setsOf(data);
	const takesThe = (value: string | number): boolean => {
		if (!isItem(value) || bare.has(value)) return false;
		if (the.has(value)) return true;
		const text = labelOf(value);
		if (Option.isNone(text)) return false;
		return THE_NAMES.has(text.value) || theWords.has(lastSpaceWord(text.value));
	};
	const values: Array<Value> = [];
	const mark = (text: string, withThe: boolean): string => {
		values.push({ text, the: withThe });
		return `${MARK_OPEN}${values.length - 1}${MARK_CLOSE}`;
	};

	const fill = (template: string, byProperty: ReadonlyMap<string, Fact>, strict = false): Option.Option<Split> => {
		const state = { ok: true };
		const withArticle = replaceMatches(template, ARTICLE_BEFORE_SLOT, (match) => {
			const all = match[0] ?? '';
			const space = match[1] ?? '';
			const slot = match[2] ?? '';
			const id = match[3] ?? '';
			const value = byProperty.get(id)?.value;
			if (!isItem(value)) return all;
			const valueLabel = labelOf(value);
			return bare.has(value) || (Option.isSome(valueLabel) && /^the\s/iu.test(valueLabel.value))
				? space + slot
				: all;
		});
		const piece = (text: string): string => replaceMatches(text, SLOT, (match, at, whole) => {
			const id = match[1] ?? '';
			const form = match[2];
			if (id === 'C') return classPlural;
			const fact = byProperty.get(id);
			if (fact === undefined) {
				state.ok = false;
				return '';
			}
			const needsThe = takesThe(fact.value) && !Str.endsWith(Str.slice(whole, 0, at), 'the ');
			if (!isItem(fact.value)) {
				const lit = form === undefined ? literal(fact.value) : Option.none<string>();
				if (Option.isNone(lit)) {
					state.ok = false;
					return '';
				}
				return mark(lit.value, false);
			}
			const rawLabel = labelOf(fact.value);
			if (Option.isNone(rawLabel)) {
				state.ok = false;
				return '';
			}
			const handEntry = Option.getOrUndefined(Rec.get(BY_HAND, id));
			const name = handEntry?.trim === undefined ? rawLabel.value : Str.replace(rawLabel.value, handEntry.trim, '');
			if (form === '.a') {
				const adjective = getString(data.form, fact.value);
				if (strict && Option.isNone(adjective)) state.ok = false;
				return mark(Option.getOrElse(adjective, () => name), false);
			}
			if (form === '.p') {
				return mark(Option.getOrElse(getNullableString(data.plural, fact.value), () => plural(name)), false);
			}
			return mark(name, needsThe);
		});
		const broken = splitTemplate(withArticle);
		const out: Split = {
			_tag: 'split',
			pre: piece(broken.pre),
			head: broken.head === '{C}' ? classPlural : piece(broken.head),
			post: piece(broken.post)
		};
		return state.ok ? Option.some(out) : Option.none();
	};

	const hand = (key: string): Option.Option<string> =>
		Option.flatMap(Rec.get(BY_HAND, key), (entry) => nonEmpty(entry.template));
	const lookup = (key: string): Option.Option<string> => {
		const handEntry = Rec.get(BY_HAND, key);
		const override = Option.isSome(handEntry) && handEntry.value.over === true ? hand(key) : Option.none<string>();
		const classTemplate = cls === null ? Option.none<string>() : getString(data.t, `${cls} ${key}`);
		return Option.orElse(
			override,
			() => Option.orElse(
				classTemplate,
				() => Option.orElse(getString(data.t, key), () => hand(key))
			)
		);
	};

	const props = Arr.map(own, (fact) => fact.property);
	const distinct = new Set(props).size === props.length;
	let parts: ReadonlyArray<Part> | undefined;
	if (distinct && own.length > 1 && !Arr.contains(props, 'P31')) {
		const joinedKey = Arr.join(Arr.sort(props, propertyOrder), '+');
		const template = lookup(joinedKey);
		const filled = Option.flatMap(template, (text) => fill(text, new Map(Arr.map(own, (fact) => [fact.property, fact] as const)), true));
		if (Option.isSome(filled)) parts = [filled.value];
	}

	if (parts === undefined) {
		const fallback = (fact: Fact): Result.Result<Tail, TitleError> => {
			const pLabel = requireLabel(fact.property);
			if (Result.isFailure(pLabel)) return Result.fail(pLabel.failure);
			const text = isItem(fact.value) ? labelOf(fact.value) : literal(fact.value);
			const range = Option.isNone(text) ? between(fact.value) : Option.none<string>();
			return Result.succeed({ _tag: 'tail', tail: clause(pLabel.success, mark(Option.getOrElse(text, () => ''), takesThe(fact.value)), range) });
		};
		const filled = Arr.map(own, (fact): Option.Option<Part> => {
			if (fact.property === 'P31' && isItem(fact.value)) {
				const itemLabel = labelOf(fact.value);
				return Option.map(itemLabel, (text): Tail => ({ _tag: 'tail', tail: `that are ${mark(plural(text), false)}` }));
			}
			return Option.flatMap(lookup(fact.property), (template) => fill(template, new Map([[fact.property, fact] as const])));
		});
		const noun = cls !== null || Arr.some(filled, (item) => Option.isSome(item) && item.value._tag === 'split' && Str.isNonEmpty(item.value.head) && item.value.head !== classPlural);
		const built: Array<Part> = [];
		for (const [index, fact] of own.entries()) {
			const candidatePart = filled[index] ?? Option.none<Part>();
			if (Option.isSome(candidatePart) && (noun || candidatePart.value._tag !== 'split' || Str.isEmpty(candidatePart.value.pre))) {
				built.push(candidatePart.value);
			} else {
				const tail = fallback(fact);
				if (Result.isFailure(tail)) return Result.fail(tail.failure);
				built.push(tail.success);
			}
		}
		parts = built;
	}

	const nouns = Arr.filter(parts, (part): part is Split => part._tag === 'split' && Str.isNonEmpty(part.head) && part.head !== classPlural);
	const chosen = Arr.findFirst(nouns, (part) => MARKED.test(part.head)).pipe(
		Option.orElse(() => Arr.head(nouns)),
		Option.getOrUndefined
	);
	let head = chosen === undefined ? classPlural : chosen.head;
	const rawPres: Array<string> = [];
	const posts: Array<string> = [];
	const tails: Array<string> = [];
	for (const part of parts) {
		if (part._tag === 'tail') {
			tails.push(part.tail);
			continue;
		}
		if (Str.isNonEmpty(part.pre)) rawPres.push(part.pre);
		if (part !== chosen && Str.isNonEmpty(part.head) && part.head !== classPlural && part.head !== 'people' && !(Str.isNonEmpty(part.pre) && Str.isEmpty(part.post))) {
			posts.push(`${cls === 'Q5' ? 'who' : 'that'} are ${Arr.join(keepNonEmpty([part.head, part.post]), ' ')}`);
			continue;
		}
		if (Str.isNonEmpty(part.post)) {
			posts.push(cls === 'Q5' ? Str.replace(part.post, /^that\b/u, 'who') : part.post);
		}
	}

	const valueOf = (pre: string): Option.Option<Value> => {
		const match = Str.match(pre, VALUE_OF);
		if (Option.isNone(match)) return Option.none();
		return Option.fromUndefinedOr(values[Number(match.value[1])]);
	};
	const isYear = (pre: string): boolean => Option.exists(valueOf(pre), (val) => /^\d+s?$/u.test(val.text));
	const rankOrder: Order.Order<string> = Order.mapInput(Num.Order, (pre: string) => (isYear(pre) ? 0 : 1));
	const pres = Arr.sort(Arr.flatMap(rawPres, (pre) => Str.split(pre, ' ')), rankOrder);

	if (head === classPlural && cls !== null) {
		const one = classLabel.pipe(Option.getOrElse(() => classPlural), Str.toLowerCase);
		const many = Str.toLowerCase(classPlural);
		const matching = Arr.findFirst(Arr.reverse(Arr.getSomes(Arr.map(pres, valueOf))), (val) => {
			const lower = Str.toLowerCase(val.text);
			return lower === one || lower === many || Str.endsWith(lower, ` ${one}`) || Str.endsWith(lower, ` ${many}`);
		});
		if (Option.isSome(matching)) {
			if (!Str.endsWith(Str.toLowerCase(matching.value.text), many)) matching.value.text = plural(matching.value.text);
			head = '';
		}
	}

	const led = (text: string): boolean => /^(?:of|in|from|at|on|for|with)\s/u.test(text);
	const rel = (text: string): boolean => /^(?:that|who)\s/u.test(text);
	const rest = Arr.join(keepNonEmpty([
		Arr.join(Arr.filter(posts, (text) => !led(text) && !rel(text)), ' and '),
		Arr.join(Arr.filter(posts, led), ' '),
		Arr.join(Arr.filter(posts, rel), ' and '),
		Arr.join(tails, ' and ')
	]), ' ');
	const core = Arr.join(keepNonEmpty([...pres, head, rest]), ' ');

	const firstPre = pres[0];
	const firstPreVal = firstPre === undefined ? Option.none<Value>() : valueOf(firstPre);
	const year = firstPre !== undefined && Option.isSome(firstPreVal) && isYear(firstPre)
		? `from ${Str.endsWith(firstPreVal.value.text, 's') ? 'the ' : ''}${firstPre}`
		: '';
	const after = Str.isNonEmpty(year) ? Arr.drop(pres, 1) : pres;
	const firstPost = posts[0];
	const agent = posts.length === 1 && Arr.isReadonlyArrayEmpty(tails) && Str.isEmpty(year) && firstPost !== undefined
		? Str.match(firstPost, AGENT)
		: Option.none<RegExpMatchArray>();
	const agentVerb = Option.isSome(agent) ? agent.value[1] : undefined;
	const agentObject = Option.isSome(agent) ? agent.value[2] : undefined;
	const irregularVerb = agentVerb === undefined ? Option.none<string>() : Rec.get(IRREGULAR_PAST, agentVerb);
	const sentence = agentVerb !== undefined && agentObject !== undefined && (Str.endsWith(agentVerb, 'ed') || Option.isSome(irregularVerb))
		? Arr.join(keepNonEmpty([...after, head, agentObject, Option.getOrElse(irregularVerb, () => agentVerb)]), ' ')
		: Arr.join(keepNonEmpty([...after, head, year, rest]), ' ');

	const render = (text: string, start = true): string => replaceMatches(text, MARK, (match, at) => {
		const entry = values[Number(match[1])];
		if (entry === undefined) return '';
		if (at === 0) return start ? entry.text : Str.replace(entry.text, /^The\s/u, '');
		if (Str.isEmpty(entry.text)) return '';
		const name = Str.replace(entry.text, /^The\s/u, 'the ');
		return entry.the && !/^the\s/iu.test(name) ? `the ${name}` : name;
	});

	const title = capital(render(core));
	const size = candidate.size;
	const lowerSentence = render(sentence, false);
	let phrase: string;
	if (typeof size !== 'number' || !Number.isFinite(size)) phrase = `the ${lowerSentence}`;
	else if (size === 0) phrase = `no ${lowerSentence}`;
	else if (size === 1) {
		phrase = head === classPlural && Option.isSome(classLabel) && Str.includes(sentence, classPlural)
			? `the one ${render(Str.replace(sentence, classPlural, classLabel.value), false)}`
			: `the only one of the ${lowerSentence}`;
	} else if (/^\d/u.test(lowerSentence)) phrase = `the ${lowerSentence}, ${size.toLocaleString('en-US')} in all`;
	else phrase = `the ${size.toLocaleString('en-US')} ${lowerSentence}`;
	return Result.succeed({ title, phrase });
}

export const titleOf: {
	(labels: Labels, data?: TitleData): (candidate: Candidate) => Result.Result<Title, TitleError>;
	(candidate: Candidate, labels: Labels, data?: TitleData): Result.Result<Title, TitleError>;
} = Fn.dual(
	(args: Readonly<ArrayLike<unknown>>) => args.length >= 2 && Predicate.isObject(args[0]) && 'facts' in args[0],
	titleOfImpl
);
