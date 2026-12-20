import * as Arr from 'effect/Array';
import * as Context from 'effect/Context';
import * as Layer from 'effect/Layer';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import * as Str from 'effect/String';
import { isItem, type Cell, type Change, type Column, type Command, type ItemId, type List, type Outcome, type PropertyId, type Question, type Row, type Suggestion, type Table, type Thing, type View, type Zone } from '../contract.ts';
import { membershipText } from '../words.ts';
import { getBit, sizeOf, subset } from './bits.ts';
import type { Reads } from './cache.ts';
import { difference, DOUBT, SURE, tableOf, type Ahead, type Decision, type FullDecision } from './decide.ts';
import { INSTANCE_OF, keyOf, wd, where, type Fact, type ItemFact, type Known } from './facts.ts';
import type { Folded } from './fold.ts';
import type { ListDef, Space } from './space.ts';
import { RATING_PROPS } from './static.ts';
import { WDQS } from './wdqs.ts';
import { STATIC_WEIGHTS } from './weights.ts';
import { pathProperties, type Common, type DetailKind, type Filled, type Hit, type Look, type Path } from './wikidata.ts';
import { factText, keptTitle, lowerFirst, predicateText, titleOf as fallbackTitle, type Name, type TheData } from './words.ts';

/** A list's title and the phrase a sentence uses. `natural` marks the name of a group named for its members. */
export interface Title { readonly title: string; readonly phrase: string; readonly natural?: boolean }
/**
 * The page's way to word a list: its class, its other facts, its size, and the names of every id in them. When it
 * cannot word the list it returns an Err Result; the engine then uses its own wording.
 */
export type TitleOf = (
	list: { readonly cls: string | null; readonly facts: ReadonlyArray<{ readonly property: string; readonly value: string }>; readonly size: number },
	labels: ReadonlyMap<string, string>
) => Result.Result<Title, { readonly message: string }>;

/** The label and description of each thing and property that has been looked up. */
export type Looks = Reads<string, Look>;
export type Offered = Common & { readonly p: PropertyId };

/** What the session has read so far. A View is built from it and changes none of it. */
export interface Loaded {
	readonly looks: Looks;
	/** By column, then by thing. */
	readonly cells: Reads<string, Reads<string, ReadonlyArray<Filled>>>;
	/** The columns a person could add, by list. */
	readonly offered: Reads<string, ReadonlyArray<Offered>>;
	/** The path each typed column stands for, by the named things and what was typed beside them. */
	readonly typed: Reads<string, ReadonlyArray<Path | null>>;
}

/** The page's own wording, when it gave any. */
export interface WordingData { readonly titleOf: TitleOf | null; readonly theData: TheData | null }

export const Wording = Context.Reference<WordingData>('site/lib/engine/view/Wording', {
	defaultValue: () => ({ titleOf: null, theData: null })
});

export const wordingLayer = (
	data: { readonly titleOf?: TitleOf | null | undefined; readonly theData?: TheData | null | undefined }
): Layer.Layer<never> => Layer.succeed(Wording, {
	titleOf: data.titleOf ?? null,
	theData: data.theData ?? null
});

/** What a list's title is worded from. */
interface Titled {
	readonly kept: { readonly label: string } | null;
	readonly facts: ReadonlyArray<Fact>;
	readonly kind: Fact | null;
	readonly size: number;
}
interface ShownRow { readonly id: ItemId; readonly zone: Zone; readonly exception?: 'added' | 'dropped' }
/** A column the table shows: a detail typed beside the named things, `at` its place among them, or an added column. */
type ColumnPath =
	| { readonly key: string; readonly path: Path; readonly from: 'typed'; readonly at: number }
	| { readonly key: string; readonly path: Path; readonly from: 'offered' };
type Natural = ((f: Fact) => number) | null;

const isProperty = (id: string): id is PropertyId => /^P\d+$/u.test(id);

/** Rows a View carries; the rest are counted in `more`. */
const MOST_ROWS = 300;
const SHOWN_LISTS = 6;
const SHOWN_FACTS = 12;

/** A read the table waits for. The session carries it out. */
export type Need =
	| { readonly _tag: 'typed'; readonly key: string; readonly rows: ReadonlyArray<{ readonly id: ItemId; readonly texts: ReadonlyArray<string> }> }
	| { readonly _tag: 'cells'; readonly key: string; readonly path: Path; readonly ids: ReadonlyArray<string> }
	| { readonly _tag: 'offered'; readonly list: string; readonly sample: ReadonlyArray<string>; readonly defining: ReadonlyArray<string> }
	| { readonly _tag: 'looks'; readonly ids: ReadonlyArray<string> };

const propertyUrl = (item: string, property: string) => `https://www.wikidata.org/wiki/${item}#${property}`;

/** A thing or property whose look has not been read goes by its id. */
const namer = (looks: Looks): Name => (id) => {
	const look = looks.get(id);
	if (look === undefined) return id;
	if (look.label !== '') return look.label;
	return isProperty(id) ? 'property' : 'unnamed thing';
};

