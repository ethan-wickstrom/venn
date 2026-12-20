// The engine on Wikidata's recorded answers. `bun run record` asks the live services again and rewrites the
// recording; do that after a change to any query these tests reach, because a request is found by its exact text.
// It asks only for what the recording lacks. Delete the recording first to have every answer asked for again.

import * as BunFileSystem from '@effect/platform-bun/BunFileSystem';
import { beforeAll, describe, expect, it } from '@effect/vitest';
import * as Arr from 'effect/Array';
import * as Cause from 'effect/Cause';
import * as Config from 'effect/Config';
import * as Context from 'effect/Context';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as FileSystem from 'effect/FileSystem';
import * as Function from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Num from 'effect/Number';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Path from 'effect/Path';
import * as Rec from 'effect/Record';
import * as Ref from 'effect/Ref';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import * as Str from 'effect/String';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Headers from 'effect/http/Headers';
import * as HttpBody from 'effect/http/HttpBody';
import * as HttpClient from 'effect/http/HttpClient';
import * as HttpClientRequest from 'effect/http/HttpClientRequest';
import * as TestClock from 'effect/testing/TestClock';
import { READ_STAGES, type Command, type View } from '../contract.ts';
import { theData, titleOf } from '../data/titles.ts';
import { tableText, toCsv, toTsv } from '../export.ts';
import { accepted } from '../view.ts';
import { Network, Unreachable, type Reply } from './net.ts';
import { replay, request, type Answer } from './recording.ts';
import { layer as sessionLayer, Session, type EngineSession } from './session.ts';
import { wordingLayer } from './view.ts';
import { Wikidata } from './wikidata.ts';
import { Pacer, SITE_AGENT, SPARQL } from './wdqs.ts';

const FILE = new URL('./session.recorded.json', import.meta.url);
const Recording = Schema.Record(Schema.String, Schema.Struct({ status: Schema.Finite, body: Schema.Unknown }));
const RecordingJson = Schema.fromJsonString(Recording, { space: '\t' });
let recording = false;
let answers: Record<string, Answer> = {};
const kept = new Set<string>();

beforeAll(() => Effect.gen(function*() {
	recording = (yield* Config.String('RECORD').pipe(Config.withDefault(''))) === '1';
	const path = yield* Path.Path;
	const fs = yield* FileSystem.FileSystem;
	const file = yield* path.fromFileUrl(FILE);
	const present = yield* fs.exists(file);
	if (present) {
		const text = yield* fs.readFileString(file);
		const decoded = yield* Schema.decodeEffect(RecordingJson)(text);
		answers = { ...decoded };
	}
	if (recording) {
		yield* Effect.addFinalizer(() => Effect.gen(function*() {
			const entries = Function.pipe(
				Arr.fromIterable(kept),
				Arr.sort(Order.String),
				Arr.map((key) => Option.map(Option.fromUndefinedOr(answers[key]), (answer) => [key, answer] as const)),
				Arr.getSomes
			);
			const json = yield* Schema.encodeUnknownEffect(RecordingJson)(Rec.fromEntries(entries));
			yield* fs.writeFileString(file, `${json}\n`);
		}).pipe(Effect.orDie));
	}
}).pipe(Effect.provide([BunFileSystem.layer, Path.layer])));

/** Yields a scheduler turn so recorded replies arrive asynchronously like network responses. */
const turn = Effect.yieldNow;

/** Lets time pass: on recorded answers on the test clock, while recording on the wall clock, since live services pace. */
const elapse = (duration: Duration.Input) => (recording ? TestClock.withLive(Effect.sleep(duration)) : TestClock.adjust(duration));

/** Query text carried in a POST form body, or empty for GET requests. */
const queryOf = (init: Readonly<{ body?: unknown }>) => (init.body instanceof URLSearchParams ? (init.body.get('query') ?? '') : '');

/** Serialized form body for failure logging. */
const bodyText = (init: Readonly<{ body?: unknown }>) => (init.body instanceof URLSearchParams ? init.body.toString() : '');

const runRecordingPass = Effect.fnUntraced(function*<A, E>(
	http: HttpClient.HttpClient,
	scenario: (serve: Reply) => Effect.Effect<A, E, Scope.Scope>
) {
	const used = new Set<string>();
	const active = yield* Ref.make(0);
	const missed: Array<string> = [];
	const ask: Reply = (url, init) => Effect.acquireUseRelease(
		Ref.update(active, Num.increment),
		() => Effect.gen(function*() {
			const { key } = request(url, init);
			used.add(key);
			const answer = answers[key];
			if (answer === undefined) {
				missed.push(key);
				if (!recording) return yield* Effect.die(new Error(`not in the recording: ${Str.slice(key, 0, 200)}`));
				const baseRequest = init.body instanceof URLSearchParams
					? HttpClientRequest.post(url).pipe(HttpClientRequest.setBody(HttpBody.raw(init.body, { contentType: 'application/x-www-form-urlencoded' })))
					: HttpClientRequest.get(url);
				const liveRequest = baseRequest.pipe(
					HttpClientRequest.setHeaders(Headers.fromInput(init.headers)),
					HttpClientRequest.setHeader('User-Agent', SITE_AGENT)
				);
				const live = yield* http.execute(liveRequest).pipe(Effect.mapError((cause) => Unreachable.make({ message: cause.message })));
				const ok = live.status >= 200 && live.status < 300;
				const body = ok ? yield* live.json.pipe(Effect.mapError((cause) => Unreachable.make({ message: cause.message }))) : null;
				const saved: Answer = { status: live.status, body };
				answers[key] = saved;
				return replay(saved);
			}
			// A recorded answer comes in a turn of its own, as an answer from the network does. Without that the engine's
			// steps would run in an order no network gives, and the order would change with every step added or removed.
			yield* turn;
			return replay(answer);
		}),
		() => Ref.update(active, Num.decrement)
	);
	const result = yield* Effect.scoped(scenario(ask));
	while ((yield* Ref.get(active)) > 0) yield* turn;
	return { result, used, missed };
});

/** Plays a scenario on the recording. While recording, plays it until one whole pass needs nothing from the network,
 *  so the recording holds the requests a replay makes, whose order differs from a run that waits on real answers.
 *  Each pass owns the sessions it opens, and closes them when it ends. */
