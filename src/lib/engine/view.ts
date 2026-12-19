import { getBit } from './bits.ts';
import { INSTANCE_OF, keyOf, wd } from './facts.ts';
import { difference, DOUBT, SURE, tableOf } from './decide.ts';
import { factText, keptTitle, lowerFirst, predicateText, titleOf as fallbackTitle } from './words.ts';
import { STATIC_WEIGHTS } from './weights.ts';
import { RATING_PROPS } from './static.ts';
import type { Cell, Change, Column, Command, ItemId, List, Outcome, PropertyId, Question, Row, Suggestion, Table, Thing, View, Zone } from '../contract.ts';
import type { Choice } from './ask.ts';
import type { ListClass } from './belief.ts';
import type { Bits } from './bits.ts';
import type { Reads } from './cache.ts';
import type { Ahead, Decision, FullDecision } from './decide.ts';
import type { Fact, ItemFact, Known } from './facts.ts';
import type { Folded } from './fold.ts';
import type { ListDef, ProvisionalList, Space } from './space.ts';
import type { Common, DetailKind, Filled, Hit, Look, Path } from './wikidata.ts';
import type { Name, TheData } from './words.ts';

/** A list's title and the phrase a sentence uses. `natural` marks the name of a group named for its members. */
export interface Title { title: string; phrase: string; natural?: boolean }
/**
 * The page's way to word a list: its class, its other facts, its size, and the names of every id in them. When it
 * cannot word the list it returns an Error, which has no title, or throws; the engine then uses its own wording.
 */
export type TitleOf = (list: { cls: string | null; facts: { property: string; value: string }[]; size: number }, labels: Map<string, string>) => Title | (Error & { title?: undefined });

/** The label, description and picture of each thing and property that has been looked up. */
export type Looks = Reads<string, Look>;
export type Offered = Common & { p: PropertyId };

/** What the session has read so far. A View is built from it and changes none of it. */
export interface Loaded {
	looks: Looks;
	/** By column, then by thing. */
	cells: Reads<string, Reads<string, Filled[]>>;
	/** The columns a person could add, by list. */
	offered: Reads<string, Offered[]>;
	/** The path each typed column stands for, by the named things and what was typed beside them. */
	typed: Reads<string, (Path | null)[]>;
}

/** The page's own wording, when it gave any. */
export interface Wording { titleOf: TitleOf | null; theData: TheData | null }

type Titled = Pick<ListDef, 'kept' | 'facts' | 'kind' | 'size'>;
interface ShownRow { id: string; zone: Zone; exception?: 'added' | 'dropped' }
interface ColumnPath { key: string; path: Path; from: 'typed' | 'offered' }
type Natural = ((f: Fact) => number) | null;
type RuleChoice = Extract<Choice, { kind: 'rule' }>;

const MOST_ROWS = 300; // rows a View carries; the rest are counted in `more`
const SHOWN_LISTS = 6;
const SHOWN_FACTS = 12;

/** A read the table waits for. The session carries it out. */
export type Need =
	| { t: 'typed'; key: string; rows: { id: ItemId; texts: string[] }[] }
	| { t: 'cells'; key: string; path: Path; ids: string[] }
	| { t: 'offered'; list: string; sample: string[]; defining: string[] }
	| { t: 'looks'; ids: string[] };

const tenths = (p: number) => Math.round(p * 10);
const statementUrl = (item: string, property: string) => `https://www.wikidata.org/wiki/${item}#${property}`;

/** A thing or property whose look has not been read goes by its id. */
const namer = (looks: Looks): Name => (id) => (looks.get(id) ? looks.get(id)!.label || (/^P\d+$/.test(id) ? 'property' : 'unnamed thing') : id);

const takesCategoryName = (list: Pick<ListDef, 'kept' | 'facts'>) => !!list.kept && (!list.kept.narrowed || list.facts.some((f) => !(f.kind === 'item' && f.p === INSTANCE_OF)));

