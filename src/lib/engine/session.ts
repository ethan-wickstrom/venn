import * as Arr from 'effect/Array';
import * as Cause from 'effect/Cause';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Equal from 'effect/Equal';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Function from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as PubSub from 'effect/PubSub';
import * as Pull from 'effect/Pull';
import * as Ref from 'effect/Ref';
import * as Result from 'effect/Result';
import * as Schedule from 'effect/Schedule';
import type * as Scope from 'effect/Scope';
import * as Str from 'effect/String';
import type { Command, ItemId, Suggestion, Thing, View } from '../contract.ts';
import { cache, type Cache } from './cache.ts';
import { decide, type FullDecision } from './decide.ts';
import { InvalidAnswer, toFailure, type Failure, type FailureReason } from './errors.ts';
import type { Fact, Known } from './facts.ts';
import { fold } from './fold.ts';
import { Network } from './net.ts';
import { buildSpace, membershipOf, type Progress, type ProvisionalList, type Space } from './space.ts';
import { Session } from './tag.ts';
import { present, Wording, type Loaded, type Need, type Offered } from './view.ts';
import { Wikidata, type Brought, type Filled, type FoundLook, type Gap, type Path, type TypedCell } from './wikidata.ts';
import { lowerFirst } from './words.ts';

const lookupFailure = (cause: Cause.Cause<unknown>) => {
	const error = Cause.squash(cause);
	return error instanceof Error ? error : new Error('List lookup failed', { cause: error });
};

/** Where one read of a space stands: under way, or how it ended. */
type ReadState =
	| { readonly _tag: 'reading'; readonly progress: Progress }
	| { readonly _tag: 'read'; readonly space: Space }
	| { readonly _tag: 'failed'; readonly failure: FailureReason }
	| { readonly _tag: 'died'; readonly cause: Cause.Cause<never> }
	| { readonly _tag: 'stopped' };
interface Reading {
	readonly get: Effect.Effect<ReadState>;
	readonly set: (value: ReadState) => Effect.Effect<void>;
	readonly after: (seen: ReadState) => Effect.Effect<ReadState>;
}
const makeReading = Effect.fnUntraced(function*(initial: ReadState): Effect.fn.Return<Reading> {
	const next = yield* Deferred.make<ReadState>();
	const current = yield* Ref.make({ value: initial, next });
	const set = Effect.fnUntraced(function*(value: ReadState): Effect.fn.Return<void> {
		const fresh = yield* Deferred.make<ReadState>();
		const previous = yield* Ref.getAndSet(current, { value, next: fresh });
		yield* Deferred.succeed(previous.next, value);
	}, Effect.uninterruptible);
	return {
		get: Ref.get(current).pipe(Effect.map((entry) => entry.value)),
		set,
		after: (seen: ReadState) => Ref.get(current).pipe(Effect.flatMap((entry) =>
			entry.value === seen ? Deferred.await(entry.next) : Effect.succeed(entry.value)
		))
	};
});
/** Waits as long as a space is left alone after a read of it that brought nothing new. Each wait is twice the last. */
type Kept = { readonly _tag: 'ready' | 'resting'; readonly space: Space; readonly rest: Effect.Effect<void> };
type SpaceEntry =
	| { readonly _tag: 'loading'; readonly read: Reading }
	| Kept
	| { readonly _tag: 'refreshing'; readonly space: Space; readonly rest: Rest; readonly read: Reading };
/** What a run is given for its space: one at hand, or a read to follow. */
type Found = { readonly _tag: 'space'; readonly space: Space } | { readonly _tag: 'reading'; readonly read: Reading };
/** Notice state for a run: quiet, still showing a slow/failure note, or showing a one-shot recovery note. */
type NoticeState =
	| { readonly _tag: 'quiet' }
	| { readonly _tag: 'slow'; readonly text: string }
	| { readonly _tag: 'recovered'; readonly text: string };

