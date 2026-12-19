import DATA from './titles.json' with { type: 'json' };
import { plural, capital } from './english.ts';
import { BY_HAND, THE_NAMES } from './hand.ts';
import type { ItemId } from '../contract.ts';

export interface Fact {
	property: string;
	value: string | number;
}
export interface Candidate {
	cls?: string | null;
	facts: Fact[];
	size?: number;
}
export type Labels = Record<string, string> | Map<string, string>;
export interface Title {
	title: string;
	phrase: string;
	natural?: true;
}
export interface TitleData {
	t: Record<string, string>;
	d: Record<string, string>;
	plural: Record<string, string | null>;
	form: Record<string, string>;
	the: string[];
	bare: string[];
	theWords: string[];
}

interface Split {
	pre: string;
	head: string;
	post: string;
	tail?: undefined;
}
interface Tail {
	tail: string;
	pre?: undefined;
	head?: undefined;
	post?: undefined;
}
type Part = Split | Tail;

interface Value {
	text: string;
	the: boolean;
}

const isItem = (v: unknown): v is ItemId => typeof v === 'string' && /^Q\d+$/.test(v);
const byNumber = (a: string, b: string) => Number(a.slice(1)) - Number(b.slice(1));
const SLOT = /\{(C|P\d+)(\.[ap])?\}/g;
const MARK = /\u0001(\d+)\u0002/g;
const MARKED = /\u0001\d+\u0002/;
const LINK = /^(?:of|from|in|at|by|for|on|to|with|who|that|whose|under|about|against|between|during)$/i;
const IRREGULAR_PAST: Record<string, string> = { written: 'wrote', drawn: 'drew', sung: 'sang', made: 'made', built: 'built', won: 'won', held: 'held', taught: 'taught', shot: 'shot', led: 'led', sold: 'sold', given: 'gave' };

const sets = new WeakMap<TitleData, { the: Set<string>; bare: Set<string>; theWords: Set<string> }>();
const setsOf = (data: TitleData) => sets.get(data) ?? sets.set(data, { the: new Set(data.the), bare: new Set(data.bare), theWords: new Set(data.theWords) }).get(data)!;

/** Which names take "the", for the engine's own wording of the facts things share. */
export const theData = setsOf(DATA);

function literal(value: string | number): string | null {
	const text = String(value);
	const range = /^(-?\d+)\.\.(-?\d+)$/.exec(text);
	if (range) {
		const [lo, hi] = [Number(range[1]), Number(range[2])];
		if (lo === hi) return String(lo);
		if (lo % 10 === 0 && hi === lo + 9 && lo > 0) return `${lo}s`;
		return null;
	}
	const date = /^(\d{1,4})-\d\d(?:-\d\d)?(?:T|$)/.exec(text);
	return date ? String(Number(date[1])) : text;
}

const between = (value: string | number) => { const m = /^(-?\d+)\.\.(-?\d+)$/.exec(String(value)); return m ? `between ${m[1]} and ${m[2]}` : null; };