function titled(list: Titled, looks: Looks, titleOf: TitleOf | null): Title {
	const name = namer(looks);
	if (takesCategoryName(list)) {
		const title = keptTitle(list.kept!.label);
		return { title, phrase: `the ${list.size.toLocaleString('en-US')} ${lowerFirst(title)}` };
	}
	if (titleOf) {
		const kind = list.facts.find((f) => f.kind === 'item' && f.p === INSTANCE_OF) ?? list.kind;
		const facts = list.facts.filter((f) => f !== kind).map((f) => (f.kind === 'item' ? { property: f.p, value: f.v } : { property: f.p, value: `${f.lo}..${f.hi}` }));
		const labels = new Map<string, string>();
		for (const f of facts) { labels.set(f.property, name(f.property)); if (/^Q\d+$/.test(String(f.value))) labels.set(String(f.value), name(String(f.value))); }
		const cls = kind && kind.kind === 'item' ? kind.v : null;
		if (cls) labels.set(cls, name(cls));
		try { const t = titleOf({ cls, facts, size: list.size }, labels); if (t?.title) return t; } catch { }
	}
	return fallbackTitle(list, name);
}

/**
 * The facts every named thing has, in plain words, the most natural first: the narrowest kind, then the conditions
 * Wikipedia's lists and categories use most (director, award, genre), with technical ones (aspect ratio, color) last.
 * natural(f) is the prior's cost of a fact when the space is built; before that, the property weights decide.
 */
function sharedFacts(shared: Fact[], single: Map<Fact, number>, looks: Looks, natural: Natural = null, theData: TheData | null = null): View['shared'] {
	const size = (f: Fact) => single.get(f) ?? Infinity;
	return shownShared(shared, single, looks, natural, theData).map(({ fact, label }) => ({ label, count: Number.isFinite(size(fact)) ? size(fact) : -1, kind: fact.kind === 'item' && fact.p === INSTANCE_OF }));
}

/**
 * Every id the shared facts of a View name: those of the facts it shows, and every kind the things share, since a kind
 * found in nature changes a wording. Which facts are shown depends on their wording, so this can change as looks arrive.
 */
function sharedIds(shared: Fact[], single: Map<Fact, number>, looks: Looks, natural: Natural = null, theData: TheData | null = null): string[] {
	const kinds = shared.filter((f): f is ItemFact => f.kind === 'item' && f.p === INSTANCE_OF).map((f) => f.v);
	return [...shownShared(shared, single, looks, natural, theData).flatMap(({ fact }) => (fact.kind === 'item' ? [fact.p, fact.v] : [fact.p])), ...kinds];
}

/** The shared facts a View shows, each with its wording: one for each wording, SHOWN_FACTS at most. */
function shownShared(shared: Fact[], single: Map<Fact, number>, looks: Looks, natural: Natural, theData: TheData | null): { fact: Fact; label: string }[] {
	const name = namer(looks);
	// Wikidata has one property for "discoverer or inventor". Things found in nature were discovered; for anything
	// else both words stay, since the page cannot tell an invention from a discovery.
	const found = shared.some((f) => f.kind === 'item' && f.p === INSTANCE_OF && FOUND_IN_NATURE.test(name(f.v) ?? ''));
	const reword = (label: string) => (found ? label.replace(/^were discovered or invented by /, 'were discovered by ') : label);
	const seen = new Set<string>();
	return sharedOrder(shared, single, natural)
		.map((fact) => ({ fact, label: reword(predicateText(fact, name, theData)) }))
		.filter(({ label }) => !seen.has(label) && seen.add(label))
		.slice(0, SHOWN_FACTS);
}

const FOUND_IN_NATURE = /\b(moons?|planets?|asteroids?|comets?|stars?|galax|nebula|satellites?|elements?|minerals?|species|taxon|taxa|exoplanets?|volcano|lakes?|rivers?|mountains?|islands?)\b/i;

/* Classes that say what kind of record a thing is rather than what it is: "taxon" fits every animal and plant, so it
	 never leads the sentence. Properties whose wording is too technical to lead go after the rest. */
const RECORD_KINDS = new Set(['Q16521']);
const LAST_PROPERTIES = new Set(['P1552', 'P2061', 'P462', 'P2047', 'P2048', 'P2049', 'P2067']);

