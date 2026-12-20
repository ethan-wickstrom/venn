import * as Effect from 'effect/Effect';
import * as Match from 'effect/Match';
import * as Layer from 'effect/Layer';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Option from 'effect/Option';
import * as PubSub from 'effect/PubSub';
import * as Pull from 'effect/Pull';
import * as Schedule from 'effect/Schedule';
import type * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as Cause from 'effect/Cause';
import { cache } from './cache.ts';
import { Session } from './tag.ts';
import { Network, type Failure } from './net.ts';
import { createReader } from './wikidata.ts';
import { buildSpace, membershipOf } from './space.ts';
import { decide } from './decide.ts';
import { fold } from './fold.ts';
import { present } from './view.ts';
import { lowerFirst } from './words.ts';
import type { Command, ItemId, Suggestion, Thing, View } from '../contract.ts';
import type { Cache } from './cache.ts';
import type { FullDecision } from './decide.ts';
import type { Known } from './facts.ts';
import type { Progress, Space } from './space.ts';
import type { Loaded, Need, Offered, TitleOf, Wording } from './view.ts';
import type { Brought, Filled, FoundLook, Path, TypedCell } from './wikidata.ts';
import type { TheData } from './words.ts';

const lookupFailure = (cause: Cause.Cause<unknown>) => {
	const error = Cause.squash(cause);
	return error instanceof Error ? error : new Error('List lookup failed', { cause: error });
};


/** Where one read of a space stands: under way, or how it ended. */
type ReadState =
	| { readonly _tag: 'reading'; readonly progress: Progress }
	| { readonly _tag: 'read'; readonly space: Space }
	| { readonly _tag: 'failed' | 'stopped'; readonly cause: Cause.Cause<Failure> };
type Reading = SubscriptionRef.SubscriptionRef<ReadState>;
/** Waits as long as a space is left alone after a read of it that brought nothing new. Each wait is twice the last. */
type Rest = Effect.Effect<void>;
type SpaceEntry =
	| { readonly _tag: 'loading'; readonly read: Reading }
	| { readonly _tag: 'ready' | 'resting'; readonly space: Space; readonly rest: Rest }
	| { readonly _tag: 'refreshing'; readonly space: Space; readonly rest: Rest; readonly read: Reading };
/** What a run is given for its space: one at hand, or a read to follow. */
type Found = { readonly _tag: 'space'; readonly space: Space } | { readonly _tag: 'reading'; readonly read: Reading };

/** Ten seconds the first time a space is left alone, then twenty, and so on. */
const rests: Effect.Effect<Rest> = Effect.map(Schedule.toStepWithSleep(Schedule.exponential('10 seconds')), (step): Rest =>
	Effect.asVoid(Pull.catchDone(Effect.suspend(() => step(undefined)), () => Effect.void)));

const ended = (exit: Exit.Exit<Space, Failure>): Exclude<ReadState, { _tag: 'reading' }> => Exit.match(exit, {
	onSuccess: (space) => ({ _tag: 'read', space }),
	onFailure: (cause) => ({ _tag: Cause.hasInterruptsOnly(cause) ? 'stopped' : 'failed', cause })
});

/** What a space lacks, as one text, so that two reads that lack the same things give the same text. */
const lacking = (space: Space) => space.gaps.map((gap) => JSON.stringify(gap)).sort().join('\n');

/** What the session worked out about one space. It is found by the space, so it goes when another read takes the space's place. */
interface Worked { decisions: Map<string, FullDecision>; outside: Map<string, ReturnType<typeof membershipOf>>; offered: Cache<string, Offered[], Failure>; prefetched: boolean }

export interface SessionOptions {
	titleOf?: TitleOf;
	/** Which names take "the", from the page's titles data. */
	theData?: TheData;
}

