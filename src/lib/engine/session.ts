import { cache } from './cache.ts';
import { createClient } from './net.ts';
import { createReader } from './wikidata.ts';
import { buildSpace, membershipOf } from './space.ts';
import { believe, classesOf, known } from './belief.ts';
import { choose, chooseLikeFirstEngine } from './ask.ts';
import { decide } from './decide.ts';
import { fold } from './fold.ts';
import { present } from './view.ts';
import { lowerFirst } from './words.ts';
import { HIERARCHY, INTERNAL_CLASSES, RECORD_PROPS } from './static.ts';
import type { Command, ItemId, PropertyId, Suggestion, Thing, View } from '../contract.ts';
import type { Cache } from './cache.ts';
import type { DecideTools, FullDecision } from './decide.ts';
import type { ClientOptions, Platform } from './net.ts';
import type { Progress, Space, SpaceOptions } from './space.ts';
import type { Need, TitleOf } from './view.ts';
import type { Common, Filled, Given, Look, Path, Reader, TypedCell } from './wikidata.ts';
import type { TheData } from './words.ts';

/** The label, description and picture of each thing and property the session has looked up. */
export type Looks = Pick<Cache<string, Look>, 'get'>;
export interface Later<T> { value: T | null; promise: Promise<void> | null }
export type Offered = Common & { p: PropertyId };

interface SpaceEntry { progress: Progress; listeners: Set<() => void>; promise: Promise<Space | Error> | null; value?: Space | Error }

export interface Tools extends DecideTools {
	read: Reader;
	looks: Looks;
	lookUp: (ids: string[]) => Promise<void>;
	cells: Map<string, Map<string, Filled[]>>;
	offeredFor: Map<string, Later<Offered[]>>;
	typedPaths: Map<string, Later<(Path | null)[]>>;
	titleOf: TitleOf | null;
	known: typeof known;
	theData: TheData | null;
}

export interface SessionOptions extends Partial<Pick<ClientOptions, 'endpoints' | 'headers' | 'parallel'>> {
	space?: Partial<SpaceOptions>;
	tuning?: DecideTools['tuning'];
	asking?: DecideTools['asking'];
	titleOf?: TitleOf;
	/** Which names take "the", from the page's titles data. */
	theData?: TheData;
	given?: Given;
}

export interface EngineSession {
	/** A run ends early, without its last View, once `stop` is aborted. */
	run(commands: Command[], stop?: AbortSignal): AsyncIterable<View>;
	search(text: string, named: string[]): Promise<Suggestion[]>;
}

export const ENDPOINTS = ['https://query.wikidata.org/sparql', 'https://query-next.wikidata.org/sparql', 'https://qlever.dev/api/wikidata'];
export const SITE_AGENT = 'list-guessing-site/0.1 (course project; https://github.com/)';