function sharedOrder(shared: Fact[], single: Map<Fact, number>, natural: Natural = null): Fact[] {
	const size = (f: Fact) => single.get(f) ?? Infinity;
	const allKinds = shared.filter((f) => f.kind === 'item' && f.p === INSTANCE_OF).sort((a, b) => size(a) - size(b)) as ItemFact[];
	const kinds = [...allKinds.filter((f) => !RECORD_KINDS.has(f.v)), ...allKinds.filter((f) => RECORD_KINDS.has(f.v))];
	const base = natural ?? ((f: Fact) => -Math.log2((STATIC_WEIGHTS[f.p] ?? 0) + 1));
	const cost = (f: Fact) => base(f) + 0.5 * Math.log2(Number.isFinite(size(f)) ? Math.max(2, size(f)) : 2 ** 30);
	const conditions = shared.filter((f) => !(kinds as Fact[]).includes(f) && f.kind !== 'year').sort((a, b) => cost(a) - cost(b) || size(a) - size(b));
	const lead = kinds.filter((f) => !RECORD_KINDS.has(f.v)).slice(0, 1);
	const plain = conditions.filter((f) => !LAST_PROPERTIES.has(f.p));
	const last = conditions.filter((f) => LAST_PROPERTIES.has(f.p));
	return [...lead, ...plain, ...kinds.filter((f) => !lead.includes(f)), ...last];
}

const onList = (space: Space, extra: Map<string, Map<string, boolean>> | null, list: ListDef, id: string) => (space.at.has(id) ? !!getBit(list.set, space.at.get(id)!) : !!extra?.get(id)?.get(list.key));

function rowsOf(space: Space, folded: Folded, state: Decision) {
	const { answers } = folded.evidence;
	const guess = state.guess >= 0 ? space.lists[state.guess] : null;
	const fame = (id: string) => space.fame.get(id) ?? 0;
	const chanceOf = (id: string) => (space.at.has(id) ? state.belief.chance[space.at.get(id)!] : 0);
	const yours = [...space.named.map((id): ShownRow => ({ id, zone: 'yours' }))];
	for (const [id, a] of answers) if (a.value === 'yes' && !space.named.includes(id)) yours.push({ id, zone: 'yours', exception: guess && !onList(space, null, guess, id) && !space.at.has(id) ? 'added' : guess && space.at.has(id) && !getBit(guess.set, space.at.get(id)!) ? 'added' : undefined });
	const sure: ShownRow[] = [], doubt: ShownRow[] = [], dropped: ShownRow[] = [];
	for (let i = 0; i < space.index.length; i++) {
		const id = space.index[i];
		if (space.named.includes(id)) continue;
		const a = answers.get(id);
		if (a?.how === 'drop') { dropped.push({ id, zone: 'out', exception: 'dropped' }); continue; }
		if (a && a.value !== 'unsure') continue;
		const c = state.belief.chance[i];
		if (c >= SURE) sure.push({ id, zone: 'sure' });
		else if (c >= DOUBT) doubt.push({ id, zone: 'doubt' });
	}
	for (const [id, a] of answers) if (a.how === 'drop' && !space.at.has(id)) dropped.push({ id, zone: 'out', exception: 'dropped' });
	sure.sort((a, b) => fame(b.id) - fame(a.id) || (a.id < b.id ? -1 : 1));
	doubt.sort((a, b) => chanceOf(b.id) - chanceOf(a.id) || fame(b.id) - fame(a.id));
	const all = [...yours, ...sure, ...doubt];
	const shown = all.slice(0, Math.max(MOST_ROWS, yours.length));
	return { shown: [...shown, ...dropped], more: all.length - shown.length, chanceOf };
}

function columnsOf(space: Space, folded: Folded, loaded: Loaded): ColumnPath[] {
	const typed = loaded.typed.get(typedKey(folded)) ?? [];
	const columns: ColumnPath[] = [];
	typed.forEach((c, j) => { if (c) columns.push({ key: `typed:${j}`, path: c, from: 'typed' }); });
	for (const p of folded.columns) columns.push({ key: p, path: { shape: 'out', key: [p] }, from: 'offered' });
	return columns;
}
const typedKey = (folded: Folded) => JSON.stringify(folded.named.map((id) => [id, folded.cellsOf.get(id) ?? []]));
const pathKey = (path: Path) => `${path.shape}:${path.key.join('/')}`;

const YEAR_WORDS: Record<string, string> = { P577: 'Release year', P569: 'Birth year', P570: 'Death year', P571: 'Year founded', P580: 'Start year', P582: 'End year', P585: 'Year', P1191: 'First performed', P575: 'Year discovered', P729: 'Year in service' };
const BOOKISH = /\b(book|novel|literary|literature|written|poem|play|story|text|publication)\b/i;

