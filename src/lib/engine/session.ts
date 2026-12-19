import * as Effect from 'effect/Effect';
import * as Match from 'effect/Match';
import * as Context from 'effect/Context';
import * as Layer from 'effect/Layer';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as PubSub from 'effect/PubSub';
import * as Cause from 'effect/Cause';
import { cache } from './cache.ts';
import { Network, Timing } from './net.ts';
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
import type { Filled, FoundLook, Path, TypedCell } from './wikidata.ts';
import type { TheData } from './words.ts';

const allRead = <T>(parts: (T | Error)[]): parts is T[] => !parts.some((part) => part instanceof Error);
const lookupFailure = (cause: Cause.Cause<never>) => {
	const error = Cause.squash(cause);
	return error instanceof Error ? error : new Error('List lookup failed', { cause: error });
};

type Update = Progress | Exit.Exit<Space | Error>;
interface Reading { progress: Progress; updates: PubSub.PubSub<Update>; done?: Exit.Exit<Space | Error> }
type SpaceEntry =
	| { _tag: 'loading'; read: Reading }
	| { _tag: 'ready' | 'backoff'; space: Space; pause: number }
	| { _tag: 'refreshing'; space: Space; read: Reading };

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

const makeSession = Effect.fnUntraced(function*(options: SessionOptions) {
	const owner = yield* Effect.scope;
	const { titleOf = null, theData = null } = options;
	const { client, listen } = yield* Network;
	const platform = yield* Timing;
	const read = createReader(client);
	const spaces = new Map<string, SpaceEntry>();
	const worked = new WeakMap<Space, Worked>();
	const workOn = (space: Space) => worked.get(space) ?? worked.set(space, { decisions: new Map(), outside: new Map(), offered: cache(owner), prefetched: false }).get(space)!;
	const looks = cache<string, FoundLook>(owner);
	const cells = new Map<string, Cache<string, Filled[]>>();
	const typed = cache<string, (Path | null)[]>(owner);
	const wording: Wording = { titleOf, theData };

	const spaceFor = Effect.fnUntraced(function*(named: string[], retry: boolean) {
		const key = [...named].sort().join(' ');
		const kept = spaces.get(key);
		const current = kept && Match.value(kept).pipe(
			Match.tag('loading', entry => entry.read),
			Match.tag('refreshing', entry => retry ? entry.read : entry.space),
			Match.tag('ready', 'backoff', entry => entry),
			Match.exhaustive
		);
		if (current && !('_tag' in current)) return current;
		if (current && (!current.space.gaps.length || (current._tag === 'backoff' && !retry))) return current.space;

		const updates = yield* PubSub.sliding<Update>({ capacity: 1, replay: 1 });
		const reading: Reading = { progress: { stage: 'start' }, updates };
		PubSub.publishUnsafe(updates, reading.progress);
		spaces.set(key, current ? { _tag: 'refreshing', space: current.space, read: reading } : { _tag: 'loading', read: reading });
		const build = buildSpace({ ...read, looks: cachedLooks }, named, progress => {
			reading.progress = progress;
			return Effect.asVoid(PubSub.publish(updates, reading.progress));
		});
		const finish = Effect.fnUntraced(function*(exit: Exit.Exit<Space | Error>) {
			reading.done = exit;
			const value = Exit.isSuccess(exit) ? exit.value : undefined;
			if (value && !(value instanceof Error) && (!current || lacking(value) !== lacking(current.space))) {
				spaces.set(key, { _tag: 'ready', space: value, pause: FIRST_PAUSE_MS });
			} else if (current && !(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause))) {
				const resting: SpaceEntry = { _tag: 'backoff', space: current.space, pause: current.pause * 2 };
				spaces.set(key, resting);
				const repair = Effect.gen(function*() {
					yield* Effect.catch(Effect.tryPromise(() => platform.wait(current.pause)), cause => Effect.sync(() => console.error('List repair timer failed', cause)));
					if (spaces.get(key) === resting) spaces.set(key, { ...resting, _tag: 'ready' });
				});
				yield* Effect.forkIn(Effect.interruptible(repair), owner, { startImmediately: true });
			} else spaces.delete(key);
			yield* PubSub.end(updates, exit);
		});
		yield* Effect.forkIn(Effect.onExit(build, exit => finish(exit)), owner, { startImmediately: true });
		// Ordinary answers can use the current list. An explicit retry waits for the replacement.
		return current && !retry ? current.space : reading;
	});

	// The ids whose look could not be read when it was last asked for. A run's first View does not wait for those again.
	const unanswered = new Set<string>();
	const lookUp = (ids: string[]) => looks.load(ids.filter(x => Boolean(x)), Effect.fnUntraced(function*(missing) {
		const found = yield* read.looks(missing);
		for (const id of missing) if (found.has(id)) unanswered.delete(id); else unanswered.add(id);
		return (id) => found.get(id);
	}));

	const prefetch = (ids: string[]) => Effect.forkIn(Effect.catchCause(lookUp(ids), cause =>
		Effect.sync(() => { if (!Cause.hasInterruptsOnly(cause)) console.error('Label prefetch failed', lookupFailure(cause)); })), owner, { startImmediately: true });

	const cachedLooks = Effect.fnUntraced(function*(ids: string[]) {
		yield* lookUp(ids);
		const found = new Map<string, FoundLook>();
		for (const id of ids) {
			const look = looks.get(id);
			if (look) found.set(id, look);
		}
		return found;
	});

	const cellMeaning = Effect.fnUntraced(function*(text: string): Effect.fn.Return<TypedCell | null | Error> {
		const t = String(text).trim();
		if (/^-?\d{1,4}$/.test(t)) return { kind: 'year', year: Number(t) };
		const hits = yield* read.searchNames(t, 3);
		if (hits instanceof Error) return hits;
		return hits.length ? { kind: 'item', id: hits[0].id } : null;
	});

	/**
	 * Starts the read a need asks for, unless it is under way, and settles when that read has ended. What could not be
	 * read is not kept, so the need stays and a later run meets it. The columns a list is offered are kept in `offered`.
	 */
	const meeting = (offered: Cache<string, Offered[]>) => (need: Need, round: Need[]): Effect.Effect<void> => {
		return Match.value(need).pipe(
			Match.tag('typed', need => {
				return typed.load([need.key], Effect.fnUntraced(function*() {
					const rows = yield* Effect.all(need.rows.map(Effect.fnUntraced(function*({ id, texts }) {
						const cells = yield* Effect.forEach(texts, text => cellMeaning(text), { concurrency: 'unbounded' });
						return allRead(cells) ? { id, cells } : new Error('a typed detail could not be looked up');
					})), { concurrency: 'unbounded' });
					if (!allRead(rows)) return () => undefined;
					const columns = yield* read.columns(rows);
					return () => (columns instanceof Error ? undefined : columns.map((c) => c.candidates[0] ?? null));
				}));
			}),
			Match.tag('cells', need => {
				const column = cells.get(need.key) ?? cells.set(need.key, cache(owner)).get(need.key)!;
				return column.load(need.ids, missing => Effect.map(read.fill(missing, need.path), filled => id => filled.get(id)));
			}),
			Match.tag('offered', need => {
				// The offered columns arrive with their names, so a View never shows one it cannot name.
				return offered.load([need.list], Effect.fnUntraced(function*() {
					// Coalesce same-turn reads even if a failed label batch has already left the cache.
					// A later network answer can retry the missing properties.
					let shared = round.find(item => item._tag === 'looks');
					if (shared) yield* Effect.forkChild(Effect.map(Effect.yieldNow, () => { shared = undefined; }), { startImmediately: true });
					const common = yield* read.commonProperties(need.sample);
					if (common instanceof Error) return () => undefined;
					const columns = present.offeredFrom(common, need);
					yield* lookUp(columns.map(x => x.p).filter(id => !shared?.ids.includes(id)));
					return () => columns;
				}));
			}),
			Match.tag('looks', need => lookUp(need.ids)),
			Match.exhaustive
		);
	};

	/**
	 * Reads what a View still waits for, round by round, since what arrives can show that more is needed: a name can
	 * make two facts read the same, and then another fact is shown in the place of one. It ends when nothing is needed,
	 * when a round would ask what the last one asked, so that what a service refused is not asked for twice, or after
	 * three rounds. Says whether it read anything.
	 */
	const settle = Effect.fnUntraced(function*<N>(waitsFor: () => N[], meet: (need: N, round: N[]) => Effect.Effect<void>): Effect.fn.Return<boolean> {
		let asked = '';
		for (let round = 0; round < 3; round++) {
			const needs = waitsFor();
			if (!needs.length || JSON.stringify(needs) === asked) return round > 0;
			asked = JSON.stringify(needs);
			yield* Effect.forEach(needs, need => meet(need, needs), { concurrency: 'unbounded', discard: true });
		}
		return true;
	});

	type Emit = (view: View) => Effect.Effect<void>;
	const views = Effect.fnUntraced(function*(commands: Command[], slowNote: () => string, retry: boolean, emit: Emit) {
		const slowField = () => { const text = slowNote(); return text ? { slow: text } : {}; };
		const folded = fold(commands);
		const { named } = folded;
		const base: Omit<View, 'status'> = { named: [], shared: [], lists: [], other: 0, guess: null, question: null, table: { columns: [], rows: [], offered: [], more: 0 }, change: null, query: null };
		const thingOf = (id: ItemId): Thing => ({ id, label: looks.get(id) ? looks.get(id)!.label || 'Unnamed thing' : id, description: looks.get(id)?.description ?? '' });
		if (named.length === 0) return yield* emit({ ...base, status: { phase: 'empty', note: 'Name two things on your list.' } });
		if (named.length === 1) yield* lookUp(named);
		if (named.length === 1) return yield* emit({ ...base, named: named.map(x => thingOf(x)), status: { phase: 'naming', note: `Name one more thing on the same list as ${thingOf(named[0]).label}.` } });

		const entry = yield* spaceFor(named, retry);
		let space: Space | Error;
		if (!('updates' in entry)) space = entry;
		else {
			const subscription = yield* PubSub.subscribe(entry.updates);
			const next = PubSub.take(subscription);
			const names = named.map((id) => thingOf(id).label);
			const both = names.length === 2 ? `${names[0]} and ${names[1]}` : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
			let lastStage = '';
			let pending: Update | undefined;
			while (true) {
				const p: Update = entry.done ?? pending ?? (yield* next);
				pending = undefined;
				if (Exit.isExit(p)) {
					if (Exit.isFailure(p) && Cause.hasInterruptsOnly(p.cause)) return yield* Effect.failCause(p.cause);
					space = Exit.isFailure(p) ? lookupFailure(p.cause) : p.value;
					break;
				}
				if (p.stage !== lastStage) {
					lastStage = p.stage;
					const facts = p.shared?.length ?? 0;
					const note = !p.shared ? `Reading what ${both} have in common.` : p.stage === 'testing' ? `Reading what ${both} have in common. ${facts} facts, ${p.things} things to check.` : `Reading what ${both} have in common. ${facts} facts so far.`;
					// A missing name blocks the category lookup. Don't present a provisional
					// guess or retry those names in a speculative batch before repair.
					const previewable = !named.some(id => unanswered.has(id));
					const early = p.provisional && previewable ? p.provisional() : [];
					const inLists = early.flatMap((l) => [...l.facts.flatMap((f) => (f.kind === 'item' ? [f.p, f.v] : [f.p])), ...(l.kind ? [l.kind.v] : [])]);
					// Progress belongs to the read. Only the preview needs names for its facts.
					if (p.shared) {
						const labels = yield* Effect.forkChild(settle(() => present.unread([...inLists, ...present.sharedIds(p.shared, p.single ?? new Map(), looks, null, theData)], looks), (need) => lookUp(need.ids)), { startImmediately: true });
						yield* emit({ ...base, named: named.map(x => thingOf(x)), status: { phase: 'reading', note,
							read: { stage: p.stage, facts, things: p.things ?? 0, lists: 0 }, ...slowField() } });
						if (entry.done || entry.progress !== p) continue;
						const preview = yield* Effect.raceFirst(next, Fiber.await(labels));
						if (Exit.isExit(preview) && Exit.isFailure<Space | Error | boolean, never>(preview) && !entry.done && entry.progress === p) {
							if (Cause.hasInterruptsOnly(preview.cause)) return yield* Effect.failCause(preview.cause);
							space = lookupFailure(preview.cause);
							break;
						}
						pending = Exit.isExit(preview) ? undefined : preview;
						if (pending || entry.done || entry.progress !== p) continue;
					}
					const lists = present.provisionalLists(early, looks, titleOf);
					const lead = lists[0];
					yield* emit({ ...base, named: named.map(x => thingOf(x)), shared: p.shared ? present.sharedFacts(p.shared, p.single ?? new Map(), looks, null, theData) : [], lists, guess: lead?.key ?? null,
						status: { phase: 'reading', note: lead ? `${note} My first guess is ${lowerFirst(lead.title)}.` : note,
							read: { stage: p.stage, facts, things: p.things ?? 0, lists: lists.length }, ...slowField() } });
					if (p.index && previewable) yield* prefetch([...p.index].sort((a, b) => (p.fame.get(b) ?? 0) - (p.fame.get(a) ?? 0)).slice(0, 300));
				}
			}
		}
		if (space instanceof Error) return yield* emit({ ...base, named: named.map(x => thingOf(x)), status: { phase: 'error', note: 'I couldn’t finish this lookup. Your examples are saved in this page’s address, so you can try again in a minute.', slow: space.message } });

		const built = space;
		const outside = [...folded.evidence.answers.keys()].filter((id) => !built.at.has(id));
		const about = workOn(space);
		const extra = new Map(yield* Effect.all(outside.map(Effect.fnUntraced(function*(id) {
			const pending = about.outside.get(id) ?? Fiber.join(yield* Effect.forkIn(membershipOf(read, built, id), owner));
			about.outside.set(id, pending);
			const known = yield* pending;
			if (known.size < built.lists.length && about.outside.get(id) === pending) about.outside.delete(id);
			return [id, known] satisfies [string, Map<string, boolean>];
		})), { concurrency: 'unbounded' }));
		const state = decide(space, folded, extra);
		about.decisions.set(JSON.stringify(commands), state);
		if (about.decisions.size > 8) about.decisions.delete(about.decisions.keys().next().value!);
		const before = commands.slice(0, -1);
		const previous = ['answer', 'rule', 'missing', 'drop', 'pick'].includes(commands.at(-1)?._tag!) ? about.decisions.get(JSON.stringify(before)) ?? decide(space, fold(before), extra, { light: true }) : null;
		const loaded: Loaded = { looks, cells, offered: about.offered, typed };
		const meet = meeting(about.offered);
		yield* settle(() => present.unread(present.idsWanted(built, folded, state, previous, loaded, wording).filter((id) => !unanswered.has(id)), looks), meet);
		const first = present.view(space, folded, state, previous, commands.at(-1), loaded, wording, slowNote());
		if (!about.prefetched) { about.prefetched = true; yield* prefetch(present.likelyThings(space, state)); }
		yield* emit(first);
		const fetched = yield* settle(() => present.needs(built, folded, state, previous, loaded, wording), meet);
		if (!fetched) return;
		const last = present.view(space, folded, state, previous, commands.at(-1), loaded, wording, slowNote());
		yield* emit(last);
	});

	const search = Effect.fnUntraced(function*(text: string, named: ItemId[]): Effect.fn.Return<Suggestion[], Error> {
		const hits = yield* read.searchNames(text, 8);
		if (hits instanceof Error) return yield* Effect.fail(hits);
		const fresh = hits.filter(h => !named.some(id => id === h.id));
		const known = new Map([...spaces.values()].flatMap((entry) => [...(entry._tag === 'loading' ? entry.read.progress.known ?? [] : entry.space.known)]));
		const common = named.every((id) => known.has(id))
			? present.commonFacts(named.map((id) => known.get(id)!)).filter((f) => looks.get(f.v) && looks.get(f.p))
			: [];
		return present.suggestions(fresh, known, common, looks);
	});

	/** A run hears what a slow or failing service did while it ran, and says once that the service recovered. */
	const run = Effect.fnUntraced(function*(commands: Command[], retry: boolean, emit: Emit) {
		let slow = '', recovered = false;
		const hear = (text: string, done: boolean) => { slow = text; recovered = done; };
		const slowNote = () => { const text = slow; if (recovered) { slow = ''; recovered = false; } return text; };
		yield* listen(hear);
		yield* views(commands, slowNote, retry, emit);
	});

	return { run, search };
});

export type EngineSession = Effect.Success<ReturnType<typeof makeSession>>;

export class Session extends Context.Service<Session, EngineSession>()('venn/Session') {
	static layer(options: SessionOptions) {
		return Layer.provide(Layer.effect(this, makeSession(options)), Network.layer);
	}
}

export const createSession = Effect.fnUntraced(function*({ fetch, ...timing }: Platform, options: SessionOptions = {}) {
	const layer = Layer.provide(Session.layer(options), Layer.succeed(Timing, timing));
	const context = yield* Effect.provideService(Layer.build(layer), FetchHttpClient.Fetch, fetch);
	return Context.get(context, Session);
});
