import { cache } from './cache.ts';
import { createClient } from './net.ts';
import { SITE_AGENT } from './wdqs.ts';
import { createReader } from './wikidata.ts';
import { buildSpace, membershipOf } from './space.ts';
import { decide } from './decide.ts';
import { fold } from './fold.ts';
import { present } from './view.ts';
import { lowerFirst } from './words.ts';
import type { Command, ItemId, Suggestion, Thing, View } from '../contract.ts';
import type { Cache } from './cache.ts';
import type { FullDecision } from './decide.ts';
import type { Platform } from './net.ts';
import type { Progress, Space } from './space.ts';
import type { Loaded, Need, Offered, TitleOf, Wording } from './view.ts';
import type { Filled, Hit, FoundLook, Path, TypedCell } from './wikidata.ts';
import type { TheData } from './words.ts';

const allRead = <T>(parts: (T | Error)[]): parts is T[] => !parts.some((part) => part instanceof Error);
const lookupFailure = (cause: unknown) => cause instanceof Error ? cause : new Error('List lookup failed', { cause });

interface Reading { progress: Progress; listeners: Set<() => void>; promise: Promise<Space | Error> }
type SpaceEntry =
	| { t: 'loading'; read: Reading }
	| { t: 'ready' | 'backoff'; space: Space; pause: number }
	| { t: 'refreshing'; space: Space; read: Reading };

/** How long a space is left alone after the first read of it that brought nothing new. Each such read after that doubles it. */
const FIRST_PAUSE_MS = 10_000;

/** What a space lacks, as one text, so that two reads that lack the same things give the same text. */
const lacking = (space: Space) => space.gaps.map((gap) => JSON.stringify(gap)).sort().join('\n');

/** What the session worked out about one space. It is found by the space, so it goes when another read takes the space's place. */
interface Worked { decisions: Map<string, FullDecision>; outside: Map<string, ReturnType<typeof membershipOf>>; offered: Cache<string, Offered[]>; prefetched: boolean }

export interface SessionOptions {
	titleOf?: TitleOf;
	/** Which names take "the", from the page's titles data. */
	theData?: TheData;
}

export interface EngineSession {
	/** A run ends early, without its last View, once `stop` is aborted. */
	run(commands: Command[], stop?: AbortSignal, retry?: boolean): AsyncIterable<View>;
	search(text: string, named: string[]): Promise<Suggestion[]>;
}