function headerOf(column: ColumnPath, looks: Looks, kindLabel = ''): Column {
	const name = namer(looks), { shape, key } = column.path;
	const wikidata = shape === 'in' ? `is ${name(key[0])} of` : shape === 'out2' ? `${name(key[0])}, then ${name(key[1])}` : name(key[0]);
	const label = shape === 'year'
		? (key[0] === 'P577' && BOOKISH.test(kindLabel) ? 'Publication year' : YEAR_WORDS[key[0]] ?? 'Year')
		: wikidata.charAt(0).toUpperCase() + wikidata.slice(1);
	return { key: column.key, label, note: wikidata, ...(shape === 'out' || shape === 'year' ? { property: key[0] as PropertyId } : {}), from: column.from };
}

function cellOf(column: ColumnPath, id: string, typedText: string | undefined, loaded: Loaded): Cell {
	const values = loaded.cells.get(pathKey(column.path))?.get(id);
	const name = namer(loaded.looks);
	if (values?.length) {
		const years = values.filter((v) => !v.item && /^-?\d+$/.test(v.value)).sort((a, b) => Number(a.value) - Number(b.value));
		const chosen = years.length ? [years[0]] : column.from === 'typed' ? [values[0]] : values.slice(0, 3);
		return { text: chosen.map((v) => (v.item ? name(v.value) : v.value)).join(', '), url: statementUrl(chosen[0].holder, chosen[0].property), source: 'Wikidata' };
	}
	if (typedText) return { text: typedText, source: 'You' };
	return { text: '', source: 'Wikidata' };
}

function queryOf(space: Space, folded: Folded, state: Decision, columns: ColumnPath[], title: string, looks: Looks): View['query'] {
	if (state.guess < 0) return null;
	const list = space.lists[state.guess];
	const { answers } = folded.evidence;
	const mine = [...space.named, ...[...answers].filter(([, a]) => a.value === 'yes').map(([id]) => id)];
	const removed = [...answers].filter(([, a]) => a.value === 'no').map(([id]) => id);
	const named = (x: string, n: number) => `OPTIONAL { ${x} rdfs:label ?en${n} . FILTER(LANG(?en${n}) = "en") } OPTIONAL { ${x} rdfs:label ?mul${n} . FILTER(LANG(?mul${n}) = "mul") } BIND(COALESCE(?en${n}, ?mul${n}, STRAFTER(STR(${x}), "/entity/")) AS ?value${n})`;
	const taken = new Set(['item', 'name']);
	const varName = (text: string) => { let v = text.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'column'; if (/^\d/.test(v)) v = 'c' + v; while (taken.has(v)) v += '_'; taken.add(v); return v; };
	const pattern = list.memberIds
		? `VALUES ?item { ${wd(space.index.filter((_, i) => getBit(list.set, i)))} }`
		: list.facts.map((f) => (f.kind === 'item' ? `?item wdt:${f.p}/wdt:${f.t}* wd:${f.v} .` : `?item wdt:${f.p} ?d${f.p} . FILTER(YEAR(?d${f.p}) >= ${f.lo} && YEAR(?d${f.p}) <= ${f.hi})`)).join(' ');
	const hop = (path: Path, x: string, v: string) => (path.shape === 'in' ? `${v} wdt:${path.key[0]} ${x} .` : path.shape === 'out2' ? `${x} wdt:${path.key[0]}/wdt:${path.key[1]} ${v} .` : path.shape === 'year' ? `${x} wdt:${path.key[0]} ${v}date . BIND(YEAR(${v}date) AS ${v})` : `${x} wdt:${path.key[0]} ${v} .`);
	const cols = columns.map((c, j) => ({ c, j: j + 2, name: varName(headerOf(c, looks).label) }));
	const sparql = [
		'PREFIX wd: <http://www.wikidata.org/entity/>', 'PREFIX wdt: <http://www.wikidata.org/prop/direct/>', 'PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>',
		`# ${title}`,
		`SELECT ?item (SAMPLE(?value1) AS ?name) ${cols.map(({ c, j, name }) => (c.path.shape === 'year' ? `(MIN(?value${j}) AS ?${name})` : `(GROUP_CONCAT(DISTINCT ?value${j}; separator=", ") AS ?${name})`)).join(' ')} WHERE {`,
		`  { ${pattern} }`,
		`  UNION { VALUES ?item { ${wd(mine)} } }`,
		...(removed.length ? [`  FILTER(?item NOT IN (${removed.map((id) => 'wd:' + id).join(', ')}))`] : []),
		`  ${named('?item', 1)}`,
		...cols.map(({ c, j }) => (c.path.shape === 'year' ? `  OPTIONAL { ${hop(c.path, '?item', `?value${j}`)} }` : `  OPTIONAL { ${hop(c.path, '?item', `?thing${j}`)} ${named(`?thing${j}`, j)} }`)),
		'}',
		'GROUP BY ?item',
		'LIMIT 100000',
	].join('\n');
	return { sparql, url: 'https://query.wikidata.org/#' + encodeURIComponent(sparql) };
}