/** The page's wording of a list, unless it cannot word it. */
function pageTitle(list: Titled, name: Name, titleOf: TitleOf): Title | null {
	const kind = Arr.findFirst(list.facts, (f) => f._tag === 'item' && f.p === INSTANCE_OF).pipe(Option.getOrElse(() => list.kind));
	const others = Arr.filter(list.facts, (f) => f !== kind);
	const facts = Arr.map(others, (f) => Match.value(f).pipe(
		Match.tagsExhaustive({
			item: (item) => ({ property: item.p, value: item.v }),
			year: (year) => ({ property: year.p, value: `${year.lo}..${year.hi}` })
		})
	));
	const labels = new Map<string, string>();
	for (const fact of facts) {
		labels.set(fact.property, name(fact.property));
		if (isItem(fact.value)) labels.set(fact.value, name(fact.value));
	}
	const cls = kind !== null && kind._tag === 'item' ? kind.v : null;
	if (cls !== null) labels.set(cls, name(cls));
	return Result.match(titleOf({ cls, facts, size: list.size }, labels), {
		onFailure: () => null,
		onSuccess: (worded) => worded.title === '' ? null : worded
	});
}

function titled(list: Titled, looks: Looks, titleOf: TitleOf | null): Title {
	const name = namer(looks);
	if (list.kept !== null) {
		const title = keptTitle(list.kept.label);
		return { title, phrase: `the ${list.size.toLocaleString('en-US')} ${lowerFirst(title)}` };
	}
	const worded = titleOf === null ? null : pageTitle(list, name, titleOf);
	return worded ?? fallbackTitle(list, name);
}

/**
 * The facts every named thing has, in plain words, the most natural first: the narrowest kind, then the conditions
 * Wikipedia's lists and categories use most (director, award, genre), with technical ones (aspect ratio, color) last.
 * natural(f) is the prior's cost of a fact when the space is built; before that, the property weights decide.
 */
function sharedFacts(shared: ReadonlyArray<Fact>, single: ReadonlyMap<Fact, number>, looks: Looks, natural: Natural = null, theData: TheData | null = null): View['shared'] {
	return Arr.map(shownShared(shared, single, looks, natural, theData), ({ fact, label }) => {
		const size = single.get(fact);
		return { label, count: size !== undefined && Number.isFinite(size) ? size : -1, kind: fact._tag === 'item' && fact.p === INSTANCE_OF };
	});
}

/**
 * Every id the shared facts of a View name: those of the facts it shows, and every kind the things share, since a kind
 * found in nature changes a wording. Which facts are shown depends on their wording, so this can change as looks arrive.
 */
function sharedIds(shared: ReadonlyArray<Fact>, single: ReadonlyMap<Fact, number>, looks: Looks, natural: Natural = null, theData: TheData | null = null): Array<string> {
	const kinds = Arr.map(Arr.filter(shared, (f): f is ItemFact => f._tag === 'item' && f.p === INSTANCE_OF), (f) => f.v);
	const shown = Arr.flatMap(shownShared(shared, single, looks, natural, theData), ({ fact }) => Match.value(fact).pipe(
		Match.tagsExhaustive({
			item: (item) => [item.p, item.v],
			year: (year) => [year.p]
		})
	));
	return [...shown, ...kinds];
}

/** The shared facts a View shows, each with its wording: one for each wording, SHOWN_FACTS at most. */
function shownShared(shared: ReadonlyArray<Fact>, single: ReadonlyMap<Fact, number>, looks: Looks, natural: Natural, theData: TheData | null): Array<{ fact: Fact; label: string }> {
	const name = namer(looks);
	// Wikidata has one property for "discoverer or inventor". Things found in nature were discovered; for anything
	// else both words stay, since the page cannot tell an invention from a discovery.
	const found = Arr.some(shared, (f) => f._tag === 'item' && f.p === INSTANCE_OF && FOUND_IN_NATURE.test(name(f.v)));
	const reword = (label: string) => (found ? Str.replace(label, /^were discovered or invented by /u, 'were discovered by ') : label);
	const worded = Arr.map(sharedOrder(shared, single, natural), (fact) => ({ fact, label: reword(predicateText(fact, name, theData)) }));
	const seen = new Set<string>();
	const firsts = Arr.filter(worded, ({ label }) => {
		if (seen.has(label)) return false;
		seen.add(label);
		return true;
	});
	return firsts.slice(0, SHOWN_FACTS);
}

const FOUND_IN_NATURE = /\b(moons?|planets?|asteroids?|comets?|stars?|galax|nebula|satellites?|elements?|minerals?|species|taxon|taxa|exoplanets?|volcano|lakes?|rivers?|mountains?|islands?)\b/iu;

/* Classes that say what kind of record a thing is rather than what it is: "taxon" fits every animal and plant, so it
	 never leads the sentence. Properties whose wording is too technical to lead go after the rest. */