const played = Effect.fnUntraced(function*<A, E>(scenario: (serve: Reply) => Effect.Effect<A, E, Scope.Scope>) {
	const pass = Effect.gen(function*() {
		const http = yield* HttpClient.HttpClient;
		for (;;) {
			const { result, used, missed } = yield* runRecordingPass(http, scenario);
			if (recording && missed.length > 0) continue;
			if (missed.length > 0) return yield* Effect.die(new Error(`missing recorded answers: ${missed.length}`));
			for (const key of used) kept.add(key);
			return result;
		}
	}).pipe(Effect.provide(FetchHttpClient.layer));
	return yield* (recording ? TestClock.withLive(pass) : pass);
});

/** Recorded answers start each query at once. While recording, the live services are paced as the page paces them. */
const pacing = () => (recording ? Pacer.layer : Pacer.layerTest);

/** A session whose every request `serve` answers. Its network lives as long as the scope it is opened in. */
const engine = Effect.fnUntraced(function*(serve: Reply, pacer: Layer.Layer<Pacer> = pacing()) {
	const built = yield* Layer.build(
		sessionLayer.pipe(
			Layer.provide(Wikidata.layer),
			Layer.provide(Network.layerTest(serve, pacer)),
			Layer.provide(wordingLayer({ titleOf, theData }))
		)
	);
	return Context.get(built, Session);
});

const requireLast = (views: ReadonlyArray<View>): Effect.Effect<View> => Option.match(Arr.last(views), {
	onNone: () => Effect.die(new Error('Expected at least one View')),
	onSome: (view) => Effect.succeed(view)
});

const requireQuery = (view: Readonly<View>) => Option.match(Option.fromNullishOr(view.query), {
	onNone: () => Effect.die(new Error('Expected a query on the View')),
	onSome: (query) => Effect.succeed(query)
});

const requireGuess = (view: Readonly<View>) => Option.match(Option.fromNullishOr(view.guess), {
	onNone: () => Effect.die(new Error('Expected a guess on the View')),
	onSome: (guess) => Effect.succeed(guess)
});

const requireChance = (view: Readonly<View>) => Option.match(
	Arr.findFirst(view.lists, (list) => list.key === view.guess),
	{
		onNone: () => Effect.die(new Error('Expected guessed list in view.lists')),
		onSome: (list) => Effect.succeed(list.chance)
	}
);

const requireRow = (view: Readonly<View>, id: string) => Option.match(
	Arr.findFirst(view.table.rows, (row) => row.id === id),
	{
		onNone: () => Effect.die(new Error(`Expected row ${id}`)),
		onSome: (row) => Effect.succeed(row)
	}
);

/** Every View a run emits, in order, each handed to `each` as it comes, while the run waits. */
const viewsOf = (
	session: Readonly<EngineSession>,
	commands: ReadonlyArray<Command>,
	retry = false,
	each: (view: Readonly<View>) => Effect.Effect<void> = () => Effect.void
) => Effect.gen(function*() {
	const views: Array<View> = [];
	const record = (view: View) => Effect.gen(function*() {
		views.push(view);
		yield* each(view);
	});
	const final = yield* session.run(commands, retry, record);
	yield* record(final);
	return views;
});

const last = (session: Readonly<EngineSession>, commands: ReadonlyArray<Command>, retry = false) =>
	session.run(commands, retry);

/** A run in a fiber of its own. Once `holdAt` says so, the run stays at that View until the test interrupts it. */
const follow = Effect.fnUntraced(function*(
	session: Readonly<EngineSession>,
	commands: ReadonlyArray<Command>,
	options: Readonly<{ retry?: boolean; holdAt?: (views: ReadonlyArray<View>) => boolean }> = {}
) {
	const views: Array<View> = [];
	const held = yield* Deferred.make<void>();
	const step = (view: View) => Effect.suspend(() => {
		views.push(view);
		return options.holdAt?.(views) === true ? Deferred.done(held, Exit.void).pipe(Effect.andThen(Effect.never)) : Effect.void;
	});
	const fiber = yield* Effect.forkChild(
		Effect.flatMap(session.run(commands, options.retry ?? false, step), (final) => step(final)),
		{ startImmediately: true }
	);
	/** Settles once the run is held or has ended. */
	const reached = Effect.raceFirst(Deferred.await(held), Fiber.await(fiber).pipe(Effect.asVoid));
	return { views, fiber, reached };
});

const slowTexts = (views: ReadonlyArray<View>) => Function.pipe(
	views,
	Arr.flatMap((view) => (view.status.slow === undefined ? [] : [view.status.slow]))
);

it.effect('searches independently of SPARQL and distinguishes failure, no matches and recovery', () => Effect.gen(function*() {
	let body: unknown = { error: { code: 'maxlag' } };
	const urls: Array<string> = [];
	const agents = new Set<string | null>();
	const session = yield* engine((url, init) => Effect.sync(() => {
		urls.push(url.href);
		agents.add(new globalThis.Headers(init.headers).get('Api-User-Agent'));
		return Response.json(body);
	}));
	const failed = yield* Effect.flip(session.search('Tiger', ['Q140']));
	expect(failed).toBeInstanceOf(Error);
	// A throttled answer leaves the host alone for five seconds.
	yield* TestClock.adjust('5 seconds');
	body = { search: [] };
	const empty = yield* session.search('Tiger', ['Q140']);
	expect(empty).toEqual([]);
	body = { search: [{ id: 'Q19939', label: 'tiger' }] };
	const found = yield* session.search('Tiger', ['Q140']);
	expect(found).toMatchObject([{ id: 'Q19939' }]);
	expect(Arr.every(urls, (url) => Str.includes(url, '/w/api.php'))).toBe(true);
	expect(Arr.fromIterable(agents)).toEqual(['Venn (https://github.com/ethan-wickstrom; list discovery)']);
}));

it.effect('keeps Wikipedia meanings in rank order and joins descriptions only by Wikidata ID', () => Effect.gen(function*() {
	const requests: Array<string> = [];
	const session = yield* engine((url) => Effect.sync(() => {
		const params = url.searchParams;
		if (params.get('action') === 'wbsearchentities') {
			return Response.json({
				search: [
					{ id: 'Q179014', label: 'Io', display: { description: { value: 'nymph' } } },
					{ id: 'Q5919763', label: 'Io', description: 'genus of plants' }
				]
			});
		}
		requests.push(`${params.get('generator')}:${params.get('prop')}`);
		const pages = params.get('generator') === 'prefixsearch'
			? [{ index: 1, title: 'Io', pageprops: { wikibase_item: 'Q103375', disambiguation: '' } }]
			: [
				{ index: 2, title: 'Io (mythology)', pageprops: { wikibase_item: 'Q179014' }, description: 'Wikipedia myth' },
				{ index: 1, title: 'Io (moon)', pageprops: { wikibase_item: 'Q3123' }, description: 'Wikipedia moon' }
			];
		return Response.json({ query: { pages } });
	}));
	const found = yield* session.search('Io', []);
	expect(found).toMatchObject([
		{ id: 'Q3123', label: 'Io (moon)', description: '' },
		{ id: 'Q179014', label: 'Io (mythology)', description: 'nymph' },
		{ id: 'Q5919763', label: 'Io', description: 'genus of plants' }
	]);
	expect(requests).toEqual(['prefixsearch:pageprops', 'search:pageprops']);
}));