function split(template: string): Split {
	const c = template.indexOf('{C}');
	if (c !== -1) return { pre: template.slice(0, c).trim(), head: '{C}', post: template.slice(c + 3).trim() };
	const words = template.split(' ');
	if (words.length === 1) return { pre: '', head: template, post: '' };
	if (/^\{P/.test(words[0]) && !LINK.test(words[1])) return { pre: words[0], head: words.slice(1).join(' '), post: '' };
	const link = words.findIndex((w, i) => i > 0 && LINK.test(w));
	if (link === -1) return { pre: '', head: template, post: '' };
	return { pre: '', head: words.slice(0, link).join(' '), post: words.slice(link).join(' ') };
}

function clause(propertyLabel: string, mark: string, range: string | null): string {
	const label = propertyLabel.trim();
	if (range) return `whose ${label} is ${range}`;
	const has = /^has (.+)$/i.exec(label);
	if (has) return `with ${has[1]} ${mark}`;
	if (/\s(?:of|in|at|by|for|on|to|from|with|after)$/i.test(label)) return /^\S+ed\s/i.test(label) ? `${label} ${mark}` : `that are ${label} ${mark}`;
	if (/^part of\s/i.test(label)) return `that are ${label} ${mark}`;
	return /[^su]s$/.test(label) && !/(?:series|species)$/i.test(label) ? `whose ${label} include ${mark}` : `whose ${label} is ${mark}`;
}

export function titleOf({ cls = null, facts = [], size }: Candidate, labels: Labels, data: TitleData = DATA): Title | Error {
	const label = (id: string) => (labels instanceof Map ? labels.get(id) : labels?.[id]);
	for (const f of facts) if (!/^P\d+$/.test(String(f?.property))) return new Error(`not a property: ${f?.property}`);

	let own = facts.filter((f) => !(f.property === 'P31' && f.value === cls));
	if (!cls) {
		const stated = own.find((f) => f.property === 'P31' && isItem(f.value)) ?? own.find((f) => f.property === 'P279' && isItem(f.value));
		if (stated && isItem(stated.value)) { cls = stated.value; own = own.filter((f) => f !== stated); }
		else cls = own.map((f) => data.d[f.property]).find((value) => Boolean(value)) ?? null;
	}
	if (!cls && !own.length) return new Error('a list needs a class or a fact');
	if (cls && !label(cls) && !data.plural[cls]) return new Error(`no label for ${cls}`);
	for (const f of own) if (isItem(f.value) && !label(f.value)) return new Error(`no label for ${f.value}`);

	const classPlural = cls ? data.plural[cls] ?? plural(label(cls)!) : 'things';

	const part = own.length === 1 && own[0].property === 'P361' && isItem(own[0].value) ? label(own[0].value) : null;
	const lastWord = (text: string) => text.trim().split(/\s+/).pop()?.toLowerCase() ?? '';
	if (part && cls && lastWord(part) === lastWord(classPlural) && lastWord(part).endsWith('s')) {
		const name = /^the\s/i.test(part) ? part.replace(/^the\s+/i, '') : part;
		return { title: capital(name), phrase: `the ${size === undefined ? '' : `${size.toLocaleString('en-US')} `}${name}`, natural: true };
	}

	const { the, bare, theWords } = setsOf(data);
	const takesThe = (v: string | number) => isItem(v) && !bare.has(v) && (the.has(v) || THE_NAMES.has(label(v)!) || theWords.has(label(v)!.split(' ').pop()!));
	const values: Value[] = [];
	const mark = (text: string, the: boolean) => { values.push({ text, the }); return `\u0001${values.length - 1}\u0002`; };

	const fill = (template: string, byProperty: Map<string, Fact>, strict = false): Split | null => {
		let ok = true;
		const withArticle = template.replace(/(^|\s)the (\{(P\d+)[^}]*\})/g, (all: string, space: string, slot: string, id: string) => {
			const v = byProperty.get(id)?.value;
			return isItem(v) && (bare.has(v) || /^the\s/i.test(label(v)!)) ? space + slot : all;
		});
		const piece = (text: string) => text.replace(SLOT, (_: string, id: string, form: string | undefined, at: number, whole: string) => {
			if (id === 'C') return classPlural;
			const f = byProperty.get(id);
			if (!f) { ok = false; return ''; }
			const own = takesThe(f.value) && !whole.slice(0, at).endsWith('the ');
			if (!isItem(f.value)) { const text = form ? null : literal(f.value); if (text === null) ok = false; return mark(text ?? '', false); }
			const name = BY_HAND[id]?.trim ? label(f.value)!.replace(BY_HAND[id].trim, '') : label(f.value)!;
			if (form === '.a') { if (strict && !data.form[f.value]) ok = false; return mark(data.form[f.value] ?? name, false); }
			if (form === '.p') return mark(data.plural[f.value] ?? plural(name), false);
			return mark(name, own);
		});
		const { pre, head, post } = split(withArticle);
		const out = { pre: piece(pre), head: head === '{C}' ? classPlural : piece(head), post: piece(post) };
		return ok ? out : null;
	};
	const hand = (key: string) => BY_HAND[key]?.template ?? null;
	const lookup = (key: string) => (BY_HAND[key]?.over ? hand(key) : null) ?? (cls && data.t[`${cls} ${key}`]) ?? data.t[key] ?? hand(key);

	const props = own.map((f) => f.property);
	const distinct = new Set(props).size === props.length;
	let parts: Part[] | null = null;
	if (distinct && own.length > 1 && !props.includes('P31')) {
		const template = lookup([...props].sort((a, b) => byNumber(a, b)).join('+'));
		const filled = template && fill(template, new Map(own.map((f) => [f.property, f])), true);
		if (filled) parts = [filled];
	}

	if (!parts) {
		const fallback = (f: Fact): Tail | Error => {
			const pLabel = label(f.property);
			if (!pLabel) return new Error(`no label for ${f.property}`);
			const text = isItem(f.value) ? label(f.value) : literal(f.value);
			return { tail: clause(pLabel, mark(text ?? '', takesThe(f.value)), text === null ? between(f.value) : null) };
		};
		const filled = own.map((f): Part | null => {
			if (f.property === 'P31' && isItem(f.value)) return { tail: `that are ${mark(plural(label(f.value)!), false)}` };
			const template = lookup(f.property);
			return (template && fill(template, new Map([[f.property, f]]))) || null;
		});
		const noun = cls || filled.some((p) => p?.head && p.head !== classPlural);
		parts = [];
		for (const [i, fact] of own.entries()) {
			const part = filled[i] && (noun || !filled[i].pre) ? filled[i] : fallback(fact);
			if (part instanceof Error) return part;
			parts.push(part);
		}
	}

	const nouns = parts.filter((p) => p.head !== undefined).filter((p) => p.head && p.head !== classPlural);
	const chosen = nouns.find((p) => MARKED.test(p.head)) ?? nouns[0] ?? null;
	let head = chosen ? chosen.head : classPlural;
	const pres: string[] = [], posts: string[] = [], tails: string[] = [];
	for (const p of parts) {
		if (p.tail) { tails.push(p.tail); continue; }
		if (p.pre) pres.push(p.pre);
		if (p !== chosen && p.head && p.head !== classPlural && p.head !== 'people' && !(p.pre && !p.post)) {
			posts.push(`${cls === 'Q5' ? 'who' : 'that'} are ${[p.head, p.post].filter((value) => Boolean(value)).join(' ')}`);
			continue;
		}
		if (p.post) posts.push(cls === 'Q5' ? p.post.replace(/^that\b/, 'who') : p.post);
	}
	const valueOf = (pre: string) => { const m = /^\u0001(\d+)\u0002$/.exec(pre); return m ? values[Number(m[1])] : null; };
	const isYear = (pre: string) => /^\d+s?$/.test(valueOf(pre)?.text ?? '');
	const rank = (pre: string) => (isYear(pre) ? 0 : 1);
	pres.splice(0, pres.length, ...pres.flatMap((pre) => pre.split(' ')));
	pres.sort((a, b) => rank(a) - rank(b));
	if (head === classPlural && cls) {
		const one = (label(cls) ?? classPlural).toLowerCase(), many = classPlural.toLowerCase();
		const v = pres.map((pre) => valueOf(pre)).reverse().find((x) => x && [one, many].some((w) => x.text.toLowerCase() === w || x.text.toLowerCase().endsWith(' ' + w)));
		if (v) { if (!v.text.toLowerCase().endsWith(many)) v.text = plural(v.text); head = ''; }
	}
	const led = (p: string) => /^(?:of|in|from|at|on|for|with)\s/.test(p);
	const rel = (p: string) => /^(?:that|who)\s/.test(p);
	const rest = [posts.filter((p) => !led(p) && !rel(p)).join(' and '), posts.filter((post) => led(post)).join(' '), posts.filter((post) => rel(post)).join(' and '), tails.join(' and ')].filter((value) => Boolean(value)).join(' ');
	const core = [...pres, head, rest].filter((value) => Boolean(value)).join(' ');

	const year = pres.length && isYear(pres[0]) ? `from ${/s$/.test(valueOf(pres[0])!.text) ? 'the ' : ''}${pres[0]}` : null;
	const after = year ? pres.slice(1) : pres;
	const agent = posts.length === 1 && !tails.length && !year ? /^(\S+) by (\u0001\d+\u0002)$/.exec(posts[0]) : null;
	const sentence = agent && (/ed$/.test(agent[1]) || IRREGULAR_PAST[agent[1]])
		? [...after, head, agent[2], IRREGULAR_PAST[agent[1]] ?? agent[1]].filter((value) => Boolean(value)).join(' ')
		: [...after, head, year, rest].filter((value) => Boolean(value)).join(' ');
	const render = (text: string, start = true) => text.replace(MARK, (_: string, i: string, at: number) => {
		const v = values[Number(i)];
		if (at === 0) return start ? v.text : v.text.replace(/^The\s/, '');
		if (v.text === '') return '';
		const name = v.text.replace(/^The\s/, 'the ');
		return v.the && !/^the\s/i.test(name) ? `the ${name}` : name;
	});
	const title = capital(render(core));
	let phrase: string;
	if (typeof size !== 'number' || !Number.isFinite(size)) phrase = `the ${render(sentence, false)}`;
	else if (size === 0) phrase = `no ${render(sentence, false)}`;
	else if (size === 1) phrase = head === classPlural && cls && label(cls) && sentence.includes(classPlural) ? `the one ${render(sentence.replace(classPlural, label(cls)!), false)}` : `the only one of the ${render(sentence, false)}`;
	else if (/^\d/.test(render(sentence, false))) phrase = `the ${render(sentence, false)}, ${size.toLocaleString('en-US')} in all`;
	else phrase = `the ${size.toLocaleString('en-US')} ${render(sentence, false)}`;
	return { title, phrase };
}