const RECORD_KINDS = new Set(['Q16521']);
const LAST_PROPERTIES = new Set(['P1552', 'P2061', 'P462', 'P2047', 'P2048', 'P2049', 'P2067']);

function sharedOrder(shared: ReadonlyArray<Fact>, single: ReadonlyMap<Fact, number>, natural: Natural = null): Array<Fact> {
	const size = (f: Fact) => single.get(f) ?? Infinity;
	const allKinds = Arr.filter(shared, (f): f is ItemFact => f._tag === 'item' && f.p === INSTANCE_OF).sort((a, b) => size(a) - size(b));
	const kinds = [...Arr.filter(allKinds, (f) => !RECORD_KINDS.has(f.v)), ...Arr.filter(allKinds, (f) => RECORD_KINDS.has(f.v))];
	const base = natural ?? ((f: Fact) => -Math.log2((STATIC_WEIGHTS[f.p] ?? 0) + 1));
	const cost = (f: Fact) => base(f) + 0.5 * Math.log2(Number.isFinite(size(f)) ? Math.max(2, size(f)) : 2 ** 30);
	const conditions = Arr.filter(shared, (f): f is ItemFact => f._tag === 'item' && f.p !== INSTANCE_OF).sort((a, b) => cost(a) - cost(b) || size(a) - size(b));
	const lead = Arr.filter(kinds, (f) => !RECORD_KINDS.has(f.v)).slice(0, 1);
	const plain = Arr.filter(conditions, (f) => !LAST_PROPERTIES.has(f.p));
	const last = Arr.filter(conditions, (f) => LAST_PROPERTIES.has(f.p));
	return [...lead, ...plain, ...Arr.filter(kinds, (f) => !lead.includes(f)), ...last];
}

function rowsOf(space: Space, folded: Folded, state: Decision) {
	const { answers } = folded.evidence;
	const guess = space.lists[state.guess];
	const fame = (id: string) => space.fame.get(id) ?? 0;
	const chanceOf = (id: ItemId) => {
		const at = space.at.get(id);
		return at === undefined ? 0 : state.belief.chance[at] ?? 0;
	};
	const yours = Arr.map(space.named, (id): ShownRow => ({ id, zone: 'yours' }));
	for (const [id, a] of answers) {
		if (a.value !== 'yes' || space.named.includes(id)) continue;
		const at = space.at.get(id);
		const member = guess === undefined ? undefined : at === undefined ? state.extra.get(id)?.get(guess.key) : getBit(guess.set, at) === 1;
		yours.push(member === false ? { id, zone: 'yours', exception: 'added' } : { id, zone: 'yours' });
	}
	const sure: Array<ShownRow> = [];
	const doubt: Array<ShownRow> = [];
	const dropped: Array<ShownRow> = [];
	for (const [i, id] of space.index.entries()) {
		if (space.named.includes(id)) continue;
		const a = answers.get(id);
		if (a?.how === 'drop') {
			dropped.push({ id, zone: 'out', exception: 'dropped' });
			continue;
		}
		if (a !== undefined && a.value !== 'unsure') continue;
		const chance = state.belief.chance[i] ?? 0;
		if (chance >= SURE) sure.push({ id, zone: 'sure' });
		else if (chance >= DOUBT) doubt.push({ id, zone: 'doubt' });
	}
	for (const [id, a] of answers) if (a.how === 'drop' && !space.at.has(id)) dropped.push({ id, zone: 'out', exception: 'dropped' });
	sure.sort((a, b) => fame(b.id) - fame(a.id) || (a.id < b.id ? -1 : 1));
	doubt.sort((a, b) => chanceOf(b.id) - chanceOf(a.id) || fame(b.id) - fame(a.id));
	const all = [...yours, ...sure, ...doubt];
	const shown = all.slice(0, Math.max(MOST_ROWS, yours.length));
	return { shown: [...shown, ...dropped], more: all.length - shown.length, chanceOf };
}

function columnsOf(folded: Folded, loaded: Loaded): Array<ColumnPath> {
	const typed = loaded.typed.get(typedKey(folded)) ?? [];
	const columns: Array<ColumnPath> = [];
	for (const [at, path] of typed.entries()) if (path !== null) columns.push({ key: `typed:${at}`, path, from: 'typed', at });
	for (const p of folded.columns) columns.push({ key: p, path: { _tag: 'out', p }, from: 'offered' });
	return columns;
}

/**
 * One key for the named things and what was typed beside each. Every text carries its length, and an id holds no
 * `|` or space, so two different sets of names and texts never share a key.
 */
const typedKey = (folded: Folded) => Arr.join(Arr.map(folded.named, (id) => id + Arr.join(Arr.map(folded.cellsOf.get(id) ?? [], (text) => `|${text.length}:${text}`), '')), ' ');
const pathKey = (path: Path) => `${path._tag}:${Arr.join(pathProperties(path), '/')}`;