export function createSession(platform: Platform, options: SessionOptions = {}): EngineSession {
	const {
		endpoints = ENDPOINTS, headers = { 'Api-User-Agent': SITE_AGENT }, parallel = 3,
		space: spaceOptions = {}, tuning = {}, asking = {}, titleOf = null, theData = null,
		given = { hierarchy: HIERARCHY, recordProps: RECORD_PROPS, internalClasses: INTERNAL_CLASSES },
	} = options;
	let slow = '';
	let slowDone = false;
	const client = createClient(platform, { endpoints, headers, parallel, onSlow: (text, done = false) => { slow = text; slowDone = done; } });
	const slowNote = () => { const text = slow; if (slowDone) { slow = ''; slowDone = false; } return text; };
	const slowField = () => { const text = slowNote(); return text ? { slow: text } : {}; };
	const read = createReader(client, given);
	const spaces = new Map<string, SpaceEntry>();
	const extras = new Map<string, ReturnType<typeof membershipOf>>();
	const looks = cache<string, Look>();
	const cells: Tools['cells'] = new Map();
	const offeredFor: Tools['offeredFor'] = new Map();
	const typedPaths: Tools['typedPaths'] = new Map();
	const prefetched = new WeakSet<Space>();
	const decisions = new Map<string, FullDecision>();
	const remember = (commands: Command[], state: FullDecision) => { decisions.set(JSON.stringify(commands), state); if (decisions.size > 8) decisions.delete(decisions.keys().next().value!); };
	const recall = (commands: Command[]) => decisions.get(JSON.stringify(commands)) ?? null;

	const spaceFor = (named: string[]) => {
		const key = [...named].sort().join(' ');
		if (!spaces.has(key)) {
			const entry: SpaceEntry = { progress: { stage: 'start' }, listeners: new Set(), promise: null };
			entry.promise = buildSpace(read, named, spaceOptions, (stage, partial) => { entry.progress = { ...entry.progress, stage, ...partial } as Progress; for (const l of entry.listeners) l(); });
			entry.promise.then((value) => { entry.value = value; });
			spaces.set(key, entry);
		}
		return spaces.get(key)!;
	};

	// A thing with no entry, or whose lookup failed, goes by its id.
	const lookUp = (ids: string[]) => looks.load(ids.filter(Boolean), (missing) => read.looks(missing).then((found) => (id) => found.get(id) ?? { label: id, description: '' }));

	async function cellMeaning(text: string): Promise<TypedCell | null> {
		const t = String(text).trim();
		if (/^-?\d{1,4}$/.test(t)) return { kind: 'year', year: Number(t) };
		const hits = await read.searchNames(t, 3);
		return hits instanceof Error || !hits.length ? null : { kind: 'item', id: hits[0].id };
	}

	/** Starts the read a need asks for, unless it is under way, and settles when what it asked for has arrived. */
	function meet(need: Need): Promise<unknown> | null {
		switch (need.t) {
			case 'typed': {
				if (!typedPaths.has(need.key)) {
					const entry: Later<(Path | null)[]> = { value: null, promise: null };
					entry.promise = (async () => {
						const rows = await Promise.all(need.rows.map(async ({ id, texts }) => ({ id, cells: await Promise.all(texts.map(cellMeaning)) })));
						const found = await read.columns(rows);
						entry.value = found.map((c) => c.candidates[0] ?? null);
					})();
					typedPaths.set(need.key, entry);
				}
				return typedPaths.get(need.key)!.promise;
			}
			case 'cells': {
				const have = cells.get(need.key) ?? cells.set(need.key, new Map()).get(need.key)!;
				return read.fill(need.ids, need.path).then((m) => { for (const id of need.ids) have.set(id, m.get(id) ?? []); });
			}
			case 'offered': {
				if (!offeredFor.has(need.list)) {
					const entry: Later<Offered[]> = { value: null, promise: null };
					entry.promise = read.commonProperties(need.sample).then((common) => {
						entry.value = present.offeredFrom(common, need);
						return lookUp(entry.value.slice(0, present.OFFERED).map((x) => x.p));
					});
					offeredFor.set(need.list, entry);
				}
				return offeredFor.get(need.list)!.promise;
			}
			case 'looks':
				return lookUp(need.ids);
		}
	}

	const tools: Tools = { read, looks, lookUp, cells, offeredFor, typedPaths, titleOf, asking, tuning, believe, classesOf, choose, chooseLikeFirstEngine, known, theData };
	async function* views(commands: Command[], stop?: AbortSignal): AsyncGenerator<View> {
		slow = ''; slowDone = false;
		const folded = fold(commands);
		const { named } = folded;
		const base: Omit<View, 'status'> = { named: [], shared: [], lists: [], other: 0, guess: null, question: null, table: { columns: [], rows: [], offered: [], more: 0 }, change: null, query: null };
		const thingOf = (id: ItemId): Thing => ({ id, label: looks.get(id)?.label || 'Unnamed thing', description: looks.get(id)?.description ?? '', ...(looks.get(id)?.image ? { image: looks.get(id)!.image } : {}) });
		if (named.length === 0) { yield { ...base, status: { phase: 'empty', note: 'Name two things on your list.' } }; return; }
		await lookUp(named);
		if (named.length === 1) { yield { ...base, named: named.map(thingOf), status: { phase: 'naming', note: `Name one more thing on the same list as ${thingOf(named[0]).label}.` } }; return; }

		const entry = spaceFor(named);
		let space: Space | Error | null = entry.value ?? null, wake: (() => void) | null = null;
		const listener = () => wake?.();
		entry.listeners.add(listener);
		entry.promise!.then((s) => { space = s; wake?.(); });
		const names = named.map((id) => thingOf(id).label);
		const both = names.length === 2 ? `${names[0]} and ${names[1]}` : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
		let lastStage = '';
		try { while (space === null) {
			if (stop?.aborted) return;
			const p = entry.progress;
			if (p.stage !== lastStage) {
				lastStage = p.stage;
				const facts = p.shared?.length ?? 0;
				const note = !p.shared ? `Reading what ${both} have in common.` : p.stage === 'testing' ? `Reading what ${both} have in common. ${facts} facts, ${p.things} things to check.` : `Reading what ${both} have in common. ${facts} facts so far.`;
				const early = p.provisional ? p.provisional() : [];
				if (early.length) await lookUp(early.flatMap((l) => [...l.facts.flatMap((f) => (f.kind === 'item' ? [f.p, f.v] : [f.p])), ...(l.kind ? [l.kind.v] : [])]));
				if (p.shared) await lookUp(present.sharedOrder(p.shared, p.single ?? new Map()).slice(0, 16).flatMap((f) => (f.kind === 'item' ? [f.p, f.v] : [f.p])));
				const lists = present.provisionalLists(early, looks, titleOf);
				const lead = lists[0];
				yield { ...base, named: named.map(thingOf), shared: p.shared ? present.sharedFacts(p.shared, p.single ?? new Map(), looks, null, tools.theData) : [], lists, guess: lead?.key ?? null,
					status: { phase: 'reading', note: lead ? `${note} My first guess is ${lowerFirst(lead.title)}.` : note,
						read: { stage: p.stage, facts, things: p.things ?? 0, lists: lists.length }, ...slowField() } };
				if (p.index) lookUp([...p.index].sort((a, b) => (p.fame.get(b) ?? 0) - (p.fame.get(a) ?? 0)).slice(0, 300));
			}
			if (space === null) await new Promise<void>((go) => { wake = go; });
			wake = null;
		} } finally { entry.listeners.delete(listener); }
		if (space instanceof Error) { yield { ...base, named: named.map(thingOf), status: { phase: 'error', note: 'Wikidata isn’t answering right now. Your examples are saved in this page’s address, so you can try again in a minute.', slow: space.message } }; return; }

		const outside = [...folded.evidence.answers.keys()].filter((id) => !(space as Space).at.has(id));
		const key = [...named].sort().join(' ');
		const extra = new Map<string, Map<string, boolean>>();
		if (outside.length) {
			for (const id of outside) if (!extras.has(key + ' ' + id)) extras.set(key + ' ' + id, membershipOf(read, space, id));
			for (const id of outside) { const m = await extras.get(key + ' ' + id)!; if (!(m instanceof Error)) extra.set(id, m); }
		}
		if (stop?.aborted) return;
		const state = decide(space, folded, extra, tools) as FullDecision;
		remember(commands, state);
		const before = commands.slice(0, -1);
		const previous = ['answer', 'rule', 'missing', 'drop', 'pick'].includes(commands.at(-1)?.t!) ? recall(before) ?? decide(space, fold(before), extra, tools, { light: true }) : null;
		const nameless = present.idsWanted(space, folded, state, previous, tools).filter((id) => !looks.get(id));
		if (nameless.length) { await lookUp(nameless); if (stop?.aborted) return; }
		const first = present.view(space, folded, state, previous, commands.at(-1), tools, { slow: slowNote() });
		if (!prefetched.has(space)) { prefetched.add(space); lookUp(present.likelyThings(space, state)); }
		yield first;
		let fetched = false;
		for (let round = 0; round < 3; round++) {
			const wanted = present.needs(space, folded, state, previous, tools);
			if (!wanted.length) break;
			fetched = true;
			await Promise.all(wanted.map(meet));
			if (stop?.aborted) return;
		}
		if (!fetched) return;
		const last = present.view(space, folded, state, previous, commands.at(-1), tools, { slow: slowNote() });
		yield last;
	}

	return { run: views, search: (text, named) => present.search(text, named, tools) };
}