function view(space: Space, folded: Folded, state: FullDecision, previous: Decision | null, last: Command | undefined, loaded: Loaded, wording: Wording, slow: string): View {
	const { looks } = loaded;
	const name = namer(looks);
	const sameTable = new Map<number, ListClass>();
	for (const c of state.classes) for (const k of c.members) sameTable.set(k, c);
	const nameOf = (k: number): Title => {
		const lead = space.lists[k], c = sameTable.get(k);
		if (takesCategoryName(lead) || !c) return titled(lead, looks, wording.titleOf);
		const kept = c.members.map((m) => space.lists[m]).find(takesCategoryName);
		if (kept) return titled(kept, looks, wording.titleOf);
		for (const m of c.members) { const t = titled(space.lists[m], looks, wording.titleOf); if (t.natural) return t; }
		return titled(lead, looks, wording.titleOf);
	};
	const thingOf = (id: ItemId): Thing => ({ id, label: name(id), description: looks.get(id)?.description ?? '', ...(looks.get(id)?.image ? { image: looks.get(id)!.image } : {}) });
	const { belief, classes } = state;
	const listOf = (k: number) => space.lists[k];

	const shownClasses = classes.slice(0, SHOWN_LISTS);
	if (state.guess >= 0 && !shownClasses.some((c) => c.lead === state.guess)) shownClasses.unshift({ lead: state.guess, members: [state.guess], mass: state.guessMass });
	const lists = shownClasses.map((c): List => {
		const l = listOf(c.lead), t = nameOf(c.lead);
		const inside = shownClasses.filter((d) => d !== c && subsetOf(l, listOf(d.lead))).map((d) => listOf(d.lead).key);
		const loaded = l.loaded ? l.size : countBits(l.set);
		const shelf = l.category ?? c.members.map((k) => listOf(k).category).find(Boolean);
		const source = shelf ? { label: keptTitle(shelf.title), url: shelf.url, size: shelf.size } : l.kept?.url ? { label: keptTitle(l.kept.label), url: l.kept.url } : null;
		return { key: l.key, title: t.title, size: l.size, loaded, chance: c.lead === state.guess ? state.guessMass : c.mass, inside, ...(source ? { source } : {}) };
	});
	const guess = state.guess >= 0 ? listOf(state.guess) : null;
	const guessTitle = guess ? nameOf(state.guess) : null;

	let question: Question | null = null;
	const outcome = (o: Ahead): Outcome => {
		const g = o.guessIndex >= 0 ? listOf(o.guessIndex) : null;
		const t = g ? nameOf(o.guessIndex) : null;
		return { guess: o.guess, guessTitle: t?.title ?? '', guessSize: g?.size ?? 0, chance: o.chance, rowsIn: o.rowsIn, rowsOut: o.rowsOut, done: o.done };
	};
	if (state.question?.kind === 'thing') {
		const id = state.question.id, i = space.at.get(id)!;
		const holding = shownClasses.filter((c) => getBit(listOf(c.lead).set, i)), lacking = shownClasses.filter((c) => !getBit(listOf(c.lead).set, i));
		const lower = (k: number) => lowerFirst(nameOf(k).title);
		const why = holding[0] && lacking[0]
			? `Your answer tells me whether you mean ${lower(holding[0].lead)} or ${lower(lacking[0].lead)}.`
			: holding[0] ? `Your answer tells me whether you mean ${lower(holding[0].lead)} or a list I haven’t found.` : 'Your answer helps me tell the likely lists apart.';
		const on = holding.map((c) => listOf(c.lead).key);
		question = { kind: 'thing', thing: thingOf(id as ItemId), why, on, outcomes: { yes: outcome(state.outcomes!.yes), no: outcome(state.outcomes!.no), unsure: outcome(state.outcomes!.unsure) } };
	} else if (state.question?.kind === 'rule') {
		const at = space.lists.findIndex((x) => x.key === (state.question as RuleChoice).key), l = space.lists[at], t = nameOf(at);
		question = { kind: 'rule', list: l.key, text: `Is your list ${t.phrase}?`, outcomes: { yes: outcome(state.outcomes!.yes), no: outcome(state.outcomes!.no), unsure: outcome(state.outcomes!.unsure) } };
	} else if (state.phase === 'guessed' && !folded.evidence.picked && guess) {
		question = { kind: 'closing', list: guess.key, text: 'Is this your whole list?' };
	}

	const { shown, more, chanceOf } = rowsOf(space, folded, state);
	const columns = columnsOf(space, folded, loaded);
	const typedText = (id: string, column: ColumnPath) => (column.from === 'typed' ? folded.cellsOf.get(id as ItemId)?.[Number(column.key.split(':')[1])] : undefined);
	const rows = shown.map((r): Row => ({
		...thingOf(r.id as ItemId), chance: r.zone === 'yours' ? 1 : r.zone === 'out' ? 0 : chanceOf(r.id), zone: r.zone, ...(r.exception ? { exception: r.exception } : {}),
		cells: columns.map((c) => cellOf(c, r.id, typedText(r.id, c), loaded)),
	}));
	const kindLabel = guess?.kind?.kind === 'item' ? name(guess.kind.v) : 'thing';
	const offered = ((guess && loaded.offered.get(guess.key)) ?? [])
		.filter((x) => !folded.columns.includes(x.p) && !columns.some((c) => c.path.key[0] === x.p))
		.filter((x) => looks.get(x.p)?.label && name(x.p) !== x.p)
		.map((x): Column => ({ key: x.p, label: name(x.p).charAt(0).toUpperCase() + name(x.p).slice(1), note: name(x.p), property: x.p, from: 'offered', searchOnly: RATING_PROPS.includes(x.p) }));
	const table: Table = { columns: [{ key: 'name', label: kindLabel.charAt(0).toUpperCase() + kindLabel.slice(1), from: 'name' }, ...columns.map((c) => headerOf(c, looks, kindLabel))], rows, offered, more };

	let change: Change | null = null;
	if (previous && last && ['answer', 'rule', 'missing', 'drop', 'pick'].includes(last.t)) {
		const was = tableOf(space, { ...folded, evidence: previous.evidence ?? folded.evidence }, previous.belief);
		const { joined, left } = difference(space, was, state.table ?? tableOf(space, folded, belief)) as Pick<Change, 'joined' | 'left'>;
		const cause = last.t === 'missing' ? ` after you added ${name(last.id)}` : last.t === 'drop' ? ` after you removed ${name(last.id)}` : '';
		const wasGuess = previous.guess >= 0 ? listOf(previous.guess) : null;
		const now = tenths(state.guessMass), before = tenths(previous.guessMass);
		const move = !guess ? 'No list fits your answers now'
			: last.t === 'pick' ? `Your list is now ${guessTitle?.phrase ?? 'the list you chose'}`
				: wasGuess && wasGuess.key === guess.key
					? `${guessTitle!.title} ${now > before ? `rose to ${now}` : now < before ? `fell to ${now}` : `stayed at ${now}`} in 10`
					: `${guessTitle!.title} now lead, at ${now} in 10`;
		const rowsText = joined.length && left.length ? `${joined.length} ${joined.length === 1 ? 'row' : 'rows'} joined the table and ${left.length} left`
			: joined.length ? `${joined.length} ${joined.length === 1 ? 'row' : 'rows'} joined the table`
				: left.length ? `${left.length} ${left.length === 1 ? 'row' : 'rows'} left the table` : '';
		change = { text: `${move}${cause}${rowsText && last.t !== 'pick' ? `, and ${rowsText}` : ''}.`, joined, left };
	}

	const phase = state.phase;
	const note = phase === 'asking' ? `${guessTitle ? `I think your list is ${guessTitle.phrase}, about ${tenths(state.guessMass)} in 10.` : ''} One question will make it surer.`
		: phase === 'guessed' ? `I think your list is ${guessTitle?.phrase ?? 'this one'}.`
			: space.named.length > 2 || folded.evidence.answers.size
				? 'I can’t find a list that fits your answers. Name one more thing on your list, or change an answer.'
				: `I can’t find a list with both ${space.named.map((id) => name(id)).join(' and ')} on it. Name a third thing on your list, or remove one that doesn’t belong.`;
	const named = folded.named.map(thingOf);
	return {
		status: { phase, note, ...(slow ? { slow } : {}) },
		named,
		shared: sharedFacts(space.shared, space.single, looks, space.natural, wording.theData),
		lists,
		other: belief.other,
		guess: phase === 'nothing' ? null : guess?.key ?? null,
		question,
		table,
		change,
		query: phase === 'nothing' ? null : queryOf(space, folded, state, columns, guessTitle?.title ?? '', looks),
	};
}