const YEAR_WORDS: Partial<Record<string, string>> = { P577: 'Release year', P569: 'Birth year', P570: 'Death year', P571: 'Year founded', P580: 'Start year', P582: 'End year', P585: 'Year', P1191: 'First performed', P575: 'Year discovered', P729: 'Year in service' };
const BOOKISH = /\b(book|novel|literary|literature|written|poem|play|story|text|publication)\b/iu;

function headerOf(column: ColumnPath, looks: Looks, kindLabel = ''): Column {
	const name = namer(looks);
	return Match.value(column.path).pipe(
		Match.tagsExhaustive({
			in: ({ p }): Column => {
				const wikidata = `is ${name(p)} of`;
				return { key: column.key, label: Str.capitalize(wikidata), note: wikidata, from: column.from };
			},
			out2: ({ p, q }): Column => {
				const wikidata = `${name(p)}, then ${name(q)}`;
				return { key: column.key, label: Str.capitalize(wikidata), note: wikidata, from: column.from };
			},
			out: ({ p }): Column => {
				const wikidata = name(p);
				return { key: column.key, label: Str.capitalize(wikidata), note: wikidata, ...(isProperty(p) ? { property: p } : {}), from: column.from };
			},
			year: ({ p }): Column => {
				const wikidata = name(p);
				const label = p === 'P577' && BOOKISH.test(kindLabel) ? 'Publication year' : YEAR_WORDS[p] ?? 'Year';
				return { key: column.key, label, note: wikidata, ...(isProperty(p) ? { property: p } : {}), from: column.from };
			}
		})
	);
}

function cellOf(column: ColumnPath, id: string, typedText: string | undefined, loaded: Loaded): Cell {
	const values = loaded.cells.get(pathKey(column.path))?.get(id) ?? [];
	const name = namer(loaded.looks);
	if (Arr.isReadonlyArrayNonEmpty(values)) {
		const years = Arr.filter(values, (v) => !v.item && /^-?\d+$/u.test(v.value)).sort((a, b) => Number(a.value) - Number(b.value));
		const [head, ...rest] = values;
		const chosen: Arr.NonEmptyReadonlyArray<Filled> = Arr.isArrayNonEmpty(years) ? [years[0]] : column.from === 'typed' ? [head] : [head, ...rest.slice(0, 2)];
		const shown = Arr.headNonEmpty(chosen);
		return { text: Arr.join(Arr.map(chosen, (v) => (v.item ? name(v.value) : v.value)), ', '), url: propertyUrl(shown.holder, shown.property), source: 'Wikidata' };
	}
	if (typedText !== undefined && typedText !== '') return { text: typedText, source: 'You' };
	return { text: '', source: 'Wikidata' };
}

/** A SPARQL clause that binds `?value{n}` to the English label of `x`, else its label for every language, else its id. */
const named = (x: string, n: number) => `OPTIONAL { ${x} rdfs:label ?en${n} . FILTER(LANG(?en${n}) = "en") } OPTIONAL { ${x} rdfs:label ?mul${n} . FILTER(LANG(?mul${n}) = "mul") } BIND(COALESCE(?en${n}, ?mul${n}, STRAFTER(STR(${x}), "/entity/")) AS ?value${n})`;

/** The SPARQL that steps from `x` along a column's path to `v`. */
function hop(path: Path, x: string, v: string): string {
	return Match.value(path).pipe(
		Match.tagsExhaustive({
			in: ({ p }) => `${v} wdt:${p} ${x} .`,
			out2: ({ p, q }) => `${x} wdt:${p}/wdt:${q} ${v} .`,
			year: ({ p }) => `${x} wdt:${p} ${v}date . BIND(YEAR(${v}date) AS ${v})`,
			out: ({ p }) => `${x} wdt:${p} ${v} .`
		})
	);
}