const makeSession = Effect.fn('Session.make')(function*(options: SessionOptions = {}) {
	const owner = yield* Effect.scope;
	const { titleOf = null, theData = null } = options;
	const network = yield* Network;
	const read = createReader(network);
	const spaces = new Map<string, SpaceEntry>();
	const worked = new WeakMap<Space, Worked>();
	const workOn = (space: Space) => worked.get(space) ?? worked.set(space, { decisions: new Map(), outside: new Map(), offered: cache(owner), prefetched: false }).get(space)!;
	const looks = cache<string, FoundLook>(owner);
	const cells = new Map<string, Cache<string, Filled[], Failure>>();
	const typed = cache<string, (Path | null)[], Failure>(owner);
	const wording: Wording = { titleOf, theData };

	/** Starts a read of a space. A read that brought something new takes the old one's place, else the old one rests. */
	const readSpace = Effect.fnUntraced(function*(key: string, named: string[], kept: Extract<SpaceEntry, { _tag: 'ready' | 'resting' }> | undefined): Effect.fn.Return<Reading> {
		const reading = yield* SubscriptionRef.make<ReadState>({ _tag: 'reading', progress: { stage: 'start' } });
		spaces.set(key, kept ? { _tag: 'refreshing', space: kept.space, rest: kept.rest, read: reading } : { _tag: 'loading', read: reading });
		const build = buildSpace({ ...read, looks: cachedLooks }, named, progress => SubscriptionRef.set(reading, { _tag: 'reading', progress }));
		const finish = Effect.fnUntraced(function*(exit: Exit.Exit<Space, Failure>) {
			const end = ended(exit);
			const space = end._tag === 'read' ? end.space : undefined;
			if (space && (!kept || lacking(space) !== lacking(kept.space))) {
				spaces.set(key, { _tag: 'ready', space, rest: yield* rests });
			} else if (kept && end._tag !== 'stopped') {
				// An interrupted read says nothing about the services, so it never starts a rest.
				const resting: SpaceEntry = { _tag: 'resting', space: kept.space, rest: kept.rest };
				spaces.set(key, resting);
				yield* Effect.forkIn(Effect.interruptible(Effect.andThen(kept.rest, Effect.sync(() => {
					if (spaces.get(key) === resting) spaces.set(key, { ...resting, _tag: 'ready' });
				}))), owner, { startImmediately: true });
			} else spaces.delete(key);
			yield* SubscriptionRef.set(reading, end);
		});
		yield* Effect.forkIn(Effect.onExit(build, exit => finish(exit)), owner, { startImmediately: true });
		return reading;
	});

	const spaceFor = Effect.fnUntraced(function*(named: string[], retry: boolean): Effect.fn.Return<Found> {
		const key = [...named].sort().join(' ');
		const kept = spaces.get(key);
		const following = (reading: Reading): Found => ({ _tag: 'reading', read: reading });
		const at = (space: Space): Found => ({ _tag: 'space', space });
		if (!kept) return following(yield* readSpace(key, named, undefined));
		return yield* Match.value(kept).pipe(
			Match.tag('loading', entry => Effect.succeed(following(entry.read))),
			// A retry joins the refresh under way. Ordinary answers use the current list.
			Match.tag('refreshing', entry => Effect.succeed(retry ? following(entry.read) : at(entry.space))),
			Match.tag('ready', 'resting', entry => !entry.space.gaps.length || (entry._tag === 'resting' && !retry)
				? Effect.succeed(at(entry.space))
				// An explicit retry waits for the replacement.
				: Effect.map(readSpace(key, named, entry), reading => retry ? following(reading) : at(entry.space))),
			Match.exhaustive
		);
	});

	// The ids whose look could not be read when it was last asked for. A run's first View does not wait for those again.
	const unanswered = new Set<string>();
	const lookUp = (ids: string[]) => looks.load(ids.filter(x => Boolean(x)), Effect.fnUntraced(function*(missing) {
		const found = (yield* read.looks(missing)).got;
		for (const id of missing) if (found.has(id)) unanswered.delete(id); else unanswered.add(id);
		return (id) => found.get(id);
	}));

	const prefetch = (ids: string[]) => Effect.forkIn(Effect.catchCause(lookUp(ids), cause =>
		Effect.sync(() => { if (!Cause.hasInterruptsOnly(cause)) console.error('Label prefetch failed', lookupFailure(cause)); })), owner, { startImmediately: true });

	/** The looks a space read asks for, through the session's cache. What no read brought is the read's gap. */
	const cachedLooks = Effect.fnUntraced(function*(ids: string[]): Effect.fn.Return<Brought<Map<string, FoundLook>>> {
		yield* lookUp(ids);
		const found = new Map<string, FoundLook>();
		for (const id of ids) {
			const look = looks.get(id);
			if (look) found.set(id, look);
		}
		const lacked = ids.filter((id) => !found.has(id));
		return { got: found, gaps: lacked.length ? [{ what: 'looks', of: lacked }] : [] };
	});

	const cellMeaning = Effect.fnUntraced(function*(text: string): Effect.fn.Return<TypedCell | null, Failure> {
		const t = String(text).trim();
		if (/^-?\d{1,4}$/.test(t)) return { kind: 'year', year: Number(t) };
		const hits = yield* read.searchNames(t, 3);
		return hits.length ? { kind: 'item', id: hits[0].id } : null;
	});

	/**
	 * Starts the read a need asks for, unless it is under way, and settles when that read has ended. What could not be
	 * read is not kept, so the need stays and a later run meets it, and the failure goes to the run. The columns a list is
	 * offered are kept in `offered`.
	 */
	const meeting = (offered: Cache<string, Offered[], Failure>) => (need: Need, round: Need[]): Effect.Effect<void, Failure> => {
		return Match.value(need).pipe(
			Match.tag('typed', need => {
				return typed.load([need.key], Effect.fnUntraced(function*(): Effect.fn.Return<() => (Path | null)[], Failure> {
					const rows = yield* Effect.forEach(need.rows, ({ id, texts }) =>
						Effect.map(Effect.forEach(texts, text => cellMeaning(text), { concurrency: 'unbounded' }), cells => ({ id, cells })), { concurrency: 'unbounded' });
					const columns = yield* read.columns(rows);
					return () => columns.map((c) => c.candidates[0] ?? null);
				}));
			}),
			Match.tag('cells', need => {
				const column = cells.get(need.key) ?? cells.set(need.key, cache(owner)).get(need.key)!;
				return column.load(need.ids, missing => Effect.map(read.fill(missing, need.path), filled => id => filled.get(id)));
			}),
			Match.tag('offered', need => {
				// The offered columns arrive with their names, so a View never shows one it cannot name.
				return offered.load([need.list], Effect.fnUntraced(function*(): Effect.fn.Return<() => Offered[], Failure> {
					// Coalesce same-turn reads even if a failed label batch has already left the cache.
					// A later network answer can retry the missing properties.
					let shared = round.find(item => item._tag === 'looks');
					if (shared) yield* Effect.forkChild(Effect.map(Effect.yieldNow, () => { shared = undefined; }), { startImmediately: true });
					const common = yield* read.commonProperties(need.sample);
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
	const views = Effect.fnUntraced(function*(commands: Command[], slowNote: Effect.Effect<string>, fault: (failure: Failure) => Effect.Effect<void>, retry: boolean, emit: Emit): Effect.fn.Return<void> {
		const slowField = Effect.map(slowNote, (text) => text ? { slow: text } : {});
		const folded = fold(commands);
		const { named } = folded;
		const base: Omit<View, 'status'> = { named: [], shared: [], lists: [], other: 0, guess: null, question: null, table: { columns: [], rows: [], offered: [], more: 0 }, change: null, query: null };
		const thingOf = (id: ItemId): Thing => ({ id, label: looks.get(id) ? looks.get(id)!.label || 'Unnamed thing' : id, description: looks.get(id)?.description ?? '' });
		if (named.length === 0) return yield* emit({ ...base, status: { phase: 'empty', note: 'Name two things on your list.' } });
		if (named.length === 1) yield* lookUp(named);
		if (named.length === 1) return yield* emit({ ...base, named: named.map(x => thingOf(x)), status: { phase: 'naming', note: `Name one more thing on the same list as ${thingOf(named[0]).label}.` } });

		const found = yield* spaceFor(named, retry);
		const names = named.map((id) => thingOf(id).label);
		const both = names.length === 2 ? `${names[0]} and ${names[1]}` : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
		/** Shows a read's progress until it ends, and gives what it read. */
		const follow = Effect.fnUntraced(function*(reading: Reading): Effect.fn.Return<Space, Failure> {
			/** The read's state once it is no longer `seen`. The read always ends, so this always settles. */
			const after = (seen: ReadState): Effect.Effect<ReadState> => Effect.flatMap(
				Stream.runHead(Stream.filter(SubscriptionRef.changes(reading), (now) => now !== seen)),
				(head) => Option.match(head, { onNone: () => Effect.never, onSome: (now) => Effect.succeed(now) })
			);
			let lastStage = '';
			let state = yield* SubscriptionRef.get(reading);
			while (true) {
				if (state._tag !== 'reading') return yield* Match.value(state).pipe(
					Match.tag('read', (end) => Effect.succeed(end.space)),
					Match.tag('failed', 'stopped', (end) => Effect.failCause(end.cause)),
					Match.exhaustive
				);
				const p = state.progress;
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
							read: { stage: p.stage, facts, things: p.things ?? 0, lists: 0 }, ...(yield* slowField) } });
						// The preview waits for its names, unless the read moves on first.
						const first = yield* Effect.raceFirst(
							Effect.map(after(state), (next) => ({ _tag: 'moved' as const, next })),
							Effect.map(Fiber.await(labels), (exit) => ({ _tag: 'named' as const, exit }))
						);
						const now = first._tag === 'moved' ? first.next : yield* SubscriptionRef.get(reading);
						if (now !== state) { state = now; continue; }
						if (first._tag === 'named' && Exit.isFailure(first.exit)) return yield* Effect.failCause(first.exit.cause);
					}
					const lists = present.provisionalLists(early, looks, titleOf);
					const lead = lists[0];
					yield* emit({ ...base, named: named.map(x => thingOf(x)), shared: p.shared ? present.sharedFacts(p.shared, p.single ?? new Map(), looks, null, theData) : [], lists, guess: lead?.key ?? null,
						status: { phase: 'reading', note: lead ? `${note} My first guess is ${lowerFirst(lead.title)}.` : note,
							read: { stage: p.stage, facts, things: p.things ?? 0, lists: lists.length }, ...(yield* slowField) } });
					if (p.index && previewable) yield* prefetch([...p.index].sort((a, b) => (p.fame.get(b) ?? 0) - (p.fame.get(a) ?? 0)).slice(0, 300));
				}
				state = yield* after(state);
			}
		});
		const outcome = yield* Effect.exit(found._tag === 'space' ? Effect.succeed(found.space) : follow(found.read));
		if (Exit.isFailure(outcome)) {
			// A read stopped by interruption stops the run that follows it.
			if (Cause.hasInterruptsOnly(outcome.cause)) return yield* Effect.interrupt;
			return yield* emit({ ...base, named: named.map(x => thingOf(x)), status: { phase: 'error', note: 'I couldn’t finish this lookup. Your examples are saved in this page’s address, so you can try again in a minute.', slow: lookupFailure(outcome.cause).message } });
		}
		const space = outcome.value;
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
		// What a need could not read stays unread, and the run says so in the View it shows.
		const meet = (need: Need, round: Need[]) => Effect.catch(meeting(about.offered)(need, round), fault);
		yield* settle(() => present.unread(present.idsWanted(built, folded, state, previous, loaded, wording).filter((id) => !unanswered.has(id)), looks), meet);
		const first = present.view(space, folded, state, previous, commands.at(-1), loaded, wording, yield* slowNote);
		if (!about.prefetched) { about.prefetched = true; yield* prefetch(present.likelyThings(space, state)); }
		yield* emit(first);
		const fetched = yield* settle(() => present.needs(built, folded, state, previous, loaded, wording), meet);
		if (!fetched) return;
		const last = present.view(space, folded, state, previous, commands.at(-1), loaded, wording, yield* slowNote);
		yield* emit(last);
	});

	const search = Effect.fn('Session.search')(function*(text: string, named: ItemId[]): Effect.fn.Return<Suggestion[], Failure> {
		const hits = yield* read.searchNames(text, 8);
		const fresh = hits.filter(h => !named.some(id => id === h.id));
		const known = new Map<string, Known>();
		for (const entry of spaces.values()) {
			const from = entry._tag === 'loading' ? yield* SubscriptionRef.get(entry.read) : { _tag: 'read' as const, space: entry.space };
			const things = Match.value(from).pipe(
				Match.tag('reading', (now) => now.progress.known),
				Match.tag('read', (now) => now.space.known),
				Match.tag('failed', 'stopped', () => undefined),
				Match.exhaustive
			);
			for (const [id, thing] of things ?? []) known.set(id, thing);
		}
		const common = named.every((id) => known.has(id))
			? present.commonFacts(named.map((id) => known.get(id)!)).filter((f) => looks.get(f.v) && looks.get(f.p))
			: [];
		return present.suggestions(fresh, known, common, looks);
	});

	/** A run hears what a slow or failing service did while it ran, and says once that the service recovered. */
	const run = Effect.fn('Session.run')(function*(commands: Command[], retry: boolean, emit: Emit): Effect.fn.Return<void, never, Scope.Scope> {
		// The subscription belongs to the run's scope, so a run hears only what happened while it ran.
		const notices = yield* PubSub.subscribe(network.notices);
		let slow = '', recovered = false;
		const slowNote = Effect.gen(function*() {
			for (const notice of yield* PubSub.takeUpTo(notices, Number.MAX_SAFE_INTEGER)) {
				slow = notice.text;
				recovered = Match.value(notice).pipe(Match.tag('Slow', () => false), Match.tag('Recovered', () => true), Match.exhaustive);
			}
			const text = slow;
			if (recovered) { slow = ''; recovered = false; }
			return text;
		});
		const fault = (failure: Failure) => Effect.sync(() => {
			slow = Match.value(failure).pipe(
				Match.tag('TooSlow', () => 'One lookup took too long. I’m continuing with the answers I have.'),
				Match.tag('Transport', 'InvalidAnswer', 'Paused', () => 'One lookup failed. I’m continuing with the answers I have.'),
				Match.exhaustive
			);
			recovered = false;
		});
		yield* views(commands, slowNote, fault, retry, emit);
	});

	return { run, search };
});

export type EngineSession = Effect.Success<ReturnType<typeof makeSession>>;

export { Session };

/** A session on the Network its caller provides, under the one Session tag that tag.ts holds. */
export const layer = (options: SessionOptions = {}) => Layer.effect(Session, makeSession(options));

/** A session that lives as long as the scope it is made in, on the Network its caller provides. */
export const createSession = makeSession;