const io: Command = { _tag: 'name', id: 'Q3123' };
const europa: Command = { _tag: 'name', id: 'Q3143' };

it.effect('rejoins a detached read without retrying failed shared labels as offered columns in the same round', () => Effect.gen(function*() {
	const gate = yield* Deferred.make<void>();
	const properties: Array<string> = [];
	let facts = 0;
	const session = yield* engine((url, init) => Effect.gen(function*() {
		const { key, query } = request(url, init);
		yield* Deferred.await(gate);
		if (query !== null && Str.includes(query, 'SELECT ?x ?p ?v WHERE { VALUES ?x { wd:Q3123 wd:Q3143 }')) facts += 1;
		if (query !== null && Str.includes(query, 'SAMPLE(?en)') && !Str.includes(query, 'wd:Q3123 wd:Q3143 } OPTIONAL')) return new Response(null, { status: 500 });
		if (Str.includes(key, 'wbgetentities')) {
			const ids = url.searchParams.get('ids');
			if (ids !== null) properties.push(...Str.split(ids, '|'));
		}
		const answer = answers[key];
		if (answer === undefined) return yield* Effect.die(new Error(`not in the recording: ${Str.slice(key, 0, 200)}`));
		return replay(answer);
	}));
	const first = yield* follow(session, [io, europa], { holdAt: (views) => views.length === 1 });
	yield* first.reached;
	yield* Fiber.interrupt(first.fiber);
	yield* Deferred.done(gate, Exit.void);
	yield* turn;
	const latest = yield* last(session, [io, europa]);
	expect(facts).toBe(1);
	expect(latest.guess).toBe('P361/P279*=Q3203');
	expect(properties).not.toContain('P3938');
	expect(Arr.map(latest.shared, (fact) => fact.label)).toContain('have Q76684 as their P3938');
	expect(latest.table.offered).toHaveLength(17);
}));

it.effect('starts facts and reports progress while labels are blocked; cancelling detaches the reader', () => Effect.gen(function*() {
	const gate = yield* Deferred.make<void>();
	const queries: Array<string> = [];
	const session = yield* engine((_url, init) => Effect.gen(function*() {
		queries.push(queryOf(init));
		yield* Deferred.await(gate);
		return Response.json({ results: { bindings: [] } });
	}));
	const run = yield* follow(session, [io, europa]);
	yield* Effect.ensuring(Effect.gen(function*() {
		while (run.views.length === 0 && run.fiber.pollUnsafe() === undefined) yield* turn;
		expect(run.views[0]?.status.read?.stage).toBe('start');
		expect(Arr.some(queries, (query) => Str.includes(query, 'SELECT ?x ?p ?v'))).toBe(true);
		yield* Fiber.interrupt(run.fiber);
		const exit = yield* Fiber.await(run.fiber);
		expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
		expect(run.views).toHaveLength(1);
	}), Deferred.done(gate, Exit.void));
}));

const labels = (view: Readonly<View>, zone: string) => Function.pipe(
	view.table.rows,
	Arr.filter((row) => row.zone === zone),
	Arr.map((row) => row.label)
);
const guessed = (view: Readonly<View>) => Arr.findFirst(view.lists, (list) => list.key === view.guess).pipe(
	Option.map((list) => list.title),
	Option.getOrUndefined
);

const quiet = (view: Readonly<View>): View => {
	const { slow: _slow, ...status } = view.status;
	return { ...view, status };
};