function queryOf(space: Space, folded: Folded, state: Decision, columns: ReadonlyArray<ColumnPath>, title: string, looks: Looks): View['query'] {
	const list = space.lists[state.guess];
	if (list === undefined) return null;
	const { answers } = folded.evidence;
	const mine = [...space.named, ...Arr.map(Arr.filter(answers, ([, a]) => a.value === 'yes'), ([id]) => id)];
	const removed = Arr.map(Arr.filter(answers, ([, a]) => a.value === 'no'), ([id]) => id);
	const taken = new Set(['item', 'name', ...Arr.map(list.facts, (f) => `d${f.p}`)]);
	for (let i = 1; i <= columns.length + 1; i++) {
		for (const variable of [`en${i}`, `mul${i}`, `value${i}`, `value${i}date`, `thing${i}`]) taken.add(variable);
	}
	const varName = (text: string) => {
		const cleaned = Str.replaceAll(Str.replaceAll(Str.normalize('NFKD')(text), /[^A-Za-z0-9]+/gu, '_'), /^_+|_+$/gu, '');
		let v = cleaned === '' ? 'column' : cleaned;
		if (/^\d/u.test(v)) v = 'c' + v;
		while (taken.has(v)) v += '_';
		taken.add(v);
		return v;
	};
	const pattern = list.memberIds === undefined
		? where(list.facts, '?item')
		: `VALUES ?item { ${wd(Arr.filter(space.index, (_, i) => getBit(list.set, i) === 1))} }`;
	const cols = Arr.map(columns, (c, j) => ({ c, j: j + 2, name: varName(headerOf(c, looks).label) }));
	const selected = Arr.map(cols, ({ c, j, name }) => Match.value(c.path).pipe(
		Match.tagsExhaustive({
			year: () => `(MIN(?value${j}) AS ?${name})`,
			out: () => `(GROUP_CONCAT(DISTINCT ?value${j}; separator=", ") AS ?${name})`,
			in: () => `(GROUP_CONCAT(DISTINCT ?value${j}; separator=", ") AS ?${name})`,
			out2: () => `(GROUP_CONCAT(DISTINCT ?value${j}; separator=", ") AS ?${name})`
		})
	));
	const sparql = Arr.join([
		'PREFIX wd: <http://www.wikidata.org/entity/>', 'PREFIX wdt: <http://www.wikidata.org/prop/direct/>', 'PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>',
		`# ${title}`,
		`SELECT ?item (SAMPLE(?value1) AS ?name) ${Arr.join(selected, ' ')} WHERE {`,
		`  { ${pattern} }`,
		`  UNION { VALUES ?item { ${wd(mine)} } }`,
		...(removed.length > 0 ? [`  FILTER(?item NOT IN (${Arr.join(Arr.map(removed, (id) => 'wd:' + id), ', ')}))`] : []),
		`  ${named('?item', 1)}`,
		...Arr.map(cols, ({ c, j }) => Match.value(c.path).pipe(
			Match.tagsExhaustive({
				year: () => `  OPTIONAL { ${hop(c.path, '?item', `?value${j}`)} }`,
				out: () => `  OPTIONAL { ${hop(c.path, '?item', `?thing${j}`)} ${named(`?thing${j}`, j)} }`,
				in: () => `  OPTIONAL { ${hop(c.path, '?item', `?thing${j}`)} ${named(`?thing${j}`, j)} }`,
				out2: () => `  OPTIONAL { ${hop(c.path, '?item', `?thing${j}`)} ${named(`?thing${j}`, j)} }`
			})
		)),
		'}',
		'GROUP BY ?item',
		'LIMIT 100000',
	], '\n');
	return { sparql, url: `${WDQS}/#` + encodeURIComponent(sparql) };
}

/** A list the View shows, with the chance of its class. */
interface Shown { readonly list: ListDef; readonly chance: number }