export function createSession(platform: Platform, options: SessionOptions = {}): EngineSession {
	const { titleOf = null, theData = null } = options;
	const hearing = new Set<(text: string, recovered: boolean) => void>();
	const client = createClient(platform, { headers: { 'Api-User-Agent': SITE_AGENT }, parallel: 3, onSlow: (text, recovered = false) => { for (const hear of hearing) hear(text, recovered); } });
	const read = createReader(client);
	const spaces = new Map<string, SpaceEntry>();
	const worked = new WeakMap<Space, Worked>();
	const workOn = (space: Space) => worked.get(space) ?? worked.set(space, { decisions: new Map(), outside: new Map(), offered: cache(), prefetched: false }).get(space)!;
	const looks = cache<string, FoundLook>();
	const cells = new Map<string, Cache<string, Filled[]>>();
	const typed = cache<string, (Path | null)[]>();
	const wording: Wording = { titleOf, theData };

	const readSpace = (named: string[]): Reading => {
		const listeners = new Set<() => void>();
		let progress: Progress = { stage: 'start' };
		const promise = buildSpace({ ...read, looks: cachedLooks }, named, (stage, partial) => {
			progress = { ...progress, stage, ...partial } as Progress;
			for (const notify of listeners) notify();
		}).catch(lookupFailure);
		return { get progress() { return progress; }, listeners, promise };
	};

	const spaceFor = (named: string[], retry: boolean): Space | Reading => {
		const key = [...named].sort().join(' ');
		const kept = spaces.get(key);
		if (kept?.t === 'loading') return kept.read;
		if (kept?.t === 'refreshing') return retry ? kept.read : kept.space;
		if (kept && (!kept.space.gaps.length || (kept.t === 'backoff' && !retry))) return kept.space;

		const read = readSpace(named);
		spaces.set(key, kept ? { t: 'refreshing', space: kept.space, read } : { t: 'loading', read });
		read.promise.then(async (value) => {
			if (!(value instanceof Error) && (!kept || lacking(value) !== lacking(kept.space))) {
				spaces.set(key, { t: 'ready', space: value, pause: FIRST_PAUSE_MS });
			} else if (kept) {
				const resting: SpaceEntry = { t: 'backoff', space: kept.space, pause: kept.pause * 2 };
				spaces.set(key, resting);
				try { await platform.wait(kept.pause); } catch (cause) { console.error('List repair timer failed', cause); }
				if (spaces.get(key) === resting) spaces.set(key, { ...resting, t: 'ready' });
			} else spaces.delete(key);
		});
		// Ordinary answers can use the current list. An explicit retry waits for the replacement.
		return kept && !retry ? kept.space : read;
	};

	// The ids whose look could not be read when it was last asked for. A run's first View does not wait for those again.
	const unanswered = new Set<string>();
	const lookUp = (ids: string[]) => looks.load(ids.filter(Boolean), async (missing) => {
		const found = await read.looks(missing);
		for (const id of missing) if (found.has(id)) unanswered.delete(id); else unanswered.add(id);
		return (id) => found.get(id);
	});

	async function cachedLooks(ids: string[]) {
		await lookUp(ids);
		const found = new Map<string, FoundLook>();
		for (const id of ids) {
			const look = looks.get(id);
			if (look) found.set(id, look);
		}
		return found;
	}

	// Speculative labels have no waiting view. Required reads still see the shared rejection.
	function prefetch(ids: string[]) {
		void lookUp(ids).catch((cause) => console.error('Label prefetch failed', cause));
	}

	async function cellMeaning(text: string): Promise<TypedCell | null | Error> {
		const t = String(text).trim();
		if (/^-?\d{1,4}$/.test(t)) return { kind: 'year', year: Number(t) };
		const hits = await read.searchNames(t, 3);
		if (hits instanceof Error) return hits;
		return hits.length ? { kind: 'item', id: hits[0].id } : null;
	}

	/**
	 * Starts the read a need asks for, unless it is under way, and settles when that read has ended. What could not be
	 * read is not kept, so the need stays and a later run meets it. The columns a list is offered are kept in `offered`.
	 */
	const meeting = (offered: Cache<string, Offered[]>) => (need: Need): Promise<void> => {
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
					await lookUp(columns.map((x) => x.p));
					return () => columns;
				});
			case 'looks':
				return lookUp(need.ids);
		}
	};

	/**
	 * Reads what a View still waits for, round by round, since what arrives can show that more is needed: a name can
	 * make two facts read the same, and then another fact is shown in the place of one. It ends when nothing is needed,
	 * when a round would ask what the last one asked, so that what a service refused is not asked for twice, or after
	 * three rounds. Says whether it read anything.
	 */
	async function settle<N>(waitsFor: () => N[], meet: (need: N) => Promise<void>, stop?: AbortSignal): Promise<boolean> {
		let asked = '';
		for (let round = 0; round < 3 && !stop?.aborted; round++) {
			const needs = waitsFor();
			if (!needs.length || JSON.stringify(needs) === asked) return round > 0;
			asked = JSON.stringify(needs);
			await Promise.all(needs.map(meet));
		}
		return true;
	}

	async function* views(commands: Command[], stop: AbortSignal | undefined, slowNote: () => string, retry: boolean): AsyncGenerator<View> {
		const slowField = () => { const text = slowNote(); return text ? { slow: text } : {}; };
		const folded = fold(commands);
		const { named } = folded;
		const base: Omit<View, 'status'> = { named: [], shared: [], lists: [], other: 0, guess: null, question: null, table: { columns: [], rows: [], offered: [], more: 0 }, change: null, query: null };
		const thingOf = (id: ItemId): Thing => ({ id, label: looks.get(id) ? looks.get(id)!.label || 'Unnamed thing' : id, description: looks.get(id)?.description ?? '' });
		if (named.length === 0) { yield { ...base, status: { phase: 'empty', note: 'Name two things on your list.' } }; return; }
		if (named.length === 1) await lookUp(named);
		if (named.length === 1) { yield { ...base, named: named.map(thingOf), status: { phase: 'naming', note: `Name one more thing on the same list as ${thingOf(named[0]).label}.` } }; return; }

		const entry = spaceFor(named, retry);
		let space: Space | Error | null = null;
		if (!('promise' in entry)) space = entry;
		else {
			let wake: (() => void) | null = null;
			const listener = () => wake?.();
			entry.listeners.add(listener);
			stop?.addEventListener('abort', listener);
			entry.promise.then((s) => { space = s; wake?.(); });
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
					// Progress belongs to the read. Only the preview needs names for its facts.
					if (p.shared) {
						const labels = settle(() => present.unread([...inLists, ...present.sharedIds(p.shared, p.single ?? new Map(), looks, null, theData)], looks), (need) => lookUp(need.ids), stop).catch(lookupFailure);
						yield { ...base, named: named.map(thingOf), status: { phase: 'reading', note,
							read: { stage: p.stage, facts, things: p.things ?? 0, lists: 0 }, ...slowField() } };
						if (stop?.aborted || space !== null || entry.progress !== p) continue;
						const preview = await Promise.race([labels, new Promise<void>((go) => { wake = go; })]);
						wake = null;
						if (stop?.aborted || space !== null || entry.progress !== p) continue;
						if (preview instanceof Error) { space = preview; break; }
					}
					const lists = present.provisionalLists(early, looks, titleOf);
					const lead = lists[0];
					yield { ...base, named: named.map(thingOf), shared: p.shared ? present.sharedFacts(p.shared, p.single ?? new Map(), looks, null, theData) : [], lists, guess: lead?.key ?? null,
						status: { phase: 'reading', note: lead ? `${note} My first guess is ${lowerFirst(lead.title)}.` : note,
							read: { stage: p.stage, facts, things: p.things ?? 0, lists: lists.length }, ...slowField() } };
					if (p.index) prefetch([...p.index].sort((a, b) => (p.fame.get(b) ?? 0) - (p.fame.get(a) ?? 0)).slice(0, 300));
				}
				if (space === null && !stop?.aborted && entry.progress.stage === lastStage) await new Promise<void>((go) => { wake = go; });
				wake = null;
			} } finally { entry.listeners.delete(listener); stop?.removeEventListener('abort', listener); }
		}
		if (stop?.aborted) return;
		if (space instanceof Error) { yield { ...base, named: named.map(thingOf), status: { phase: 'error', note: 'I couldn’t finish this lookup. Your examples are saved in this page’s address, so you can try again in a minute.', slow: space.message } }; return; }

		const built = space;
		const outside = [...folded.evidence.answers.keys()].filter((id) => !built.at.has(id));
		const about = workOn(space);
		const extra = new Map(await Promise.all(outside.map(async (id) => {
			const pending = about.outside.get(id) ?? membershipOf(read, built, id);
			about.outside.set(id, pending);
			const known = await pending;
			if (known.size < built.lists.length && about.outside.get(id) === pending) about.outside.delete(id);
			return [id, known] as const;
		})));
		if (stop?.aborted) return;
		const state = decide(space, folded, extra) as FullDecision;
		about.decisions.set(JSON.stringify(commands), state);
		if (about.decisions.size > 8) about.decisions.delete(about.decisions.keys().next().value!);
		const before = commands.slice(0, -1);
		const previous = ['answer', 'rule', 'missing', 'drop', 'pick'].includes(commands.at(-1)?.t!) ? about.decisions.get(JSON.stringify(before)) ?? decide(space, fold(before), extra, { light: true }) : null;
		const loaded: Loaded = { looks, cells, offered: about.offered, typed };
		const meet = meeting(about.offered);
		await settle(() => present.unread(present.idsWanted(built, folded, state, previous, loaded, wording).filter((id) => !unanswered.has(id)), looks), meet, stop);
		if (stop?.aborted) return;
		const first = present.view(space, folded, state, previous, commands.at(-1), loaded, wording, slowNote());
		if (!about.prefetched) { about.prefetched = true; prefetch(present.likelyThings(space, state)); }
		yield first;
		const fetched = await settle(() => present.needs(built, folded, state, previous, loaded, wording), meet, stop);
		if (stop?.aborted) return;
		if (!fetched) return;
		const last = present.view(space, folded, state, previous, commands.at(-1), loaded, wording, slowNote());
		yield last;
	}

	async function search(text: string, named: string[]): Promise<Suggestion[]> {
		const hits = await read.searchNames(text, 8);
		if (hits instanceof Error) throw hits;
		const fresh = hits.filter((h) => !named.includes(h.id)) as (Hit & { id: ItemId })[];
		const known = new Map([...spaces.values()].flatMap((entry) => [...(entry.t === 'loading' ? entry.read.progress.known ?? [] : entry.space.known)]));
		const common = named.every((id) => known.has(id))
			? present.commonFacts(named.map((id) => known.get(id)!)).filter((f) => looks.get(f.v) && looks.get(f.p))
			: [];
		return present.suggestions(fresh, known, common, looks);
	}

	/** A run hears what a slow or failing service did while it ran, and says once that the service recovered. */
	async function* run(commands: Command[], stop?: AbortSignal, retry = false): AsyncGenerator<View> {
		let slow = '', recovered = false;
		const hear = (text: string, done: boolean) => { slow = text; recovered = done; };
		const slowNote = () => { const text = slow; if (recovered) { slow = ''; recovered = false; } return text; };
		hearing.add(hear);
		try { yield* views(commands, stop, slowNote, retry); } finally { hearing.delete(hear); }
	}

	return { run, search };
}