type Rest = Effect.Effect<void>;
/** Ten seconds the first time a space is left alone, then twenty, and so on. A rest's step takes no input. */
const rests: Effect.Effect<Rest> = Schedule.exponential('10 seconds').pipe(
	Schedule.toStepWithSleep,
	Effect.map((step): Rest => Effect.suspend(() => step(void 0)).pipe(Pull.catchDone(() => Effect.void), Effect.asVoid))
);

const ended = (exit: Exit.Exit<Space, Failure>): Exclude<ReadState, { _tag: 'reading' }> => Exit.match(exit, {
	onSuccess: (space) => ({ _tag: 'read', space }),
	onFailure: (cause) => Cause.hasInterruptsOnly(cause)
		? { _tag: 'stopped' }
		: Cause.findError(cause).pipe(Result.match({
			onSuccess: (failure) => ({ _tag: 'failed', failure }),
			onFailure: (died) => ({ _tag: 'died', cause: died })
		}))
});

/** Gaps in one order, so that two reads that lack the same things compare equal. */
const gapOrder: Order.Order<Gap> = Order.combine(
	Order.mapInput(Order.String, (gap: Gap) => gap.what),
	Order.mapInput(Arr.makeOrder(Order.String), (gap: Gap) => gap.of)
);
const gapListOrder: Order.Order<ReadonlyArray<Gap>> = Arr.makeOrder(gapOrder);
/** Whether two reads of a space lack the same things, regardless of the failure reason. */
const sameGaps = (a: ReadonlyArray<Gap>, b: ReadonlyArray<Gap>) => gapListOrder(Arr.sort(a, gapOrder), Arr.sort(b, gapOrder)) === 0;

/** The last command's kinds that answer the question on screen, so the View can say what changed since it. */
const ANSWERING: ReadonlySet<Command['_tag']> = new Set(['answer', 'rule', 'missing', 'drop', 'pick']);
/** How many decisions a space keeps, the oldest going first. */
const KEPT_DECISIONS = 8;

/** A decision and the commands it was made for. */
interface Decided { readonly commands: ReadonlyArray<Command>; readonly decision: FullDecision }

/** What the session worked out about one space. It is found by the space, so it goes when another read takes the space's place. */
interface Worked { decisions: Array<Decided>; outside: Map<ItemId, Effect.Effect<Map<string, boolean>>>; offered: Cache<string, ReadonlyArray<Offered>, Failure>; prefetched: boolean }