function view(space: Space, folded: Folded, state: FullDecision, previous: Decision | null, last: Command | undefined, loaded: Loaded, wording: WordingData, slow: string): View {
	const { looks } = loaded;
	const name = namer(looks);
	const nameOf = (list: Titled): Title => titled(list, looks, wording.titleOf);
	const thingOf = (id: ItemId): Thing => ({ id, label: name(id), description: looks.get(id)?.description ?? '' });
	const { belief, classes } = state;

	const shownClasses = classes.slice(0, SHOWN_LISTS);
	if (state.guess >= 0 && !Arr.some(shownClasses, (c) => c.lead === state.guess)) shownClasses.unshift({ lead: state.guess, members: [state.guess], mass: state.guessMass });
	const shownLists = Arr.flatMap(shownClasses, (c): Array<Shown> => {
		const list = space.lists[c.lead];
		return list === undefined ? [] : [{ list, chance: c.lead === state.guess ? state.guessMass : c.mass }];
	});
	const lists = Arr.map(shownLists, ({ list: l, chance }): List => {
		const inside = Arr.map(Arr.filter(shownLists, (d) => d.list !== l && subsetOf(l, d.list)), (d) => d.list.key);
		const shelf = l.category;
		const source = shelf === undefined
			? (l.kept !== null && l.kept.url !== null && l.kept.url !== '' ? { label: keptTitle(l.kept.label), url: l.kept.url } : null)
			: { label: keptTitle(shelf.title), url: shelf.url, size: shelf.size };
		return { key: l.key, title: nameOf(l).title, size: l.size, loaded: l.loaded ? l.size : sizeOf(l.set), chance, inside, ...(source === null ? {} : { source }) };
	});
	const guess = space.lists[state.guess];
	const guessTitle = guess === undefined ? undefined : nameOf(guess);

	const partial = space.gaps.length > 0 ? 'list' : Arr.some([...state.extra.values()], (known) => known.size < space.lists.length) ? 'membership' : undefined;
	const outcome = (o: Ahead): Outcome => {
		const g = space.lists[o.guessIndex];
		return { guess: o.guess, guessTitle: g === undefined ? '' : nameOf(g).title, guessSize: g?.size ?? 0, chance: o.chance, rowsIn: o.rowsIn, rowsOut: o.rowsOut, done: o.done };
	};
	const outcomesOf = (outcomes: Readonly<Record<'yes' | 'no' | 'unsure', Ahead>>) => ({ yes: outcome(outcomes.yes), no: outcome(outcomes.no), unsure: outcome(outcomes.unsure) });
	let question: Question | null = null;
	if (state.question !== null && state.outcomes !== null) {
		const outcomes = outcomesOf(state.outcomes);
		question = Match.value(state.question).pipe(
			Match.tagsExhaustive({
				thing: ({ id }): Question => {
					const at = space.at.get(id);
					const on = at === undefined ? [] : Arr.map(Arr.filter(shownLists, ({ list }) => getBit(list.set, at) === 1), ({ list }) => list.key);
					const why = membershipText(name(id), lists, on, partial !== undefined);
					return { _tag: 'thing', thing: thingOf(id), why, on, outcomes };
				},
				rule: ({ key }): Question | null => Option.match(Arr.findFirst(space.lists, (x) => x.key === key), {
					onNone: () => null,
					onSome: (asked) => {
						const t = nameOf(asked);
						const text = asked === guess ? `Is your list “${t.title}”?` : `Could it be “${t.title}” instead?`;
						return { _tag: 'rule', list: asked.key, text, outcomes };
					}
				})
			})
		);
	} else if (state.phase === 'guessed' && guess !== undefined && folded.evidence.picked !== guess.key) {
		const text = folded.evidence.picked === null ? 'Is this your whole list?' : 'I couldn’t find the list you chose. Is this one right?';
		question = { _tag: 'closing', list: guess.key, text };
	}

	const { shown, more, chanceOf } = rowsOf(space, folded, state);
	const columns = columnsOf(folded, loaded);
	const typedText = (id: ItemId, column: ColumnPath) => (column.from === 'typed' ? folded.cellsOf.get(id)?.[column.at] : undefined);
	const rows = Arr.map(shown, (r): Row => {
		const { id } = r;
		return {
			...thingOf(id), chance: r.zone === 'yours' ? 1 : r.zone === 'out' ? 0 : chanceOf(id), zone: r.zone, ...(r.exception === undefined ? {} : { exception: r.exception }),
			cells: Arr.map(columns, (c) => cellOf(c, id, typedText(id, c), loaded)),
		};
	});
	const kindLabel = guess?.kind?._tag === 'item' ? name(guess.kind.v) : 'thing';
	const offerable = (guess === undefined ? undefined : loaded.offered.get(guess.key)) ?? [];
	const unshown = Arr.filter(offerable, (x) => !folded.columns.includes(x.p) && !Arr.some(columns, (c) => c.path.p === x.p) && (looks.get(x.p)?.label ?? '') !== '' && name(x.p) !== x.p);
	const offered = Arr.map(unshown, (x): Column => ({ key: x.p, label: Str.capitalize(name(x.p)), note: name(x.p), property: x.p, from: 'offered', searchOnly: RATING_PROPS.includes(x.p) }));
	const table: Table = { columns: [{ key: 'name', label: Str.capitalize(kindLabel), from: 'name' }, ...Arr.map(columns, (c) => headerOf(c, looks, kindLabel))], rows, offered, more };

	let change: Change | null = null;
	if (previous !== null && last !== undefined && (last._tag === 'pick' ? last.list === guess?.key : ['answer', 'rule', 'missing', 'drop'].includes(last._tag))) {
		const was = tableOf(space, { ...folded, evidence: previous.evidence }, previous.belief);
		const { joined, left } = difference(space, was, state.table);
		const cause = last._tag === 'missing' ? ` after you added ${name(last.id)}` : last._tag === 'drop' ? ` after you removed ${name(last.id)}` : '';
		const wasGuess = space.lists[previous.guess];
		const move = guess === undefined || guessTitle === undefined ? 'I couldn’t find a list that fits your answers'
			: last._tag === 'pick' ? `Your list is now ${guessTitle.phrase}`
				: wasGuess?.key === guess.key ? 'My guess stayed the same' : `My guess changed to ${guessTitle.phrase}`;
		const rowsText = joined.length > 0 && left.length > 0 ? `${joined.length} ${joined.length === 1 ? 'row' : 'rows'} joined the table and ${left.length} left`
			: joined.length > 0 ? `${joined.length} ${joined.length === 1 ? 'row' : 'rows'} joined the table`
				: left.length > 0 ? `${left.length} ${left.length === 1 ? 'row' : 'rows'} left the table` : '';
		change = { text: `${move}${cause}${rowsText !== '' && last._tag !== 'pick' ? `, and ${rowsText}` : ''}.`, joined, left };
	}

	const phase = state.phase;
	const unmatched = guess?.category?.unmatched;
	const sample = Arr.findFirst(lists, (list) => list.key === guess?.key).pipe(Option.filter((list) => list.loaded < list.size));
	const limit: View['status']['limit'] = phase === 'nothing' ? undefined
		: unmatched !== undefined && unmatched !== 0 ? { _tag: 'unmatched', articles: unmatched }
			: Option.isSome(sample) ? { _tag: 'sample', loaded: sample.value.loaded, total: sample.value.size } : undefined;
	const note = phase === 'asking' ? (guessTitle === undefined ? 'I have a question about your list.' : `My guess is ${guessTitle.phrase}.`)
		: phase === 'guessed' ? `I think your list is ${guessTitle?.phrase ?? 'this one'}.`
			: space.named.length > 2 || folded.evidence.answers.size > 0
				? 'I can’t find a list that fits your answers. Name one more thing on your list, or change an answer.'
				: `I can’t find a list with both ${Arr.join(Arr.map(space.named, (id) => name(id)), ' and ')} on it. Name a third thing on your list, or remove one that doesn’t belong.`;
	return {
		status: {
			phase, note, ...(slow === '' ? {} : { slow }), ...(partial === undefined ? {} : { partial }), ...(limit === undefined ? {} : { limit }),
			...(space.gaps.length > 0 ? { gaps: [...new Set(Arr.map(space.gaps, (gap) => gap.what))].sort() } : {})
		},
		named: Arr.map(folded.named, (id) => thingOf(id)),
		shared: sharedFacts(space.shared, space.single, looks, space.natural ?? null, wording.theData),
		lists,
		other: belief.other,
		guess: phase === 'nothing' ? null : guess?.key ?? null,
		question,
		table,
		change,
		query: phase === 'nothing' ? null : queryOf(space, folded, state, columns, guessTitle?.title ?? '', looks),
	};
}