const subsetOf = (a: ListDef, b: ListDef) => { if (a === b || a.size > b.size) return false; for (let i = 0; i < a.set.length; i++) if ((a.set[i] & ~b.set[i]) !== 0) return false; return true; };
const countBits = (bits: Bits) => { let n = 0; for (let w of bits) { while (w) { w &= w - 1; n++; } } return n; };

function idsWanted(space: Space, folded: Folded, state: FullDecision, previous: Decision | null, loaded: Loaded, wording: Wording): string[] {
	const ids = new Set<string>(folded.named);
	const { shown } = rowsOf(space, folded, state);
	for (const r of shown) ids.add(r.id);
	for (const column of columnsOf(space, folded, loaded)) {
		for (const p of column.path.key) ids.add(p);
		const have = loaded.cells.get(pathKey(column.path));
		if (have) for (const r of shown) for (const v of have.get(r.id) ?? []) if (v.item) ids.add(v.value);
	}
	for (const c of state.classes.slice(0, SHOWN_LISTS + 1)) {
		const l = space.lists[c.lead];
		for (const f of l.facts) { ids.add(f.p); if (f.kind === 'item') ids.add(f.v); }
		if (l.kind?.kind === 'item') ids.add(l.kind.v);
	}
	if (previous && previous.guess >= 0) for (const f of space.lists[previous.guess].facts) { ids.add(f.p); if (f.kind === 'item') ids.add(f.v); }
	if (state.question?.kind === 'thing') ids.add(state.question.id);
	for (const id of sharedIds(space.shared, space.single, loaded.looks, space.natural, wording.theData)) ids.add(id);
	for (const p of folded.columns) ids.add(p);
	const guess = state.guess >= 0 ? space.lists[state.guess] : null;
	for (const x of (guess && loaded.offered.get(guess.key)) ?? []) ids.add(x.p);
	return [...ids];
}