const makeSession = Effect.fn('Session.make')(function*() {
	const owner = yield* Effect.scope;
	const network = yield* Network;
	const read = yield* Wikidata;
	const wording = yield* Wording;
	const { titleOf, theData } = wording;
	const spaces = new Map<string, SpaceEntry>();
	const worked = new WeakMap<Space, Worked>();
	const workOn = (space: Space): Worked => {
		const known = worked.get(space);
		if (known !== undefined) return known;
		const fresh: Worked = { decisions: [], outside: new Map(), offered: cache(owner), prefetched: false };
		worked.set(space, fresh);
		return fresh;
	};
	const looks = cache<string, FoundLook>(owner);
	const cells = new Map<string, Cache<string, ReadonlyArray<Filled>, Failure>>();
	const columnOf = (key: string) => {
		const known = cells.get(key);
		if (known !== undefined) return known;
		const fresh = cache<string, ReadonlyArray<Filled>, Failure>(owner);
		cells.set(key, fresh);
		return fresh;
	};
	const typed = cache<string, ReadonlyArray<Path | null>, Failure>(owner);

	/** Starts a read of a space. A read that brought something new takes the old one's place, else the old one rests. */
	const readSpace = Effect.fnUntraced(function*(key: string, named: ReadonlyArray<ItemId>, kept?: Kept): Effect.fn.Return<Reading> {
		const reading = yield* makeReading({ _tag: 'reading', progress: { _tag: 'start' } });
		spaces.set(key, kept === undefined ? { _tag: 'loading', read: reading } : { _tag: 'refreshing', space: kept.space, rest: kept.rest, read: reading });
		const build = buildSpace(named, {
			looks: cachedLooks,
			onProgress: (progress) => reading.set({ _tag: 'reading', progress })
		}).pipe(Effect.provideService(Wikidata, read));
		const finish = Effect.fnUntraced(function*(exit: Exit.Exit<Space, Failure>) {
			const end = ended(exit);
			if (end._tag === 'read' && (kept === undefined || !sameGaps(end.space.gaps, kept.space.gaps))) {
				const rest = yield* rests;
				spaces.set(key, { _tag: 'ready', space: end.space, rest });
			} else if (kept !== undefined && end._tag !== 'stopped') {
				// An interrupted read says nothing about the services, so it never starts a rest.
				const resting: SpaceEntry = { _tag: 'resting', space: kept.space, rest: kept.rest };
				spaces.set(key, resting);
				yield* kept.rest.pipe(
					Effect.andThen(Effect.sync(() => {
						if (spaces.get(key) === resting) spaces.set(key, { ...resting, _tag: 'ready' });
					})),
					Effect.interruptible,
					Effect.forkIn(owner, { startImmediately: true })
				);
			} else spaces.delete(key);
			yield* reading.set(end);
		});
		yield* build.pipe(Effect.onExit((exit) => finish(exit)), Effect.forkIn(owner, { startImmediately: true }));
		return reading;
	});

	const spaceFor = Effect.fnUntraced(function*(named: ReadonlyArray<ItemId>, retry: boolean): Effect.fn.Return<Found> {
		const key = Arr.join(Arr.sort(named, Order.String), ' ');
		const kept = spaces.get(key);
		if (kept === undefined) {
			const reading = yield* readSpace(key, named);
			return { _tag: 'reading', read: reading };
		}
		return yield* Match.value(kept).pipe(
			Match.tag('loading', (entry) => Effect.succeed<Found>({ _tag: 'reading', read: entry.read })),
			// A retry joins the refresh under way. Ordinary answers use the current list.
			Match.tag('refreshing', (entry) => Effect.succeed<Found>(retry ? { _tag: 'reading', read: entry.read } : { _tag: 'space', space: entry.space })),
			Match.tag('ready', 'resting', (entry) => entry.space.gaps.length === 0 || (entry._tag === 'resting' && !retry)
				? Effect.succeed<Found>({ _tag: 'space', space: entry.space })
				// An explicit retry waits for the replacement.
				: readSpace(key, named, entry).pipe(Effect.map((reading): Found => retry ? { _tag: 'reading', read: reading } : { _tag: 'space', space: entry.space }))),
			Match.exhaustive
		);
	});

	// The ids whose look was absent or failed on the last ask, and those whose last read ended in a gap.
	// A run's first View does not wait for `unanswered` again; `failedLooks` surfaces outages through `fault`.
	const unanswered = new Set<string>();
	const failedLooks = new Map<string, Failure>();
	const loadLooks = Effect.fnUntraced(function*(ids: ReadonlyArray<string>): Effect.fn.Return<ReadonlyArray<readonly [string, Failure]>> {
		const filtered = Function.pipe(ids, Arr.filter((id) => id !== ''));
		if (filtered.length === 0) return [];
		yield* looks.load(filtered, Effect.fnUntraced(function*(missing) {
			const result = yield* read.looks(missing);
			const found = result.got;
			for (const id of missing) {
				failedLooks.delete(id);
				if (found.has(id)) unanswered.delete(id);
				else unanswered.add(id);
			}
			for (const gap of result.gaps) for (const id of gap.of) if (!found.has(id)) failedLooks.set(id, toFailure(gap.reason));
			return (id) => found.get(id);
		}));
		return Arr.getSomes(Function.pipe(filtered, Arr.map((id) => Option.map(Option.fromUndefinedOr(failedLooks.get(id)), (failure) => [id, failure] as const))));
	});
	const lookUp = Effect.fnUntraced(function*(ids: ReadonlyArray<string>): Effect.fn.Return<void, Failure> {
		const failed = yield* loadLooks(ids);
		const first = Arr.head(failed);
		if (Option.isSome(first)) return yield* first.value[1];
		return yield* Effect.void;
	});

	const prefetch = (ids: ReadonlyArray<string>) => lookUp(ids).pipe(
		Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.logError('Label prefetch failed', lookupFailure(cause))),
		Effect.forkIn(owner, { startImmediately: true })
	);

	/** The looks a space read asks for, through the session's cache. What no read brought is the read's gap. */
	const cachedLooks = Effect.fnUntraced(function*(ids: ReadonlyArray<string>): Effect.fn.Return<Brought<ReadonlyMap<string, FoundLook>>> {
		const failed = yield* loadLooks(ids);
		const found = new Map<string, FoundLook>();
		for (const id of ids) {
			const look = looks.get(id);
			if (look !== undefined) found.set(id, look);
		}
		const lacked = Function.pipe(ids, Arr.filter((id) => !found.has(id)));
		if (lacked.length === 0) return { got: found, gaps: [] };
		const reason = Option.match(Arr.head(failed), {
			onNone: () => InvalidAnswer.make({ message: 'Missing entity look' }),
			onSome: ([, failure]) => failure
		});
		return { got: found, gaps: [{ what: 'looks', of: lacked, reason }] };
	});

	const cellMeaning = Effect.fnUntraced(function*(text: string): Effect.fn.Return<TypedCell | null, Failure> {
		const trimmed = Str.trim(text);
		if (/^-?\d{1,4}$/u.test(trimmed)) return { _tag: 'year', year: Number(trimmed) };
		const hits = yield* read.searchNames(trimmed, 3);
		return Option.match(Arr.head(hits), { onNone: () => null, onSome: (hit) => ({ _tag: 'item', id: hit.id }) });
	});

	/**
	 * Starts the read a need asks for, unless it is under way, and settles when that read has ended. What could not be
	 * read is not kept, so the need stays and a later run meets it, and the failure goes to the run. The columns a list is
	 * offered are kept in `offered`.
	 */
	const meeting = (offered: Cache<string, ReadonlyArray<Offered>, Failure>) => (need: Need, round: ReadonlyArray<Need>): Effect.Effect<void, Failure> => Match.value(need).pipe(
		Match.tag('typed', (typedNeed) => typed.load([typedNeed.key], Effect.fnUntraced(function*(): Effect.fn.Return<() => ReadonlyArray<Path | null>, Failure> {
			const rows = yield* Effect.forEach(typedNeed.rows, ({ id, texts }) =>
				Effect.forEach(texts, (text) => cellMeaning(text), { concurrency: 'unbounded' }).pipe(Effect.map((meanings) => ({ id, cells: meanings }))), { concurrency: 'unbounded' });
			const columns = yield* read.columns(rows);
			return () => Function.pipe(columns, Arr.map((column) => Option.getOrNull(Arr.head(column.candidates))));
		}))),
		Match.tag('cells', (cellsNeed) => columnOf(cellsNeed.key).load(cellsNeed.ids, (missing) =>
			read.fill(missing, cellsNeed.path).pipe(Effect.map((filled) => (id: string) => filled.get(id))))),
		// The offered columns arrive with their names, so a View never shows one it cannot name.
		Match.tag('offered', (offeredNeed) => offered.load([offeredNeed.list], Effect.fnUntraced(function*(): Effect.fn.Return<() => ReadonlyArray<Offered>, Failure> {
			// Coalesce same-turn reads even if a failed label batch has already left the cache.
			// A later network answer can retry the missing properties.
			let shared = Arr.findFirst(round, (item): item is Extract<Need, { _tag: 'looks' }> => item._tag === 'looks');
			if (Option.isSome(shared)) yield* Effect.yieldNow.pipe(Effect.andThen(Effect.sync(() => { shared = Option.none(); })), Effect.forkChild({ startImmediately: true }));
			const common = yield* read.commonProperties(offeredNeed.sample);
			const columns = present.offeredFrom(common, offeredNeed);
			const unasked = Function.pipe(
				columns,
				Arr.map((column) => column.p),
				Arr.filter((id) => !Option.exists(shared, (looksNeed) => Arr.contains(looksNeed.ids, id)))
			);
			yield* lookUp(unasked);
			return () => columns;
		}))),
		Match.tag('looks', (looksNeed) => lookUp(looksNeed.ids)),
		Match.exhaustive
	);

	/**
	 * Reads what a View still waits for, round by round, since what arrives can show that more is needed: a name can
	 * make two facts read the same, and then another fact is shown in the place of one. It ends when nothing is needed,
	 * when a round would ask what the last one asked, so that what a service refused is not asked for twice, or after
	 * three rounds. Says whether it read anything.
	 */
	const settle = Effect.fnUntraced(function*<N>(waitsFor: () => ReadonlyArray<N>, meet: (need: N, round: ReadonlyArray<N>) => Effect.Effect<void>): Effect.fn.Return<boolean> {
		// The first round always asks: it has needs, and nothing was asked before it.
		let asked: ReadonlyArray<N> = [];
		for (let round = 0; round < 3; round++) {
			const needs = waitsFor();
			if (needs.length === 0 || Equal.equals(asked, needs)) return round > 0;
			asked = needs;
			yield* Effect.forEach(needs, (need) => meet(need, needs), { concurrency: 'unbounded', discard: true });
		}
		return true;
	});

	type Emit = (view: View) => Effect.Effect<void>;
	const views = Effect.fnUntraced(function*(commands: ReadonlyArray<Command>, slowNote: Effect.Effect<string>, fault: (failure: FailureReason) => Effect.Effect<void>, retry: boolean, emit: Emit): Effect.fn.Return<void> {
		const slowField = slowNote.pipe(Effect.map((text) => text === '' ? {} : { slow: text }));
		const folded = fold(commands);
		const { named } = folded;
		const base: Omit<View, 'status'> = { named: [], shared: [], lists: [], other: 0, guess: null, question: null, table: { columns: [], rows: [], offered: [], more: 0 }, change: null, query: null };
		const thingOf = (id: ItemId): Thing => {
			const look = looks.get(id);
			return look === undefined ? { id, label: id, description: '' } : { id, label: look.label === '' ? 'Unnamed thing' : look.label, description: look.description };
		};
		if (!Arr.isReadonlyArrayNonEmpty(named)) {
			return yield* emit({ ...base, status: { phase: 'empty', note: 'Name two things on your list.' } });
		}
		if (named.length === 1) {
			yield* lookUp(named).pipe(Effect.catch((failure) => fault(failure)));
			const only = thingOf(Arr.headNonEmpty(named));
			const slowPart = yield* slowField;
			return yield* emit({ ...base, named: [only], status: { phase: 'naming', note: `Name one more thing on the same list as ${only.label}.`, ...slowPart } });
		}
		const namedThings = () => Function.pipe(named, Arr.map((id) => thingOf(id)));

		const found = yield* spaceFor(named, retry);
		const names = Function.pipe(named, Arr.map((id) => thingOf(id).label));
		const both = `${Arr.join(Arr.initNonEmpty(names), ', ')} and ${Arr.lastNonEmpty(names)}`;
		/** Shows a read's progress until it ends, and gives what it read. */
		const follow = Effect.fnUntraced(function*(reading: Reading): Effect.fn.Return<Space, { readonly _tag: 'failed'; readonly failure: FailureReason } | { readonly _tag: 'stopped' }> {
			let lastStage = '';
			let state = yield* reading.get;
			interface ReadingSnapshot {
				readonly note: string;
				readonly shared: Option.Option<ReadonlyArray<Fact>>;
				readonly single: ReadonlyMap<Fact, number>;
				readonly early: ReadonlyArray<ProvisionalList>;
				readonly things: number;
				readonly prefetch: Option.Option<{ readonly index: ReadonlyArray<ItemId>; readonly fame: ReadonlyMap<string, number> }>;
			}
			const emptySingle: ReadonlyMap<Fact, number> = new Map();
			while (state._tag === 'reading') {
				const p = state.progress;
				if (p._tag !== lastStage) {
					lastStage = p._tag;
					// A missing name blocks the category lookup. Don't present a provisional
					// guess or retry those names in a speculative batch before repair.
					const previewable = !Function.pipe(named, Arr.some((id) => unanswered.has(id)));
					const snapshot: ReadingSnapshot = Match.value(p).pipe(
						Match.tagsExhaustive({
							start: (): ReadingSnapshot => ({
								note: `Reading what ${both} have in common.`,
								shared: Option.none(),
								single: emptySingle,
								early: [],
								things: 0,
								prefetch: Option.none()
							}),
							things: (): ReadingSnapshot => ({
								note: `Reading what ${both} have in common.`,
								shared: Option.none(),
								single: emptySingle,
								early: [],
								things: 0,
								prefetch: Option.none()
							}),
							shared: ({ shared: sharedList }): ReadingSnapshot => ({
								note: `Reading what ${both} have in common. ${sharedList.length} facts so far.`,
								shared: Option.some(sharedList),
								single: emptySingle,
								early: [],
								things: 0,
								prefetch: Option.none()
							}),
							loading: ({ shared: sharedList, single, provisional }): ReadingSnapshot => ({
								note: `Reading what ${both} have in common. ${sharedList.length} facts so far.`,
								shared: Option.some(sharedList),
								single,
								early: previewable ? provisional() : [],
								things: 0,
								prefetch: Option.none()
							}),
							testing: ({ shared: sharedList, single, provisional, things, index, fame }): ReadingSnapshot => ({
								note: `Reading what ${both} have in common. ${sharedList.length} facts, ${things} things to check.`,
								shared: Option.some(sharedList),
								single,
								early: previewable ? provisional() : [],
								things,
								prefetch: previewable ? Option.some({ index, fame }) : Option.none()
							})
						})
					);
					const facts = Option.match(snapshot.shared, { onNone: () => 0, onSome: (sharedList) => sharedList.length });
					const inLists = Function.pipe(snapshot.early, Arr.flatMap((list) => [
						...Function.pipe(list.facts, Arr.flatMap((fact) => Match.value(fact).pipe(
							Match.tagsExhaustive({
								item: (item) => [item.p, item.v],
								year: (year) => [year.p]
							})
						))),
						...(list.kind === null ? [] : [list.kind.v])
					]));
					// Progress belongs to the read. Only the preview needs names for its facts.
					if (Option.isSome(snapshot.shared)) {
						const sharedIds = present.sharedIds(snapshot.shared.value, snapshot.single, looks, null, theData);
						const labels = yield* settle(() => present.unread([...inLists, ...sharedIds], looks), (need) => lookUp(need.ids).pipe(Effect.catch((failure) => fault(failure)))).pipe(Effect.forkChild({ startImmediately: true }));
						const slowPart = yield* slowField;
						yield* emit({ ...base, named: namedThings(), status: { phase: 'reading', note: snapshot.note,
							read: { stage: p._tag, facts, things: snapshot.things, lists: 0 }, ...slowPart } });
						// The preview waits for its names, unless the read moves on first.
						const first = yield* Effect.raceFirst(
							reading.after(state).pipe(Effect.map((next) => ({ _tag: 'moved' as const, next }))),
							Fiber.await(labels).pipe(Effect.map((exit) => ({ _tag: 'named' as const, exit })))
						);
						const now = first._tag === 'moved' ? first.next : yield* reading.get;
						if (now !== state) { state = now; continue; }
						if (first._tag === 'named' && Exit.isFailure(first.exit)) return yield* Effect.failCause(first.exit.cause);
					}
					const lists = present.provisionalLists(snapshot.early, looks, titleOf);
					const lead = Arr.head(lists);
					const shared = Option.match(snapshot.shared, {
						onNone: () => [],
						onSome: (sharedList) => present.sharedFacts(sharedList, snapshot.single, looks, null, theData)
					});
					const slowPart = yield* slowField;
					yield* emit({ ...base, named: namedThings(), shared, lists, guess: lead.pipe(Option.map((list) => list.key), Option.getOrNull),
						status: { phase: 'reading', note: Option.match(lead, { onNone: () => snapshot.note, onSome: (list) => `${snapshot.note} My first guess is ${lowerFirst(list.title)}.` }),
							read: { stage: p._tag, facts, things: snapshot.things, lists: lists.length }, ...slowPart } });
					if (Option.isSome(snapshot.prefetch)) {
						const { index, fame } = snapshot.prefetch.value;
						const byFame = Order.mapInput(Order.flip(Order.Number), (id: string) => fame.get(id) ?? 0);
						yield* prefetch(Arr.take(Arr.sort(index, byFame), 300));
					}
				}
				state = yield* reading.after(state);
			}
			return yield* Match.value(state).pipe(
				Match.tag('read', (end) => Effect.succeed(end.space)),
				Match.tag('failed', (end) => Effect.fail({ _tag: 'failed' as const, failure: end.failure })),
				Match.tag('died', (end) => Effect.failCause(end.cause)),
				Match.tag('stopped', () => Effect.fail({ _tag: 'stopped' as const })),
				Match.exhaustive
			);
		});
		const outcome = yield* Effect.result(found._tag === 'space' ? Effect.succeed(found.space) : follow(found.read));
		if (Result.isFailure(outcome)) {
			if (outcome.failure._tag === 'stopped') return yield* Effect.interrupt;
			return yield* emit({ ...base, named: namedThings(), status: { phase: 'error', note: 'I couldn’t finish this lookup. Your examples are saved in this page’s address, so you can try again in a minute.', slow: outcome.failure.failure.message } });
		}
		const space = outcome.success;
		const outside = Arr.filter(folded.evidence.answers.keys(), (id) => !space.at.has(id));
		const about = workOn(space);
		const membershipFor = Effect.fnUntraced(function*(id: ItemId) {
			const kept = about.outside.get(id);
			const pending = kept ?? (yield* membershipOf(space, id).pipe(Effect.provideService(Wikidata, read), Effect.forkIn(owner), Effect.map((fiber) => Fiber.join(fiber))));
			about.outside.set(id, pending);
			const known = yield* pending;
			if (known.size < space.lists.length && about.outside.get(id) === pending) about.outside.delete(id);
			return [id, known] as const;
		});
		const memberships = yield* Effect.forEach(outside, (id) => membershipFor(id), { concurrency: 'unbounded' });
		const extra = new Map(memberships);
		const state = decide(space, folded, extra);
		const said = Arr.copy(commands);
		const decided: Decided = { commands: said, decision: state };
		about.decisions = Option.match(Arr.findFirstIndex(about.decisions, (entry) => Equal.equals(entry.commands, said)), {
			onNone: () => Arr.takeRight(Arr.append(about.decisions, decided), KEPT_DECISIONS),
			onSome: (at) => Function.pipe(about.decisions, Arr.map((entry, index) => index === at ? decided : entry))
		});
		const before = commands.slice(0, -1);
		const last = Arr.last(commands);
		const previous = Option.exists(last, (command) => ANSWERING.has(command._tag))
			? Arr.findFirst(about.decisions, (entry) => Equal.equals(entry.commands, before)).pipe(
				Option.map((entry) => entry.decision),
				Option.getOrElse(() => decide(space, fold(before), extra, { light: true }))
			)
			: null;
		const lastCommand = Option.getOrUndefined(last);
		const loaded: Loaded = { looks, cells, offered: about.offered, typed };
		// What a need could not read stays unread, and the run says so in the View it shows.
		const meet = (need: Need, round: ReadonlyArray<Need>) => meeting(about.offered)(need, round).pipe(Effect.catch((failure) => fault(failure)));
		yield* settle(() => present.unread(Arr.filter(present.idsWanted(space, folded, state, previous, loaded, wording), (id) => !unanswered.has(id)), looks), (need, round) => meet(need, round));
		const firstNote = yield* slowNote;
		const first = present.view(space, folded, state, previous, lastCommand, loaded, wording, firstNote);
		if (!about.prefetched) { about.prefetched = true; yield* prefetch(present.likelyThings(space, state)); }
		yield* emit(first);
		const fetched = yield* settle(() => present.needs(space, folded, state, previous, loaded, wording), (need, round) => meet(need, round));
		if (!fetched) return yield* Effect.void;
		const lastNote = yield* slowNote;
		return yield* emit(present.view(space, folded, state, previous, lastCommand, loaded, wording, lastNote));
	});

	const search = Effect.fn('Session.search')(function*(text: string, named: ReadonlyArray<ItemId>): Effect.fn.Return<Array<Suggestion>, Failure> {
		const hits = yield* read.searchNames(text, 8);
		const fresh = Function.pipe(hits, Arr.filter((hit) => !Arr.contains(named, hit.id)));
		const known = new Map<string, Known>();
		for (const entry of spaces.values()) {
			const from = entry._tag === 'loading' ? yield* entry.read.get : { _tag: 'read' as const, space: entry.space };
			const things = Match.value(from).pipe(
				Match.tag('reading', (now) => Match.value(now.progress).pipe(
					Match.tagsExhaustive({
						start: (): ReadonlyArray<readonly [string, Known]> => [],
						things: ({ known: loaded }) => loaded,
						shared: ({ known: loaded }) => loaded,
						loading: ({ known: loaded }) => loaded,
						testing: ({ known: loaded }) => loaded
					})
				)),
				Match.tag('read', (now) => now.space.known),
				Match.tag('failed', () => []),
				Match.tag('died', () => []),
				Match.tag('stopped', () => []),
				Match.exhaustive
			);
			for (const [id, thing] of things) known.set(id, thing);
		}
		const namedKnown = Arr.getSomes(Function.pipe(named, Arr.map((id) => Option.fromNullishOr(known.get(id)))));
		const common = namedKnown.length === named.length
			? Arr.filter(present.commonFacts(namedKnown), (fact) => looks.get(fact.v) !== undefined && looks.get(fact.p) !== undefined)
			: [];
		return present.suggestions(fresh, known, common, looks);
	});

	/** A run hears what a slow or failing service did while it ran, and says once that the service recovered. */
	const run = Effect.fn('Session.run')(function*(commands: ReadonlyArray<Command>, retry: boolean, emit: Emit): Effect.fn.Return<void, never, Scope.Scope> {
		// The subscription belongs to the run's scope, so a run hears only what happened while it ran.
		const notices = yield* PubSub.subscribe(network.notices);
		const noticeState = yield* Ref.make<NoticeState>({ _tag: 'quiet' });
		const slowNote = Effect.gen(function*() {
			const incoming = yield* PubSub.takeUpTo(notices, Number.MAX_SAFE_INTEGER);
			return yield* Ref.modify(noticeState, (current): readonly [string, NoticeState] => {
				const updated = Arr.reduce(incoming, current, (_state, notice): NoticeState => Match.value(notice).pipe(
					Match.tag('Slow', ({ text }) => ({ _tag: 'slow' as const, text })),
					Match.tag('Recovered', ({ text }) => ({ _tag: 'recovered' as const, text })),
					Match.exhaustive
				));
				return Match.value(updated).pipe(
					Match.tag('quiet', (): readonly [string, NoticeState] => ['', updated]),
					Match.tag('slow', ({ text }): readonly [string, NoticeState] => [text, updated]),
					Match.tag('recovered', ({ text }): readonly [string, NoticeState] => [text, { _tag: 'quiet' }]),
					Match.exhaustive
				);
			});
		});
		const fault = (failure: FailureReason) => Ref.set(noticeState, {
			_tag: 'slow',
			text: Match.value(failure).pipe(
				Match.tag('TooSlow', () => 'One lookup took too long. I’m continuing with the answers I have.'),
				Match.tag('Transport', 'InvalidAnswer', 'Paused', () => 'One lookup failed. I’m continuing with the answers I have.'),
				Match.exhaustive
			)
		});
		yield* views(commands, slowNote, fault, retry, emit);
	});

	return { run, search };
});

export type EngineSession = Effect.Success<ReturnType<typeof makeSession>>;

export { Session };

/** A session on the Network and Wikidata services its caller provides, under the one Session tag that tag.ts holds. */
export const layer: Layer.Layer<Session, never, Network | Wikidata> = Layer.effect(Session, makeSession());

/** A session that lives as long as the scope it is made in, on the Network and Wikidata services its caller provides. */
export const createSession = makeSession;