/** Whether every member of `a` is in `b`, for two different lists. */
const subsetOf = (a: ListDef, b: ListDef) => a !== b && a.size <= b.size && subset(a.set, b.set);

function idsWanted(space: Space, folded: Folded, state: FullDecision, previous: Decision | null, loaded: Loaded, wording: WordingData): Array<string> {
	const ids = new Set<string>(folded.named);
	const { shown } = rowsOf(space, folded, state);
	for (const r of shown) ids.add(r.id);
	for (const column of columnsOf(folded, loaded)) {
		for (const p of pathProperties(column.path)) ids.add(p);
		const have = loaded.cells.get(pathKey(column.path));
		const values = have === undefined ? [] : Arr.flatMap(shown, (r) => have.get(r.id) ?? []);
		for (const v of values) if (v.item) ids.add(v.value);
	}
	for (const c of state.classes.slice(0, SHOWN_LISTS + 1)) {
		const l = space.lists[c.lead];
		if (l === undefined) continue;
		for (const f of l.facts) {
			ids.add(f.p);
			if (f._tag === 'item') ids.add(f.v);
		}
		if (l.kind?._tag === 'item') ids.add(l.kind.v);
	}
	const before = previous === null ? undefined : space.lists[previous.guess];
	for (const f of before?.facts ?? []) {
		ids.add(f.p);
		if (f._tag === 'item') ids.add(f.v);
	}
	if (state.question?._tag === 'thing') ids.add(state.question.id);
	for (const id of sharedIds(space.shared, space.single, loaded.looks, space.natural ?? null, wording.theData)) ids.add(id);
	for (const p of folded.columns) ids.add(p);
	const guess = space.lists[state.guess];
	for (const x of (guess === undefined ? undefined : loaded.offered.get(guess.key)) ?? []) ids.add(x.p);
	return [...ids];
}

/** The looks still to read for ids a View names. None when all are read. */
const unread = (ids: ReadonlyArray<string>, looks: Looks): Array<Extract<Need, { _tag: 'looks' }>> => {
	const nameless = Arr.filter(ids, (id) => id !== '' && looks.get(id) === undefined);
	return nameless.length > 0 ? [{ _tag: 'looks', ids: nameless }] : [];
};

/**
 * The reads a whole View still waits for, in the order to start them: the paths of typed columns, the cells of every
 * shown row, the columns a person could add, and the looks of everything the View names. None when nothing is missing.
 */
function needs(space: Space, folded: Folded, state: FullDecision, previous: Decision | null, loaded: Loaded, wording: WordingData): Array<Need> {
	const out: Array<Need> = [];
	const key = typedKey(folded);
	const typedRows = Arr.flatMap(folded.named, (id) => {
		const texts = folded.cellsOf.get(id) ?? [];
		return texts.length > 0 ? [{ id, texts }] : [];
	});
	if (typedRows.length > 0 && loaded.typed.get(key) === undefined) out.push({ _tag: 'typed', key, rows: typedRows });
	const { shown } = rowsOf(space, folded, state);
	const ids = Arr.map(shown, (r) => r.id);
	for (const column of columnsOf(folded, loaded)) {
		const have = loaded.cells.get(pathKey(column.path));
		const missing = Arr.filter(ids, (id) => have?.get(id) === undefined);
		if (missing.length > 0) out.push({ _tag: 'cells', key: pathKey(column.path), path: column.path, ids: missing });
	}
	const guess = space.lists[state.guess];
	if (guess !== undefined && loaded.offered.get(guess.key) === undefined) out.push({ _tag: 'offered', list: guess.key, sample: sampleOf(space, guess), defining: Arr.map(guess.facts, (f) => f.p) });
	return [...out, ...unread(idsWanted(space, folded, state, previous, loaded, wording), loaded.looks)];
}