/** The looks still to read for ids a View names. None when all are read. */
const unread = (ids: string[], looks: Looks): Extract<Need, { t: 'looks' }>[] => { const nameless = ids.filter((id) => id && !looks.get(id)); return nameless.length ? [{ t: 'looks', ids: nameless }] : []; };

/**
 * The reads a whole View still waits for, in the order to start them: the paths of typed columns, the cells of every
 * shown row, the columns a person could add, and the looks of everything the View names. None when nothing is missing.
 */
function needs(space: Space, folded: Folded, state: FullDecision, previous: Decision | null, loaded: Loaded, wording: Wording): Need[] {
	const out: Need[] = [];
	const key = typedKey(folded);
	const typedRows = folded.named.filter((id) => folded.cellsOf.get(id)?.length);
	if (typedRows.length && !loaded.typed.get(key)) out.push({ t: 'typed', key, rows: typedRows.map((id) => ({ id, texts: folded.cellsOf.get(id)! })) });
	const { shown } = rowsOf(space, folded, state);
	const ids = shown.map((r) => r.id);
	for (const column of columnsOf(space, folded, loaded)) {
		const have = loaded.cells.get(pathKey(column.path));
		const missing = ids.filter((id) => !have?.get(id));
		if (missing.length) out.push({ t: 'cells', key: pathKey(column.path), path: column.path, ids: missing });
	}
	const guess = state.guess >= 0 ? space.lists[state.guess] : null;
	if (guess && !loaded.offered.get(guess.key)) out.push({ t: 'offered', list: guess.key, sample: sampleOf(space, guess), defining: guess.facts.map((f) => f.p) });
	return [...out, ...unread(idsWanted(space, folded, state, previous, loaded, wording), loaded.looks)];
}

