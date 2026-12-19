import { cache } from './cache.ts';
import { createClient } from './net.ts';
import { createReader } from './wikidata.ts';
import { buildSpace, membershipOf } from './space.ts';
import { decide } from './decide.ts';
import { fold } from './fold.ts';
import { present } from './view.ts';
import { lowerFirst } from './words.ts';
import { HIERARCHY, INTERNAL_CLASSES, RECORD_PROPS } from './static.ts';
import type { Command, ItemId, Suggestion, Thing, View } from '../contract.ts';
import type { Cache } from './cache.ts';
import type { DecideOptions, FullDecision } from './decide.ts';
import type { ClientOptions, Platform } from './net.ts';
import type { Progress, Space, SpaceOptions } from './space.ts';
import type { Loaded, Need, Offered, TitleOf, Wording } from './view.ts';
import type { Filled, Given, Hit, Look, Path, TypedCell } from './wikidata.ts';
import type { TheData } from './words.ts';

const allRead = <T>(parts: (T | Error)[]): parts is T[] => !parts.some((part) => part instanceof Error);

interface SpaceEntry { progress: Progress; listeners: Set<() => void>; promise: Promise<Space | Error> | null; value?: Space | Error }

export interface SessionOptions extends Partial<Pick<ClientOptions, 'endpoints' | 'headers' | 'parallel'>> {
	space?: Partial<SpaceOptions>;
	tuning?: DecideOptions['tuning'];
	asking?: DecideOptions['asking'];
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
	const hearing = new Set<(text: string, recovered: boolean) => void>();
	const client = createClient(platform, { endpoints, headers, parallel, onSlow: (text, recovered = false) => { for (const hear of hearing) hear(text, recovered); } });
	const read = createReader(client, given);
	const spaces = new Map<string, SpaceEntry>();
	const extras = new Map<string, ReturnType<typeof membershipOf>>();
	const looks = cache<string, Look>();
	const cells = new Map<string, Cache<string, Filled[]>>();
	const offered = cache<string, Offered[]>();
	const typed = cache<string, (Path | null)[]>();
	const loaded: Loaded = { looks, cells, offered, typed };
	const wording: Wording = { titleOf, theData };
	const prefetched = new WeakSet<Space>();
	const decisions = new Map<string, FullDecision>();
	const remember = (commands: Command[], state: FullDecision) => { decisions.set(JSON.stringify(commands), state); if (decisions.size > 8) decisions.delete(decisions.keys().next().value!); };
	const recall = (commands: Command[]) => decisions.get(JSON.stringify(commands)) ?? null;

	const spaceFor = (named: string[]) => {
		const key = [...named].sort().join(' ');
		if (!spaces.has(key)) {
			const entry: SpaceEntry = { progress: { stage: 'start' }, listeners: new Set(), promise: null };
			entry.promise = buildSpace(read, named, spaceOptions, (stage, partial) => { entry.progress = { ...entry.progress, stage, ...partial } as Progress; for (const l of entry.listeners) l(); });
			// A space that could not be read is not kept, so the next run reads it again.
			entry.promise.then((value) => { entry.value = value; if (value instanceof Error) spaces.delete(key); });
			spaces.set(key, entry);
		}
		return spaces.get(key)!;
	};

	const lookUp = (ids: string[]) => looks.load(ids.filter(Boolean), (missing) => read.looks(missing).then((found) => (id) => found.get(id)));

	async function cellMeaning(text: string): Promise<TypedCell | null | Error> {
		const t = String(text).trim();
		if (/^-?\d{1,4}$/.test(t)) return { kind: 'year', year: Number(t) };
		const hits = await read.searchNames(t, 3);
		if (hits instanceof Error) return hits;
		return hits.length ? { kind: 'item', id: hits[0].id } : null;
	}

	/**
	 * Starts the read a need asks for, unless it is under way, and settles when that read has ended. What could not be
	 * read is not kept, so the need stays and a later run meets it.
	 */
	function meet(need: Need): Promise<void> {
		switch (need.t) {
			case 'typed':
				return typed.load([need.key], async () => {
					const rows = await Promise.all(need.rows.map(async ({ id, texts }) => {
						const cells = await Promise.all(texts.map(cellMeaning));
						return allRead(cells) ? { id, cells } : new Error('a typed detail could not be looked up');
					}));
					if (!allRead(rows)) return () => undefined;
					const columns = await read.columns(rows);
					return () => (columns instanceof Error ? undefined : columns.map((c) => c.candidates[0] ?? null));
				});
			case 'cells': {
				const column = cells.get(need.key) ?? cells.set(need.key, cache()).get(need.key)!;
				return column.load(need.ids, (missing) => read.fill(missing, need.path).then((filled) => (id) => filled.get(id)));
			}
			case 'offered':
				// The offered columns arrive with their names, so a View never shows one it cannot name.
				return offered.load([need.list], async () => {
					const common = await read.commonProperties(need.sample);
					if (common instanceof Error) return () => undefined;
					const columns = present.offeredFrom(common, need);
					await lookUp(columns.slice(0, present.OFFERED).map((x) => x.p));
					return () => columns;
				});
			case 'looks':
				return lookUp(need.ids);
		}
	}