describe('the engine, on recorded answers', { timeout: 120_000 }, () => {
	it.effect('says what it is reading, step by step, then guesses the list two things share and asks about a thing in doubt', () => Effect.gen(function*() {
		const views = yield* played((serve) => Effect.flatMap(engine(serve), (session) => viewsOf(session, [io, europa])));
		const latest = yield* requireLast(views);
		const reading = Arr.filter(views, (view) => view.status.phase === 'reading');
		expect(reading.length).toBeGreaterThan(1);
		const stages = Function.pipe(
			reading,
			Arr.map((view) => Option.flatMap(Option.fromUndefinedOr(view.status.read), (read) => Arr.findFirstIndex(READ_STAGES, (stage) => stage === read.stage))),
			Arr.getSomes
		);
		expect(stages).toHaveLength(reading.length);
		expect(stages).toEqual(Arr.sort(stages, Order.Number));
		expect(Arr.map(Arr.drop(views, reading.length), (view) => view.status.phase)).toEqual(Arr.map(Arr.drop(views, reading.length), () => 'asking'));
		expect([guessed(latest), labels(latest, 'yours'), labels(latest, 'sure')]).toEqual(['Galilean moons', ['Io', 'Europa'], ['Ganymede', 'Callisto']]);
		expect(latest.question?._tag).toBe('thing');
		expect([...labels(latest, 'yours'), ...labels(latest, 'sure')]).not.toContain(latest.question?._tag === 'thing' && latest.question.thing.label);
	}));

	it.effect('reports gathering before labels arrive and gives its first guess while members are still loading', () => played((serve) => Effect.gen(function*() {
		const names = yield* Deferred.make<void>();
		const members = yield* Deferred.make<void>();
		let held = false;
		let reported = false;
		const session = yield* engine((url, init) => Effect.gen(function*() {
			const query = queryOf(init);
			if (Str.includes(query, 'SAMPLE(?en)') && Str.includes(query, 'wd:P31')) {
				held = true;
				yield* Deferred.await(names);
				held = false;
			}
			if (Str.includes(query, 'SELECT ?f ?x ?n')) yield* Deferred.await(members);
			return yield* serve(url, init);
		}));
		const views = yield* Effect.ensuring(viewsOf(session, [io, europa], false, (view) => Effect.gen(function*() {
			if (view.status.read?.stage === 'loading') {
				if (held && view.status.read.facts > 0) reported = true;
				yield* Deferred.done(names, Exit.void);
			}
			if (view.guess !== null) yield* Deferred.done(members, Exit.void);
		})), Effect.all([Deferred.done(names, Exit.void), Deferred.done(members, Exit.void)], { concurrency: 'unbounded' }));
		expect(reported).toBe(true);
		const firstGuessStage = Option.map(
			Arr.findFirst(views, (view) => view.guess !== null),
			(view) => view.status.read?.stage
		);
		expect(firstGuessStage).toEqual(Option.some('loading'));
	})));

	it.effect('finds the column a typed year belongs to, with no service refusing the question', () => Effect.gen(function*() {
		const views = yield* played((serve) => Effect.flatMap(engine(serve), (session) => viewsOf(session, [{ ...io, cells: ['1610'] }, { ...europa, cells: ['1610'] }])));
		const latest = yield* requireLast(views);
		expect(Function.pipe(
			latest.table.columns,
			Arr.filter((column) => column.from === 'typed'),
			Arr.map((column) => column.label)
		)).toEqual(['Year discovered']);
		const query = (yield* requireQuery(latest)).sparql;
		expect(query).toContain('BIND(YEAR(?value2date) AS ?value2)');
		expect(query).toContain('(MIN(?value2) AS ?Year_discovered)');
		const ioRow = yield* requireRow(latest, io.id);
		expect(ioRow.cells).toContainEqual({
			text: '1610', source: 'Wikidata', url: 'https://www.wikidata.org/wiki/Q3123#P575'
		});
		expect(slowTexts(views)).toEqual([]);
	}));

	it.effect('grows surer of its guess after a No to a thing outside it, and does not ask about that thing again', () => Effect.gen(function*() {
		const [before, after] = yield* played((serve) => Effect.gen(function*() {
			const session = yield* engine(serve);
			const first = yield* last(session, [io, europa]);
			if (first.question?._tag !== 'thing') return yield* Effect.die(new Error('the engine asked about no thing'));
			const no: Command = { _tag: 'answer', thing: first.question.thing.id, value: 'no' };
			const second = yield* last(session, [io, europa, no]);
			return [first, second] as const;
		}));
		const asked = before.question?._tag === 'thing' ? before.question.thing : null;
		const beforeChance = yield* requireChance(before);
		const afterChance = yield* requireChance(after);
		expect(guessed(after)).toBe('Galilean moons');
		expect(afterChance).toBeGreaterThan(beforeChance);
		expect(after.question?._tag === 'thing' && after.question.thing.id).not.toBe(asked?.id);
		expect(after.table.rows.length).toBeLessThan(before.table.rows.length);
	}));

	it.effect('shows a session opened on an answer what the session that heard the answer shows', () => Effect.gen(function*() {
		const [heard, opened] = yield* played((serve) => Effect.gen(function*() {
			const session = yield* engine(serve);
			const first = yield* last(session, [io, europa]);
			if (first.question?._tag !== 'thing') return yield* Effect.die(new Error('the engine asked about no thing'));
			const answered: ReadonlyArray<Command> = [io, europa, { _tag: 'answer', thing: first.question.thing.id, value: 'no' }];
			const fromSession = yield* last(session, answered);
			const fresh = yield* engine(serve);
			const fromFresh = yield* last(fresh, answered);
			return [fromSession, fromFresh] as const;
		}));
		expect(heard.table.offered.length).toBeGreaterThan(6);
		expect(Arr.every(heard.table.offered, (column) => column.label !== '' && column.label !== column.property)).toBe(true);
		expect(opened).toEqual(heard);
	}));

	it.effect('finishes two runs asked at once, each with its own answer', () => Effect.gen(function*() {
		const { alone, session, preview, other } = yield* played((serve) => Effect.gen(function*() {
			const firstSession = yield* engine(serve);
			const first = yield* last(firstSession, [io, europa]);
			const other = yield* Option.match(
				Arr.findFirst(first.lists, (list) => list.key !== first.guess),
				{
					onNone: () => Effect.die(new Error('Expected another candidate list')),
					onSome: (list) => Effect.succeed(list)
				}
			);
			const fresh = yield* engine(serve);
			const both = yield* Effect.all([last(fresh, [io, europa]), last(fresh, [io, europa, { _tag: 'rule', list: other.key, value: 'yes' }])], { concurrency: 'unbounded' });
			return { alone: first, session: both[0], preview: both[1], other };
		}));
		expect(session).toEqual(alone);
		expect([preview.status.phase, guessed(preview)]).toEqual(['asking', other.title]);
	}));

	it.effect('tells each of two runs at once what a failing service did while it ran', () => Effect.gen(function*() {
		const [first, second] = yield* played((serve) => Effect.gen(function*() {
			// Refuse optional column discovery while preserving the question.
			const session = yield* engine((url, init) => {
				const query = request(url, init).query;
				return query !== null && Str.includes(query, 'SELECT ?p ?type') ? turn.pipe(Effect.andThen(Effect.succeed(new Response(null, { status: 500 })))) : serve(url, init);
			});
			return yield* Effect.all([viewsOf(session, [io, europa]), viewsOf(session, [io, europa])], { concurrency: 'unbounded' });
		}));
		const firstSaid = slowTexts(first);
		expect(firstSaid.length).toBeGreaterThan(0);
		expect(slowTexts(second)).toEqual(firstSaid);
		const firstLast = yield* requireLast(first);
		expect(firstLast.status.phase).toBe('asking');
	}));

	/** Wikidata's query services behind three switches: while `down`, each of them refuses every query, while `flaky`,
	 *  about every third query, picked by its text so that the same ones are refused however the requests fall, and
	 *  while `only` is set, the queries that hold that text. */
	const switched = Effect.fnUntraced(function*(serve: Reply, pacer?: Layer.Layer<Pacer>) {
		const services: { down: boolean; flaky: boolean; only: string | null; refused: Array<string> } = { down: false, flaky: false, only: null, refused: [] };
		const third = (query: string) => Function.pipe(
			Str.split(query, ''),
			Arr.reduce(0, (sum, letter) => sum + Option.getOrElse(Str.codePointAt(letter, 0), () => 0))
		) % 3 === 1;
		let onTheirWay = 0;
		const switchboard: Reply = (url, init) => {
			const query = queryOf(init);
			if (url.href !== SPARQL || !(services.down || (services.flaky && third(String(new URLSearchParams({ query })))) || (services.only !== null && Str.includes(query, services.only)))) {
				onTheirWay += 1;
				return serve(url, init).pipe(Effect.ensuring(Effect.sync(() => {
					onTheirWay -= 1;
				})));
			}
			services.refused.push(`${url.href} ${bodyText(init)}`);
			return Effect.succeed(new Response(null, { status: 500 }));
		};
		/** Settles when the engine has gone two turns with no request on its way: what it read behind a run has arrived. */
		const idle = Effect.gen(function*() {
			for (let still = 0; still < 2; still = onTheirWay > 0 ? 0 : still + 1) yield* turn;
		});
		return { services, session: yield* engine(switchboard, pacer), idle };
	});

	it.effect.each(['initial load', 'refresh'] as const)('ends both observers after a rejected %s and lets them rejoin', (stage) => Effect.gen(function*() {
		const unhandled: Array<unknown> = [];
		const record = (reason: unknown) => {
			unhandled.push(reason);
		};
		yield* Effect.acquireRelease(
			Effect.sync(() => {
				process.on('unhandledRejection', record);
			}),
			() => Effect.sync(() => {
				process.off('unhandledRejection', record);
				expect.soft(unhandled).toEqual([]);
			})
		);
		yield* played((serve) => Effect.gen(function*() {
			const commands: ReadonlyArray<Command> = [io, europa];
			let broken = false;
			const { session, services, idle } = yield* switched(serve, Layer.effect(Pacer, Effect.gen(function*() {
				const pacer = yield* Pacer;
				return Pacer.of({ paced: (start) => Effect.suspend(() => (broken ? Effect.die(new Error('pacer failed')) : pacer.paced(start))) });
			})).pipe(Layer.provide(pacing())));
			if (stage === 'refresh') {
				services.only = 'ps:P4224';
				const first = yield* last(session, commands);
				expect(first.status.gaps).toEqual(['rules']);
				yield* idle;
				services.only = null;
			}
			broken = true;
			const firstReader = yield* follow(session, commands, { retry: stage === 'refresh' });
			const secondReader = yield* follow(session, commands, { retry: stage === 'refresh' });
			const readers = [firstReader, secondReader];
			// The faulty pacer dies without I/O, so both observers exit with that defect once the turns drain.
			yield* idle;
			expect.soft(Arr.map(readers, (reader) => reader.fiber.pollUnsafe() !== undefined)).toEqual([true, true]);
			for (const reader of readers) {
				const exit = yield* Fiber.await(reader.fiber);
				expect(Exit.isFailure(exit)).toBe(true);
				if (Exit.isFailure(exit)) {
					expect(Cause.hasDies(exit.cause)).toBe(true);
					expect(Cause.squash(exit.cause)).toMatchObject({ message: 'pacer failed' });
				}
				expect(Arr.some(reader.views, (view) => view.status.phase === 'error')).toBe(false);
			}
			if (stage === 'refresh') {
				const keptView = yield* last(session, commands);
				expect(guessed(keptView)).toBe('Galilean moons');
				expect(keptView.status.gaps).toEqual(['rules']);
			}
			broken = false;
			const fresh = yield* last(session, commands, stage === 'refresh');
			expect(guessed(fresh)).toBe('Galilean moons');
			expect(fresh.status.partial).toBeUndefined();
			yield* idle;
		}));
	}));

	it.effect.each([false, true])('keeps a category through a statement outage, confirmation and export (recovery: %s)', (recover) => played((serve) => Effect.gen(function*() {
		const { services, session, idle } = yield* switched(serve);
		services.only = '?x ?p ?v . FILTER(STRSTARTS';
		const commands: Array<Command> = [io, europa];
		const first = yield* last(session, commands);
		expect(services.refused.length).toBeGreaterThan(0);
		expect(first.status.partial).toBe('list');
		expect(first.guess).toMatch(/^cat:/u);
		// Rings of Saturn
		commands.push({ _tag: 'answer', thing: 'Q194', value: 'no' });
		const answered = yield* last(session, commands);
		expect(answered.status.partial).toBe('list');
		const category = 'cat:Category:Galilean moons';
		expect(Arr.map(answered.lists, (list) => list.key)).toContain(category);
		commands.push({ _tag: 'pick', list: category });
		const confirmed = yield* last(session, commands);
		expect(accepted(confirmed)).toBe(true);
		expect(confirmed.guess).toBe(category);
		const confirmedQuery = yield* requireQuery(confirmed);
		expect(confirmedQuery.url).toBe(`https://query-next.wikidata.org/#${encodeURIComponent(confirmedQuery.sparql)}`);
		expect(Function.pipe(confirmed.table.rows, Arr.map((row) => row.id), Arr.sort(Order.String))).toEqual(['Q3123', 'Q3134', 'Q3143', 'Q3169']);
		expect(confirmed.status.partial).toBe('list');
		yield* idle;
		const failures = services.refused.length;
		if (recover) services.only = null;
		const retried = yield* last(session, commands, true);
		if (!recover) expect(services.refused.length).toBeGreaterThan(failures);
		expect(retried.status.partial).toBe(recover ? undefined : 'list');
		for (const view of [answered, confirmed, retried]) {
			if (view.guess !== category) expect(accepted(view)).toBe(false);
			const { header, rows } = tableText(view);
			expect(rows.length).toBeGreaterThan(2);
			const partial = view !== retried || !recover;
			expect(Arr.contains(header, 'List status')).toBe(partial);
			expect(view.status.gaps).toEqual(partial ? ['facts'] : undefined);
			for (const encode of [toCsv, toTsv]) {
				const matches = Str.match(encode(header, rows), /I couldn’t check facts on Wikidata/gu);
				expect(Option.match(matches, { onNone: () => 0, onSome: (found) => found.length })).toBe(partial ? rows.length : 0);
			}
		}
	})));

	it.effect('asks for confirmation again if the saved pick no longer resolves', () => played((serve) => Effect.gen(function*() {
		const session = yield* engine(serve);
		const first = yield* last(session, [io, europa]);
		const firstQuestion = yield* (first.question?._tag === 'thing'
			? Effect.succeed(first.question)
			: Effect.die(new Error('Expected a moon question')));
		const commands: ReadonlyArray<Command> = [io, europa, { _tag: 'answer', thing: firstQuestion.thing.id, value: 'no' }];
		const proposed = yield* last(session, commands);
		expect(proposed.question?._tag).toBe('closing');
		const proposedGuess = yield* requireGuess(proposed);
		const restored = yield* last(session, [...commands, { _tag: 'pick', list: 'cat:Category:Removed' }]);
		expect(accepted(restored)).toBe(false);
		expect(restored.question?._tag).toBe('closing');
		if (restored.question?._tag === 'closing') {
			expect(restored.question.list).toBe(proposedGuess);
			expect(restored.question.text).toContain('couldn’t find');
		}
		expect(restored.change).toBeNull();
		const confirmed = yield* last(session, [...commands, { _tag: 'pick', list: proposedGuess }]);
		expect(accepted(confirmed)).toBe(true);
		expect(confirmed.guess).toBe(proposedGuess);
	})));

	const recoveryCases: ReadonlyArray<readonly [string, ReadonlyArray<Command>]> = [
		['a column it was asked to add', [io, europa, { _tag: 'column', property: 'P61' }]],
		['details typed beside the names', [{ ...io, cells: ['1610'] }, { ...europa, cells: ['1610'] }]],
		['a thing it had not read about', [io, europa, { _tag: 'answer', thing: 'Q7547', value: 'yes' }]]
	];

	it.effect.each(recoveryCases)('shows %s as if the query services had never been down, once they are back', ([, commands]) => Effect.gen(function*() {
		const [healthy, during, after] = yield* played((serve) => Effect.gen(function*() {
			const untouched = yield* engine(serve);
			yield* viewsOf(untouched, [io, europa]);
			const healthy = yield* last(untouched, commands);
			const { services, session } = yield* switched(serve);
			yield* viewsOf(session, [io, europa]);
			services.down = true;
			const during = yield* last(session, commands);
			services.down = false;
			const after = yield* last(session, commands);
			return [healthy, during, after] as const;
		}));
		expect(quiet(during)).not.toEqual(quiet(healthy));
		expect(quiet(after)).toEqual(quiet(healthy));
	}));

	const garbledCases: ReadonlyArray<readonly [string, string, ReadonlyArray<Command>]> = [
		['the columns to offer', 'wikibase:propertyType ?type', [io, europa]],
		['the cells of a column it was asked to add', '} ?x wdt:P61 ?v . }', [io, europa, { _tag: 'column', property: 'P61' }]]
	];

	it.effect.each(garbledCases)('says it could not read %s when their answer made no sense, and shows them once it does', ([, marker, commands]) => Effect.gen(function*() {
		const [healthy, during, after] = yield* played((serve) => Effect.gen(function*() {
			const fresh = yield* engine(serve);
			const healthy = yield* last(fresh, commands);
			let garbled = true;
			// An answer with a row that binds nothing: a service that answered, but not what was asked.
			const session = yield* engine((url, init) => {
				const query = queryOf(init);
				return garbled && Str.includes(query, marker)
					? Effect.succeed(Response.json({ head: { vars: ['x', 'v'] }, results: { bindings: [{}] } }))
					: serve(url, init);
			});
			const during = yield* last(session, commands);
			garbled = false;
			const after = yield* last(session, commands);
			return [healthy, during, after] as const;
		}));
		expect(healthy.status.slow).toBeUndefined();
		expect(quiet(during)).not.toEqual(quiet(healthy));
		expect(during.status.slow).toBe('One lookup failed. I’m continuing with the answers I have.');
		expect(after).toEqual(healthy);
	}));

	it.effect('surfaces a slow notice when a wbgetentities label read fails during lookUp, then recovers', () => Effect.gen(function*() {
		const commands: ReadonlyArray<Command> = [io, europa];
		const [healthy, during, after] = yield* played((serve) => Effect.gen(function*() {
			const untouched = yield* engine(serve);
			const healthy = yield* last(untouched, commands);
			let refuseLabels = true;
			let refused = 0;
			const session = yield* engine((url, init) => {
				if (refuseLabels && url.searchParams.get('action') === 'wbgetentities') {
					refused += 1;
					return turn.pipe(Effect.andThen(Effect.succeed(new Response(null, { status: 500 }))));
				}
				return serve(url, init);
			});
			const during = yield* last(session, commands);
			expect(refused).toBeGreaterThan(0);
			refuseLabels = false;
			const after = yield* last(session, commands);
			return [healthy, during, after] as const;
		}));
		expect(healthy.status.slow).toBeUndefined();
		expect(during.status.phase).toBe('asking');
		expect(during.status.slow).toBe('One lookup failed. I’m continuing with the answers I have.');
		expect(after.status.slow).toBeUndefined();
		expect(after).toEqual(healthy);
	}));

	it.effect('shows a first table as if the query services had never been down, when they went down as it began to ask', () => Effect.gen(function*() {
		const { healthy, during, after, refused } = yield* played((serve) => Effect.gen(function*() {
			const untouched = yield* engine(serve);
			const healthy = yield* last(untouched, [io, europa]);
			const { services, session } = yield* switched(serve);
			const duringViews = yield* viewsOf(session, [io, europa], false, (view) => Effect.sync(() => {
				services.down = view.status.phase !== 'reading';
			}));
			const during = yield* requireLast(duringViews);
			services.down = false;
			const after = yield* last(session, [io, europa]);
			return { healthy, during, after, refused: services.refused };
		}));
		// What a service refused, the run does not ask it again; the next run does.
		expect(refused.length).toBeGreaterThan(0);
		expect(new Set(refused).size).toBe(refused.length);
		expect(quiet(during)).not.toEqual(quiet(healthy));
		expect(quiet(after)).toEqual(quiet(healthy));
	}));

	it.effect('shows a first View without asking again for a name it was just refused, and asks for it after that View', () => Effect.gen(function*() {
		const [before, atFirstView, atLastView] = yield* played((serve) => Effect.gen(function*() {
			const { services, session } = yield* switched(serve);
			// Distance from Earth: a property the first run had no reason to read the name of.
			const withColumn: ReadonlyArray<Command> = [io, europa, { _tag: 'column', property: 'P2583' }];
			yield* viewsOf(session, [io, europa]);
			services.down = true;
			yield* viewsOf(session, withColumn);
			const before = services.refused.length;
			const counts: Array<number> = [];
			yield* viewsOf(session, withColumn, false, () => Effect.sync(() => {
				counts.push(services.refused.length);
			}));
			const lastCount = Option.match(Arr.last(counts), {
				onNone: () => Effect.die(new Error('Expected at least one View count')),
				onSome: (count) => Effect.succeed(count)
			});
			return [before, counts[0], yield* lastCount] as const;
		}));
		expect(before).toBeGreaterThan(0);
		expect(atFirstView).toBe(before);
		expect(atLastView).toBeGreaterThan(before);
	}));

	it.effect('reads a list again behind the next run when part of its first read was refused, and then goes on as if nothing had been', () => Effect.gen(function*() {
		const { healthy, during, next, after } = yield* played((serve) => Effect.gen(function*() {
			// A No to what the engine asks first, as a session with no outage hears it.
			const untouched = yield* engine(serve);
			const first = yield* last(untouched, [io, europa]);
			if (first.question?._tag !== 'thing') return yield* Effect.die(new Error('the engine asked about no thing'));
			const answered: ReadonlyArray<Command> = [io, europa, { _tag: 'answer', thing: first.question.thing.id, value: 'no' }];
			const healthy = yield* last(untouched, answered);

			const { services, session, idle } = yield* switched(serve);
			services.flaky = true;
			const during = yield* last(session, [io, europa]);
			services.flaky = false;
			const next = yield* viewsOf(session, [io, europa]);
			yield* idle;
			const after = yield* last(session, answered);
			return { healthy, during, next, after };
		}));
		expect(during.status.phase).not.toBe('error');
		expect(during.status.partial).toBe('list');
		const nextLast = yield* requireLast(next);
		expect(nextLast.status.partial).toBe('list');
		expect(after.status.partial).toBeUndefined();
		expect(next.length).toBeGreaterThan(0);
		expect(Option.map(Arr.head(next), (view) => view.status.phase)).not.toEqual(Option.some('reading'));
		expect(quiet(after)).toEqual(quiet(healthy));
	}));

	it.effect('lets an explicit retry repair the displayed list during backoff, even after the old timer fires', () => played((serve) => Effect.gen(function*() {
		const { services, session, idle } = yield* switched(serve);
		services.flaky = true;
		const commands: ReadonlyArray<Command> = [io, europa];
		const initial = yield* last(session, commands);
		expect(initial.status.partial).toBe('list');
		yield* last(session, commands);
		yield* idle;
		services.flaky = false;
		const repaired = yield* last(session, commands, true);
		expect(repaired.guess).not.toBeNull();
		expect(repaired.status.partial).toBeUndefined();
		// The rest that began before the retry ends now.
		yield* elapse('10 seconds');
		const afterRest = yield* last(session, commands);
		expect(afterRest.status.partial).toBeUndefined();
	})));

	it.effect('joins the read of a list under way when asked to retry, rather than showing the list it replaces', () => played((serve) => Effect.gen(function*() {
		const { services, session } = yield* switched(serve);
		services.flaky = true;
		const first = yield* last(session, [io, europa]);
		expect(first.status.partial).toBe('list');
		services.flaky = false;
		// This run shows the partial list and reads it again behind itself.
		const refreshing = yield* last(session, [io, europa]);
		expect(refreshing.status.partial).toBe('list');
		const joined = yield* last(session, [io, europa], true);
		expect(joined.status.partial).toBeUndefined();
	})));

	it.effect('leaves a list alone for ten seconds after a read that did no better, and for twice as long after the next', () => Effect.gen(function*() {
		const refusedIn = yield* played((serve) => Effect.gen(function*() {
			const { services, session, idle } = yield* switched(serve);
			services.flaky = true;
			const refusedIn: Array<number> = [];
			const run = Effect.gen(function*() {
				const before = services.refused.length;
				yield* viewsOf(session, [io, europa]);
				yield* idle;
				refusedIn.push(services.refused.length - before);
			});
			// 0: the first read
			yield* run;
			// 1: a read again, which does no better; ten seconds' rest begins
			yield* run;
			// 2: resting
			yield* run;
			yield* elapse(Duration.seconds(10).pipe(Duration.subtract(Duration.millis(1))));
			// 3: still resting
			yield* run;
			yield* elapse('1 millis');
			// 4: a read again, which does no better; twenty seconds' rest begins
			yield* run;
			// 5: resting
			yield* run;
			yield* elapse(Duration.seconds(20).pipe(Duration.subtract(Duration.millis(1))));
			// 6: still resting
			yield* run;
			yield* elapse('1 millis');
			// 7: a read again
			yield* run;
			return refusedIn;
		}));
		expect(refusedIn).toHaveLength(8);
		const [r1, r2, r3, r4, r5, r6, r7] = yield* (refusedIn[1] !== undefined && refusedIn[2] !== undefined
			? Effect.succeed([refusedIn[1], refusedIn[2], refusedIn[3], refusedIn[4], refusedIn[5], refusedIn[6], refusedIn[7]] as const)
			: Effect.die(new Error('Expected 8 run counts')));
		// A run that starts a read of the list hears the services refuse more than a run that does not.
		expect(r2).toBeLessThan(r1);
		expect([r3, r4, r5, r6, r7]).toEqual([r2, r1, r2, r2, r1]);
	}));

	const refusedQueryCases: ReadonlyArray<readonly [string, string]> = [
		['the names and titles of the named things', 'SAMPLE(?en) AS ?english'],
		['which things have the shared facts', 'VALUES ?p {'],
		['the lists that Wikipedia keeps', 'ps:P4224'],
		['how many things have each fact', 'COUNT(*) AS ?n']
	];

	it.effect.each(refusedQueryCases)('shows a list as if nothing had been refused, once the services answer again for %s', ([, only]) => Effect.gen(function*() {
		const [healthy, after] = yield* played((serve) => Effect.gen(function*() {
			const untouched = yield* engine(serve);
			const healthy = yield* last(untouched, [io, europa]);
			const { services, session, idle } = yield* switched(serve);
			services.only = only;
			yield* viewsOf(session, [io, europa]);
			services.only = null;
			yield* viewsOf(session, [io, europa]);
			yield* idle;
			const after = yield* last(session, [io, europa]);
			return [healthy, after] as const;
		}));
		expect(quiet(after)).toEqual(quiet(healthy));
	}));

	/** How many queries the services refuse in a first run and in the run after it, and what that run shows last. */
	const twoRunsRefusing = (only: string) => played((serve) => Effect.gen(function*() {
		const untouched = yield* engine(serve);
		const healthy = yield* last(untouched, [io, europa]);
		const { services, session, idle } = yield* switched(serve);
		services.only = only;
		const refusedIn: Array<number> = [];
		let shown = healthy;
		for (let run = 0; run < 2; run++) {
			const before = services.refused.length;
			shown = yield* last(session, [io, europa]);
			yield* idle;
			refusedIn.push(services.refused.length - before);
		}
		return { healthy, shown, refusedIn };
	}));

	it.effect('reads a list again when the one query refused was one it can do without', () => Effect.gen(function*() {
		// The lists that Wikipedia keeps: a query that is allowed to run out of time.
		const { refusedIn, shown } = yield* twoRunsRefusing('ps:P4224');
		expect(shown.status.partial).toBe('list');
		expect(refusedIn[0]).toBeGreaterThan(0);
		expect(refusedIn[1]).toBeGreaterThan(0);
	}));

	it.effect('does not read a list again when what was refused was then answered asked another way', () => Effect.gen(function*() {
		// The members of several lists in one query. Refused, the engine asks for each list's members alone.
		const { healthy, shown, refusedIn } = yield* twoRunsRefusing('SELECT ?f ?x ?n WHERE');
		expect(refusedIn[0]).toBeGreaterThan(0);
		expect(refusedIn[1]).toBe(0);
		expect(shown.status.partial).toBeUndefined();
		expect(quiet(shown)).toEqual(quiet(healthy));
	}));

	it.effect('reads two things again after the query services were down for the whole of a first try', () => Effect.gen(function*() {
		const [healthy, during, after] = yield* played((serve) => Effect.gen(function*() {
			const untouched = yield* engine(serve);
			const healthy = yield* last(untouched, [io, europa]);
			const { services, session } = yield* switched(serve);
			services.down = true;
			const during = yield* last(session, [io, europa]);
			services.down = false;
			const after = yield* last(session, [io, europa]);
			return [healthy, during, after] as const;
		}));
		expect(during.status.phase).toBe('error');
		expect(quiet(after)).toEqual(quiet(healthy));
	}));

	it.effect('surfaces a timeout notice when a wbgetentities label read times out during lookUp', () => played((serve) => Effect.gen(function*() {
		let stallLabels = true;
		const stalled = yield* Deferred.make<void>();
		const session = yield* engine((url, init) => {
			if (stallLabels && url.searchParams.get('action') === 'wbgetentities') {
				return Deferred.done(stalled, Exit.void).pipe(Effect.andThen(Effect.never));
			}
			return serve(url, init);
		});
		const run = yield* Effect.forkChild(last(session, [io, europa]), { startImmediately: true });
		yield* Deferred.await(stalled);
		yield* TestClock.adjust(Duration.seconds(8));
		const during = yield* Fiber.join(run);
		expect(during.status.phase).toBe('asking');
		expect(during.status.slow).toBe('One lookup took too long. I’m continuing with the answers I have.');
		stallLabels = false;
		const after = yield* last(session, [io, europa]);
		expect(after.status.slow).toBeUndefined();
	})));

	it.effect('propagates a defect inside buildSpace as a defect instead of flattening to phase error', () => Effect.gen(function*() {
		const defect = new Error('unexpected defect in buildSpace');
		const baseNetwork = Network.layerTest(() => Effect.succeed(Response.json({ results: { bindings: [] } })));
		const brokenWikidata = Layer.effect(Wikidata, Effect.gen(function*() {
			const reader = yield* Wikidata;
			return Wikidata.of({ ...reader, things: () => Effect.die(defect) });
		})).pipe(Layer.provide(Wikidata.layer));
		const built = yield* Layer.build(
			sessionLayer.pipe(
				Layer.provide(brokenWikidata),
				Layer.provide(baseNetwork),
				Layer.provide(wordingLayer({ titleOf, theData }))
			)
		);
		const session = Context.get(built, Session);
		const views: Array<View> = [];
		const exit = yield* session.run([io, europa], false, (view) => Effect.sync(() => {
			views.push(view);
		})).pipe(Effect.exit);
		expect(Exit.isFailure(exit)).toBe(true);
		if (Exit.isFailure(exit)) {
			expect(Cause.hasDies(exit.cause)).toBe(true);
			expect(Cause.squash(exit.cause)).toBe(defect);
		}
		expect(Arr.some(views, (view) => view.status.phase === 'error')).toBe(false);
	}));

	it.effect('still enters exponential rest when the same gap repeats with a different failure reason', () => played((serve) => Effect.gen(function*() {
		let rulesHits = 0;
		const session = yield* engine((url, init) => {
			if (Str.includes(queryOf(init), 'ps:P4224')) {
				rulesHits += 1;
				return Effect.succeed(new Response(null, { status: rulesHits === 1 ? 500 : 504 }));
			}
			return serve(url, init);
		});
		// 1st read: rules gap with Transport (500)
		const first = yield* last(session, [io, europa]);
		expect(first.status.gaps).toEqual(['rules']);
		expect(rulesHits).toBe(1);
		// 2nd read: refresh gets same rules gap with TooSlow (504) -> must enter 10s rest
		yield* last(session, [io, europa]);
		yield* turn;
		yield* turn;
		expect(rulesHits).toBe(2);
		// 3rd read during rest: must NOT re-query rules
		yield* last(session, [io, europa]);
		yield* turn;
		yield* turn;
		expect(rulesHits).toBe(2);
	})));

	it.effect('uses default Wording when no wordingLayer is provided', () => played((serve) => Effect.gen(function*() {
		const built = yield* Layer.build(
			sessionLayer.pipe(
				Layer.provide(Wikidata.layer),
				Layer.provide(Network.layerTest(serve, pacing()))
			)
		);
		const session = Context.get(built, Session);
		const latest = yield* last(session, [io, europa]);
		expect(latest.status.phase).toBe('asking');
		expect(latest.guess).toBe('P361/P279*=Q3203');
	})));

	it.effect('ends a run at its next step once it is stopped, wherever that is', () => Effect.gen(function*() {
		const [whole, stopped] = yield* played((serve) => Effect.gen(function*() {
			const initialSession = yield* engine(serve);
			const whole = yield* viewsOf(initialSession, [io, europa]);
			const stopped: Array<Array<View>> = [];
			for (const at of whole.keys()) {
				const runSession = yield* engine(serve);
				const run = yield* follow(runSession, [io, europa], { holdAt: (views) => views.length === at + 1 });
				yield* run.reached;
				yield* Fiber.interrupt(run.fiber);
				stopped.push(run.views);
			}
			return [whole, stopped] as const;
		}));
		expect(whole.length).toBeGreaterThan(2);
		expect(stopped).toEqual(Arr.map(whole, (_, at) => Arr.take(whole, at + 1)));
	}));
});