/**
 * The things a list's offered columns are read from: the named things, then the list's best-known members. They are
 * chosen from the list alone, so a list is offered the same columns whatever was answered before it was first guessed.
 */
function sampleOf(space: Space, list: ListDef): string[] {
	const fame = (id: string) => space.fame.get(id) ?? 0;
	const members = space.index.filter((id, i) => getBit(list.set, i) && !space.named.includes(id)).sort((a, b) => fame(b) - fame(a) || (a < b ? -1 : 1));
	return [...space.named, ...members].slice(0, 15);
}

/** The place each kind of detail takes when the kinds take turns. */
const TURN: Record<DetailKind, number> = { item: 0, date: 1, amount: 2 };

/**
 * The properties most of a sample of the list's things have, without the ones that define the list, in the order to
 * offer them. What more of the things have comes first. Among equals the kinds of detail take turns, a thing, a date,
 * an amount, and within a kind the property Wikidata made first comes first. Wikidata made its plainest properties
 * first, but its first things before its first dates and those before its first amounts, so age alone would offer
 * the plainest amounts (population, mass) after many less plain things.
 */
function offeredFrom(common: Common[], need: Extract<Need, { t: 'offered' }>): Offered[] {
	const defining = new Set(need.defining);
	const age = (x: Common) => Number(x.p.slice(1));
	const oldestFirst = (common.filter((x) => x.n >= Math.max(2, need.sample.length * 0.6) && !defining.has(x.p) && x.p !== INSTANCE_OF) as Offered[]).sort((a, b) => b.n - a.n || age(a) - age(b));
	const round = new Map(oldestFirst.map((x, i) => [x, oldestFirst.slice(0, i).filter((y) => y.n === x.n && y.kind === x.kind).length]));
	return oldestFirst.sort((a, b) => b.n - a.n || round.get(a)! - round.get(b)! || TURN[a.kind] - TURN[b.kind]);
}

/** The facts every one of these things has. */
function commonFacts(things: Known[]): ItemFact[] {
	const common: ItemFact[] = [];
	for (const [p, values] of things[0]?.items ?? []) for (const v of values) if (things.every((k) => k.items.get(p)?.has(v))) common.push({ kind: 'item', p, t: p, v });
	return common;
}

/**
 * Suggestions for a name being typed, in the order they were found, those that share a fact with the named things
 * first. Each says up to three of the facts it shares.
 */
function suggestions(hits: (Hit & { id: ItemId })[], things: Map<string, Known>, common: ItemFact[], looks: Looks): Suggestion[] {
	const name = namer(looks);
	const out = hits.map((h, rank) => {
		const thing = things.get(h.id);
		const shared = common.filter((f) => thing?.items.get(f.p)?.has(f.v))
			.sort((a, b) => Number(a.p === INSTANCE_OF) - Number(b.p === INSTANCE_OF) || (STATIC_WEIGHTS[b.p] ?? 0) - (STATIC_WEIGHTS[a.p] ?? 0))
			.slice(0, 3).map((f) => factText(f, name));
		return { ...h, shared, rank };
	});
	out.sort((a, b) => Math.min(b.shared.length, 1) - Math.min(a.shared.length, 1) || a.rank - b.rank);
	return out.map(({ rank, ...s }) => s);
}

function provisionalLists(early: ProvisionalList[], looks: Looks, titleOf: TitleOf | null): List[] {
	return early.map((l) => ({ key: l.key, title: titled(l, looks, titleOf).title, size: l.size, loaded: 0, chance: 0, inside: [] }));
}

function likelyThings(space: Space, state: Decision): string[] {
	const out: string[] = [];
	for (let i = 0; i < space.index.length; i++) if (state.belief.chance[i] >= 0.001) out.push(space.index[i]);
	return out.sort((a, b) => (space.fame.get(b) ?? 0) - (space.fame.get(a) ?? 0)).slice(0, 1500);
}

export const present = { likelyThings, view, sharedFacts, sharedIds, idsWanted, unread, needs, offeredFrom, commonFacts, suggestions, rowsOf, provisionalLists };
export { keyOf };