	/**
	 * Reads what a View still waits for, round by round, since what arrives can show that more is needed: a name can
	 * make two facts read the same, and then another fact is shown in the place of one. It ends when nothing is needed,
	 * when a round would ask what the last one asked, so that what a service refused is not asked for twice, or after
	 * three rounds. Says whether it read anything.
	 */
	async function settle(waitsFor: () => Need[], stop?: AbortSignal): Promise<boolean> {
		let asked = '';
		for (let round = 0; round < 3 && !stop?.aborted; round++) {
			const needs = waitsFor();
			if (!needs.length || JSON.stringify(needs) === asked) return round > 0;
			asked = JSON.stringify(needs);
			await Promise.all(needs.map(meet));
		}
		return true;
	}

	async function* views(commands: Command[], stop: AbortSignal | undefined, slowNote: () => string): AsyncGenerator<View> {
		const slowField = () => { const text = slowNote(); return text ? { slow: text } : {}; };
		const folded = fold(commands);
		const { named } = folded;
		const base: Omit<View, 'status'> = { named: [], shared: [], lists: [], other: 0, guess: null, question: null, table: { columns: [], rows: [], offered: [], more: 0 }, change: null, query: null };
		const thingOf = (id: ItemId): Thing => ({ id, label: looks.get(id) ? looks.get(id)!.label || 'Unnamed thing' : id, description: looks.get(id)?.description ?? '', ...(looks.get(id)?.image ? { image: looks.get(id)!.image } : {}) });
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
				const inLists = early.flatMap((l) => [...l.facts.flatMap((f) => (f.kind === 'item' ? [f.p, f.v] : [f.p])), ...(l.kind ? [l.kind.v] : [])]);
				await settle(() => present.unread([...inLists, ...present.sharedIds(p.shared ?? [], p.single ?? new Map(), looks, null, theData)], looks), stop);
				const lists = present.provisionalLists(early, looks, titleOf);
				const lead = lists[0];
				yield { ...base, named: named.map(thingOf), shared: p.shared ? present.sharedFacts(p.shared, p.single ?? new Map(), looks, null, theData) : [], lists, guess: lead?.key ?? null,
					status: { phase: 'reading', note: lead ? `${note} My first guess is ${lowerFirst(lead.title)}.` : note,
						read: { stage: p.stage, facts, things: p.things ?? 0, lists: lists.length }, ...slowField() } };
				if (p.index) lookUp([...p.index].sort((a, b) => (p.fame.get(b) ?? 0) - (p.fame.get(a) ?? 0)).slice(0, 300));
			}
			if (space === null && entry.progress.stage === lastStage) await new Promise<void>((go) => { wake = go; });
			wake = null;
		} } finally { entry.listeners.delete(listener); }
		if (space instanceof Error) { yield { ...base, named: named.map(thingOf), status: { phase: 'error', note: 'Wikidata isn’t answering right now. Your examples are saved in this page’s address, so you can try again in a minute.', slow: space.message } }; return; }

		const outside = [...folded.evidence.answers.keys()].filter((id) => !(space as Space).at.has(id));
		const key = [...named].sort().join(' ');
		const extra = new Map<string, Map<string, boolean>>();
		if (outside.length) {
			for (const id of outside) if (!extras.has(key + ' ' + id)) extras.set(key + ' ' + id, membershipOf(read, space, id));
			for (const id of outside) { const m = await extras.get(key + ' ' + id)!; if (m instanceof Error) extras.delete(key + ' ' + id); else extra.set(id, m); }
		}
		if (stop?.aborted) return;
		const state = decide(space, folded, extra, { tuning, asking }) as FullDecision;
		remember(commands, state);
		const before = commands.slice(0, -1);
		const previous = ['answer', 'rule', 'missing', 'drop', 'pick'].includes(commands.at(-1)?.t!) ? recall(before) ?? decide(space, fold(before), extra, { tuning, asking }, { light: true }) : null;
		const built = space;
		await settle(() => present.unread(present.idsWanted(built, folded, state, previous, loaded, wording), looks), stop);
		if (stop?.aborted) return;
		const first = present.view(space, folded, state, previous, commands.at(-1), loaded, wording, slowNote());
		if (!prefetched.has(space)) { prefetched.add(space); lookUp(present.likelyThings(space, state)); }
		yield first;
		const fetched = await settle(() => present.needs(built, folded, state, previous, loaded, wording), stop);
		if (stop?.aborted) return;
		if (!fetched) return;
		const last = present.view(space, folded, state, previous, commands.at(-1), loaded, wording, slowNote());
		yield last;
	}

	async function search(text: string, named: string[]): Promise<Suggestion[]> {
		const hits = await read.searchNames(text, 8);
		if (hits instanceof Error) return [];
		const fresh = hits.filter((h) => !named.includes(h.id)) as (Hit & { id: ItemId })[];
		const unranked = () => present.suggestions(fresh, new Map(), [], looks);
		if (!named.length || !fresh.length) return unranked();
		const [mine, theirs] = await Promise.all([read.things(named), read.things(fresh.map((h) => h.id))]);
		if (mine instanceof Error || theirs instanceof Error) return unranked();
		const common = present.commonFacts(named.flatMap((id) => mine.get(id) ?? []));
		await lookUp(common.flatMap((f) => [f.p, f.v]));
		return present.suggestions(fresh, theirs, common, looks);
	}

	/** A run hears what a slow or failing service did while it ran, and says once that the service recovered. */
	async function* run(commands: Command[], stop?: AbortSignal): AsyncGenerator<View> {
		let slow = '', recovered = false;
		const hear = (text: string, done: boolean) => { slow = text; recovered = done; };
		const slowNote = () => { const text = slow; if (recovered) { slow = ''; recovered = false; } return text; };
		hearing.add(hear);
		try { yield* views(commands, stop, slowNote); } finally { hearing.delete(hear); }
	}

	return { run, search };
}