/**
 * The things a list's offered columns are read from: the named things, then the list's best-known members. They are
 * chosen from the list alone, so a list is offered the same columns whatever was answered before it was first guessed.
 */
function sampleOf(space: Space, list: ListDef): Array<string> {
	const fame = (id: string) => space.fame.get(id) ?? 0;
	const members = Arr.filter(space.index, (id, i) => getBit(list.set, i) === 1 && !space.named.includes(id)).sort((a, b) => fame(b) - fame(a) || (a < b ? -1 : 1));
	return [...space.named, ...members].slice(0, 15);
}

/** The place each kind of detail takes when the kinds take turns. */
const TURN: Readonly<Record<DetailKind, number>> = { item: 0, date: 1, amount: 2 };

/**
 * The properties most of a sample of the list's things have, without the ones that define the list, in the order to
 * offer them. What more of the things have comes first. Among equals the kinds of detail take turns, a thing, a date,
 * an amount, and within a kind the property Wikidata made first comes first. Wikidata made its plainest properties
 * first, but its first things before its first dates and those before its first amounts, so age alone would offer
 * the plainest amounts (population, mass) after many less plain things.
 */
function offeredFrom(common: ReadonlyArray<Readonly<Common>>, need: { readonly sample: ReadonlyArray<string>; readonly defining: ReadonlyArray<string> }): Array<Offered> {
	const defining = new Set(need.defining);
	const age = (x: Common) => Number(Str.slice(x.p, 1));
	const oldestFirst = Arr.filter(common, (x): x is Offered => isProperty(x.p) && x.n >= Math.max(2, need.sample.length * 0.6) && !defining.has(x.p) && x.p !== INSTANCE_OF).sort((a, b) => b.n - a.n || age(a) - age(b));
	const ranked = Arr.map(oldestFirst, (offered, i) => ({ offered, round: Arr.filter(oldestFirst.slice(0, i), (y) => y.n === offered.n && y.kind === offered.kind).length }));
	ranked.sort((a, b) => b.offered.n - a.offered.n || a.round - b.round || TURN[a.offered.kind] - TURN[b.offered.kind]);
	return Arr.map(ranked, ({ offered }) => offered);
}

/** The facts every one of these things has. */
function commonFacts(things: ReadonlyArray<Known>): Array<ItemFact> {
	const common: Array<ItemFact> = [];
	for (const [p, values] of things[0]?.items ?? []) for (const v of values) if (Arr.every(things, (k) => k.items.get(p)?.has(v) === true)) common.push({ _tag: 'item', p, t: p, v });
	return common;
}

/**
 * Suggestions for a name being typed, in the order they were found, those that share a fact with the named things
 * first. Each says up to three of the facts it shares.
 */
function suggestions(hits: ReadonlyArray<Readonly<Hit>>, things: ReadonlyMap<string, Known>, common: ReadonlyArray<ItemFact>, looks: Looks): Array<Suggestion> {
	const name = namer(looks);
	const ranked = Arr.map(hits, (hit, rank) => {
		const thing = things.get(hit.id);
		const shared = Arr.filter(common, (f) => thing?.items.get(f.p)?.has(f.v) === true)
			.sort((a, b) => Number(a.p === INSTANCE_OF) - Number(b.p === INSTANCE_OF) || (STATIC_WEIGHTS[b.p] ?? 0) - (STATIC_WEIGHTS[a.p] ?? 0))
			.slice(0, 3);
		return { suggestion: { ...hit, shared: Arr.map(shared, (f) => factText(f, name)) }, rank };
	});
	ranked.sort((a, b) => Math.min(b.suggestion.shared.length, 1) - Math.min(a.suggestion.shared.length, 1) || a.rank - b.rank);
	return Arr.map(ranked, ({ suggestion }) => suggestion);
}

function provisionalLists(early: ReadonlyArray<Titled & { readonly key: string }>, looks: Looks, titleOf: TitleOf | null): Array<List> {
	return Arr.map(early, (l) => ({ key: l.key, title: titled(l, looks, titleOf).title, size: l.size, loaded: 0, chance: 0, inside: [] }));
}

function likelyThings(space: Space, state: Decision): Array<string> {
	const out: Array<string> = [];
	for (const [i, id] of space.index.entries()) if ((state.belief.chance[i] ?? 0) >= 0.001) out.push(id);
	return out.sort((a, b) => (space.fame.get(b) ?? 0) - (space.fame.get(a) ?? 0)).slice(0, 1500);
}

export const present = { likelyThings, view, sharedFacts, sharedIds, idsWanted, unread, needs, offeredFrom, commonFacts, suggestions, rowsOf, provisionalLists };
export { keyOf };
