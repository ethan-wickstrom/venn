// The engine on Wikidata's recorded answers. `bun run record` asks the live services again and rewrites the
// recording; do that after a change to any query these tests reach, because a request is found by its exact text.
// It asks only for what the recording lacks. Delete the recording first to have every answer asked for again.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from '@effect/vitest';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Cause from 'effect/Cause';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import type * as Scope from 'effect/Scope';
import * as TestClock from 'effect/testing/TestClock';
import { READ_STAGES, type Command, type View } from '../contract.ts';
import { theData, titleOf } from '../data/titles.ts';
import { tableText, toCsv, toTsv } from '../export.ts';
import { accepted } from '../view.ts';
import { createSession, type EngineSession } from './session.ts';
import { replay, request, type Answer } from './recording.ts';
import { Network } from './net.ts';
import { Pacer, SITE_AGENT, SPARQL } from './wdqs.ts';

const FILE = new URL('./session.recorded.json', import.meta.url);
const RECORDING = process.env.RECORD === '1';
const Recording = Schema.Record(Schema.String, Schema.Struct({ status: Schema.Number, body: Schema.Unknown }));
const answers: Record<string, Answer> = existsSync(FILE) ? { ...Schema.decodeUnknownSync(Recording)(JSON.parse(readFileSync(FILE, 'utf8'))) } : {};
const kept = new Set<string>();
/** What answers the engine's requests. */
type Serve = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** Waits for the turns the network takes. Requests are Promises at the platform's edge, so the test waits on them there. */
const turn = Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));

/** Lets time pass: on recorded answers on the test clock, while recording on the wall clock, since live services pace. */
const elapse = (duration: Duration.Input) => RECORDING ? Effect.sleep(duration) : TestClock.adjust(duration);
/** On recorded answers a test is on the test clock. While recording it runs live. */
const test = RECORDING ? it.live : it.effect;

/** Plays a scenario on the recording. While recording, plays it until one whole pass needs nothing from the network,
 *  so the recording holds the requests a replay makes, whose order differs from a run that waits on real answers.
 *  Each pass owns the sessions it opens, and closes them when it ends. */
const played = Effect.fnUntraced(function*<A>(scenario: (serve: Serve) => Effect.Effect<A, never, Scope.Scope>) {
	for (;;) {
		const used = new Set<string>();
		const flying = new Set<Promise<unknown>>();
		const missed: string[] = [];
		const ask = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
			const { key } = request(input, init);
			used.add(key);
			const answer = answers[key];
			if (!answer) {
				missed.push(key);
				if (!RECORDING) throw new Error(`not in the recording: ${key.slice(0, 200)}`);
				const live = await fetch(input, { ...init, headers: { ...init?.headers, 'User-Agent': SITE_AGENT } });
				answers[key] = { status: live.status, body: live.ok ? await live.json() : null };
				return replay(answers[key]);
			}
			// A recorded answer comes in a turn of its own, as an answer from the network does. Without that the engine's
			// awaits would run in an order no network gives, and the order would change with every await added or removed.
			await new Promise((resolve) => setImmediate(resolve));
			return replay(answer);
		};
		const serve: Serve = (input, init) => {
			const asked = ask(input, init);
			flying.add(asked);
			void asked.then(() => flying.delete(asked), () => flying.delete(asked));
			return asked;
		};
		const result = yield* Effect.scoped(scenario(serve));
		yield* Effect.promise(async () => { while (flying.size > 0) await Promise.allSettled([...flying]); });
		if (RECORDING && missed.length > 0) continue;
		expect(missed).toEqual([]);
		for (const key of used) kept.add(key);
		return result;
	}
});

afterAll(() => {
	if (RECORDING) writeFileSync(FILE, JSON.stringify(Object.fromEntries([...kept].sort().map((key) => [key, answers[key]])), null, '\t') + '\n');
});

/** Recorded answers start each query at once. While recording, the live services are paced as the page paces them. */
const pacing = RECORDING ? Pacer.layer : Pacer.layerTest;
/** A session whose every request `serve` answers. Its network lives as long as the scope it is opened in. */
const engine = Effect.fnUntraced(function*(serve: Serve, pacer: Layer.Layer<Pacer> = pacing) {
	const context = yield* Layer.build(Network.layerTest(serve, pacer));
	return yield* Effect.provide(createSession({ titleOf, theData }), context);
});

/** Every View a run emits, in order, each handed to `each` as it comes, while the run waits. */
const viewsOf = (session: EngineSession, commands: Command[], retry = false, each: (view: View) => void = () => {}) => Effect.gen(function*() {
	const views: View[] = [];
	yield* Effect.scoped(session.run(commands, retry, (view) => Effect.sync(() => { views.push(view); each(view); })));
	return views;
});
const last = (session: EngineSession, commands: Command[], retry = false) => Effect.map(viewsOf(session, commands, retry), (views) => views.at(-1)!);

/** A run in a fiber of its own. Once `holdAt` says so, the run stays at that View until the test interrupts it. */
const follow = Effect.fnUntraced(function*(session: EngineSession, commands: Command[], options: { retry?: boolean; holdAt?: (views: View[]) => boolean } = {}) {
	const views: View[] = [];
	const held = yield* Deferred.make<void>();
	const fiber = yield* Effect.forkChild(Effect.scoped(session.run(commands, options.retry ?? false, (view) => Effect.suspend(() => {
		views.push(view);
		return options.holdAt?.(views) ? Effect.andThen(Deferred.succeed(held, undefined), Effect.never) : Effect.void;
	}))), { startImmediately: true });
	/** Settles once the run is held or has ended. */
	const reached = Effect.raceFirst(Deferred.await(held), Effect.asVoid(Fiber.await(fiber)));
	return { views, fiber, reached };
});

it.effect('searches independently of SPARQL and distinguishes failure, no matches and recovery', () => Effect.gen(function*() {
	let body: unknown = { error: { code: 'maxlag' } };
	const urls: string[] = [];
	const agents = new Set<string | null>();
	const session = yield* engine(async (url, init) => {
		urls.push(String(url));
		agents.add(new Headers(init?.headers).get('Api-User-Agent'));
		return Response.json(body);
	});
	expect(yield* Effect.flip(session.search('Tiger', ['Q140']))).toBeInstanceOf(Error);
	// A throttled answer leaves the host alone for five seconds.
	yield* TestClock.adjust('5 seconds');
	body = { search: [] };
	expect(yield* session.search('Tiger', ['Q140'])).toEqual([]);
	body = { search: [{ id: 'Q19939', label: 'tiger' }] };
	expect(yield* session.search('Tiger', ['Q140'])).toMatchObject([{ id: 'Q19939' }]);
	expect(urls.every((url) => url.includes('/w/api.php'))).toBe(true);
	expect([...agents]).toEqual(['Venn (https://github.com/ethan-wickstrom; list discovery)']);
}));

it.effect('keeps Wikipedia meanings in rank order and joins descriptions only by Wikidata ID', () => Effect.gen(function*() {
	const requests: string[] = [];
	const session = yield* engine(async input => {
		const params = new URL(String(input)).searchParams;
		if (params.get('action') === 'wbsearchentities') return Response.json({ search: [
			{ id: 'Q179014', label: 'Io', display: { description: { value: 'nymph' } } },
			{ id: 'Q5919763', label: 'Io', description: 'genus of plants' }
		] });
		requests.push(`${params.get('generator')}:${params.get('prop')}`);
		const pages = params.get('generator') === 'prefixsearch'
			? [{ index: 1, title: 'Io', pageprops: { wikibase_item: 'Q103375', disambiguation: '' } }]
			: [
				{ index: 2, title: 'Io (mythology)', pageprops: { wikibase_item: 'Q179014' }, description: 'Wikipedia myth' },
				{ index: 1, title: 'Io (moon)', pageprops: { wikibase_item: 'Q3123' }, description: 'Wikipedia moon' }
			];
		return Response.json({ query: { pages } });
	});
	expect(yield* session.search('Io', [])).toMatchObject([
		{ id: 'Q3123', label: 'Io (moon)', description: '' },
		{ id: 'Q179014', label: 'Io (mythology)', description: 'nymph' },
		{ id: 'Q5919763', label: 'Io', description: 'genus of plants' }
	]);
	expect(requests).toEqual(['prefixsearch:pageprops', 'search:pageprops']);
}));

const io: Command = { _tag: 'name', id: 'Q3123' };
const europa: Command = { _tag: 'name', id: 'Q3143' };

it.effect('rejoins a detached read without retrying failed shared labels as offered columns in the same round', () => Effect.gen(function*() {
	const gate = Promise.withResolvers<void>();
	const properties: string[] = [];
	let facts = 0;
	const session = yield* engine(async (input, init) => {
		const { key, query } = request(input, init);
		await gate.promise;
		if (query?.includes('SELECT ?x ?p ?v WHERE { VALUES ?x { wd:Q3123 wd:Q3143 }')) facts++;
		if (query?.includes('SAMPLE(?en)') && !query.includes('wd:Q3123 wd:Q3143 } OPTIONAL')) return new Response(null, { status: 500 });
		if (key.includes('wbgetentities')) properties.push(...new URL(String(input)).searchParams.get('ids')!.split('|'));
		const answer = answers[key];
		if (!answer) throw new Error(`not in the recording: ${key.slice(0, 200)}`);
		return replay(answer);
	});
	const first = yield* follow(session, [io, europa], { holdAt: (views) => views.length === 1 });
	yield* first.reached;
	yield* Fiber.interrupt(first.fiber);
	gate.resolve();
	yield* turn;
	const last = (yield* viewsOf(session, [io, europa])).at(-1)!;
	expect(facts).toBe(1);
	expect(last.guess).toBe('P361/P279*=Q3203');
	expect(properties).not.toContain('P3938');
	expect(last.shared.map(fact => fact.label)).toContain('have Q76684 as their P3938');
	expect(last.table.offered).toHaveLength(17);
}));

it.effect('starts facts and reports progress while labels are blocked; cancelling detaches the reader', () => Effect.gen(function*() {
	const gate = Promise.withResolvers<void>();
	const queries: string[] = [];
	const session = yield* engine(async (_, init) => {
		queries.push(String(init?.body instanceof URLSearchParams && init.body.get('query')));
		await gate.promise;
		return Response.json({ results: { bindings: [] } });
	});
	const run = yield* follow(session, [io, europa]);
	yield* Effect.ensuring(Effect.gen(function*() {
		while (run.views.length === 0 && !run.fiber.pollUnsafe()) yield* turn;
		expect(run.views[0]?.status.read?.stage).toBe('start');
		expect(queries.some((query) => query.includes('SELECT ?x ?p ?v'))).toBe(true);
		yield* Fiber.interrupt(run.fiber);
		const exit = yield* Fiber.await(run.fiber);
		expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
		expect(run.views).toHaveLength(1);
	}), Effect.sync(() => gate.resolve()));
}));

const labels = (view: View, zone: string) => view.table.rows.filter((row) => row.zone === zone).map((row) => row.label);
const guessed = (view: View) => view.lists.find((list) => list.key === view.guess)?.title;

describe('the engine, on recorded answers', { timeout: RECORDING ? 120_000 : 5_000 }, () => {
	test('says what it is reading, step by step, then guesses the list two things share and asks about a thing in doubt', () => Effect.gen(function*() {
		const views = yield* played((serve) => Effect.flatMap(engine(serve), (session) => viewsOf(session, [io, europa])));
		const last = views.at(-1)!;
		const reading = views.filter((view) => view.status.phase === 'reading');
		expect(reading.length).toBeGreaterThan(1);
		const stages = reading.map((view) => READ_STAGES.indexOf(view.status.read!.stage));
		expect(stages).toEqual([...stages].sort((a, b) => a - b));
		expect(views.slice(reading.length).map((view) => view.status.phase)).toEqual(views.slice(reading.length).map(() => 'asking'));
		expect([guessed(last), labels(last, 'yours'), labels(last, 'sure')]).toEqual(['Galilean moons', ['Io', 'Europa'], ['Ganymede', 'Callisto']]);
		expect(last.question?._tag).toBe('thing');
		expect([...labels(last, 'yours'), ...labels(last, 'sure')]).not.toContain(last.question?._tag === 'thing' && last.question.thing.label);
	}));

	test('reports gathering before labels arrive and gives its first guess while members are still loading', () => played((serve) => Effect.gen(function*() {
		const names = Promise.withResolvers<void>();
		const members = Promise.withResolvers<void>();
		let held = false, reported = false;
		const session = yield* engine(async (input, init) => {
			const query = init?.body instanceof URLSearchParams && init.body.get('query');
			if (query && query.includes('SAMPLE(?en)') && query.includes('wd:P31')) {
				held = true;
				await names.promise;
				held = false;
			}
			if (query && query.includes('SELECT ?f ?x ?n')) await members.promise;
			return serve(input, init);
		});
		const views = yield* Effect.ensuring(viewsOf(session, [io, europa], false, (view) => {
			if (view.status.read?.stage === 'loading') {
				if (held && view.status.read.facts > 0) reported = true;
				names.resolve();
			}
			if (view.guess) members.resolve();
		}), Effect.sync(() => { names.resolve(); members.resolve(); }));
		expect(reported).toBe(true);
		expect(views.find((view) => view.guess)?.status.read?.stage).toBe('loading');
	})));

	test('finds the column a typed year belongs to, with no service refusing the question', () => Effect.gen(function*() {
		const views = yield* played((serve) => Effect.flatMap(engine(serve), (session) => viewsOf(session, [{ ...io, cells: ['1610'] }, { ...europa, cells: ['1610'] }])));
		expect(views.at(-1)!.table.columns.filter((column) => column.from === 'typed').map((column) => column.label)).toEqual(['Year discovered']);
		const query = views.at(-1)!.query!.sparql;
		expect(query).toContain('BIND(YEAR(?value2date) AS ?value2)');
		expect(query).toContain('(MIN(?value2) AS ?Year_discovered)');
		expect(views.at(-1)!.table.rows.find((row) => row.id === io.id)?.cells).toContainEqual({
			text: '1610', source: 'Wikidata', url: 'https://www.wikidata.org/wiki/Q3123#P575'
		});
		expect(views.flatMap((view) => view.status.slow ?? [])).toEqual([]);
	}));

	test('grows surer of its guess after a No to a thing outside it, and does not ask about that thing again', () => Effect.gen(function*() {
		const [before, after] = yield* played((serve) => Effect.gen(function*() {
			const session = yield* engine(serve);
			const first = yield* last(session, [io, europa]);
			if (first.question?._tag !== 'thing') return yield* Effect.die(new Error('the engine asked about no thing'));
			const no: Command = { _tag: 'answer', thing: first.question.thing.id, value: 'no' };
			return [first, yield* last(session, [io, europa, no])] as const;
		}));
		const asked = before.question?._tag === 'thing' ? before.question.thing : null;
		const chance = (view: View) => view.lists.find((list) => list.key === view.guess)!.chance;
		expect(guessed(after)).toBe('Galilean moons');
		expect(chance(after)).toBeGreaterThan(chance(before));
		expect(after.question?._tag === 'thing' && after.question.thing.id).not.toBe(asked?.id);
		expect(after.table.rows.length).toBeLessThan(before.table.rows.length);
	}));

	test('shows a session opened on an answer what the session that heard the answer shows', () => Effect.gen(function*() {
		const [heard, opened] = yield* played((serve) => Effect.gen(function*() {
			const session = yield* engine(serve);
			const first = yield* last(session, [io, europa]);
			if (first.question?._tag !== 'thing') return yield* Effect.die(new Error('the engine asked about no thing'));
			const answered: Command[] = [io, europa, { _tag: 'answer', thing: first.question.thing.id, value: 'no' }];
			return [yield* last(session, answered), yield* last(yield* engine(serve), answered)] as const;
		}));
		expect(heard.table.offered.length).toBeGreaterThan(6);
		expect(heard.table.offered.every((column) => column.label && column.label !== column.property)).toBe(true);
		expect(opened).toEqual(heard);
	}));

	test('finishes two runs asked at once, each with its own answer', () => Effect.gen(function*() {
		const { alone, session, preview, other } = yield* played((serve) => Effect.gen(function*() {
			const first = yield* last(yield* engine(serve), [io, europa]);
			const other = first.lists.find((list) => list.key !== first.guess)!;
			const fresh = yield* engine(serve);
			const both = yield* Effect.all([last(fresh, [io, europa]), last(fresh, [io, europa, { _tag: 'rule', list: other.key, value: 'yes' }])], { concurrency: 'unbounded' });
			return { alone: first, session: both[0], preview: both[1], other };
		}));
		expect(session).toEqual(alone);
		expect([preview.status.phase, guessed(preview)]).toEqual(['asking', other.title]);
	}));

	test('tells each of two runs at once what a failing service did while it ran', () => Effect.gen(function*() {
		const [first, second] = yield* played((serve) => Effect.gen(function*() {
			// Refuse optional column discovery while preserving the question.
			const session = yield* engine((input, init) => request(input, init).query?.includes('SELECT ?p ?type') ? Promise.resolve(new Response(null, { status: 500 })) : serve(input, init));
			return yield* Effect.all([viewsOf(session, [io, europa]), viewsOf(session, [io, europa])], { concurrency: 'unbounded' });
		}));
		const said = (views: View[]) => views.flatMap((view) => view.status.slow ?? []);
		expect(said(first).length).toBeGreaterThan(0);
		expect(said(second)).toEqual(said(first));
		expect(first.at(-1)!.status.phase).toBe('asking');
	}));

	/** Wikidata's query services behind three switches: while `down`, each of them refuses every query, while `flaky`,
	 *  about every third query, picked by its text so that the same ones are refused however the requests fall, and
	 *  while `only` is set, the queries that hold that text. */
	const switched = Effect.fnUntraced(function*(serve: Serve, pacer?: Layer.Layer<Pacer>) {
		const services: { down: boolean; flaky: boolean; only: string | null; refused: string[] } = { down: false, flaky: false, only: null, refused: [] };
		const third = (query: string) => [...query].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 3 === 1;
		let onTheirWay = 0;
		const switchboard: Serve = (input, init) => {
			const query = init?.body instanceof URLSearchParams ? (init.body.get('query') ?? '') : '';
			if (String(input) !== SPARQL || !(services.down || (services.flaky && third(String(new URLSearchParams({ query })))) || (services.only !== null && query.includes(services.only)))) {
				onTheirWay++;
				return serve(input, init).finally(() => onTheirWay--);
			}
			services.refused.push(`${String(input)} ${String(init?.body)}`);
			return Promise.resolve(new Response(null, { status: 500 }));
		};
		/** Settles when the engine has gone two turns with no request on its way: what it read behind a run has arrived. */
		const idle = Effect.gen(function*() {
			for (let still = 0; still < 2; still = onTheirWay ? 0 : still + 1) yield* turn;
		});
		return { services, session: yield* engine(switchboard, pacer), idle };
	});
	const quiet = (view: View): View => ({ ...view, status: { ...view.status, slow: undefined } });

	test.each(['initial load', 'refresh'])('ends both observers after a rejected %s and lets them rejoin', (stage) => Effect.gen(function*() {
		const unhandled: unknown[] = [];
		const record = (reason: unknown) => unhandled.push(reason);
		yield* Effect.acquireRelease(Effect.sync(() => process.on('unhandledRejection', record)), () => Effect.sync(() => {
			process.off('unhandledRejection', record);
			expect.soft(unhandled).toEqual([]);
		}));
		yield* played((serve) => Effect.gen(function*() {
			const commands = [io, europa];
			let broken = false;
			const { session, services, idle } = yield* switched(serve, Layer.effect(Pacer, Effect.gen(function*() {
				const pacer = yield* Pacer;
				return Pacer.of({ paced: (start) => Effect.suspend(() => broken ? Effect.die(new Error('pacer failed')) : pacer.paced(start)) });
			})).pipe(Layer.provide(pacing)));
			if (stage === 'refresh') {
				services.only = 'ps:P4224';
				const first = yield* last(session, commands);
				expect(first.status.gaps).toEqual(['rules']);
				yield* idle;
				services.only = null;
			}
			broken = true;
			const readers = [yield* follow(session, commands, { retry: stage === 'refresh' }), yield* follow(session, commands, { retry: stage === 'refresh' })];
			// The faulty pacer rejects without I/O, so both observers end once the turns drain, with no one stopping them.
			yield* idle;
			expect.soft(readers.map((reader) => reader.fiber.pollUnsafe() !== undefined)).toEqual([true, true]);
			yield* Effect.forEach(readers, (reader) => Fiber.interrupt(reader.fiber));
			for (const reader of readers) {
				const view = reader.views.at(-1)!;
				expect(view.status.phase).toBe('error');
				expect(view.status.partial).toBeUndefined();
			}
			if (stage === 'refresh') {
				const kept = yield* last(session, commands);
				expect(guessed(kept)).toBe('Galilean moons');
				expect(kept.status.gaps).toEqual(['rules']);
			}
			broken = false;
			const fresh = yield* last(session, commands, stage === 'refresh');
			expect(guessed(fresh)).toBe('Galilean moons');
			expect(fresh.status.partial).toBeUndefined();
			yield* idle;
		}));
	}));

	test.each([false, true])('keeps a category through a statement outage, confirmation and export (recovery: %s)', (recover) => played((serve) => Effect.gen(function*() {
		const { services, session, idle } = yield* switched(serve);
		services.only = '?x ?p ?v . FILTER(STRSTARTS';
		const commands: Command[] = [io, europa];
		const first = yield* last(session, commands);
		expect(services.refused.length).toBeGreaterThan(0);
		expect(first.status.partial).toBe('list');
		expect(first.guess).toMatch(/^cat:/);
		commands.push({ _tag: 'answer', thing: 'Q194', value: 'no' }); // Rings of Saturn
		const answered = yield* last(session, commands);
		expect(answered.status.partial).toBe('list');
		const category = 'cat:Category:Galilean moons';
		expect(answered.lists.map((list) => list.key)).toContain(category);
		commands.push({ _tag: 'pick', list: category });
		const confirmed = yield* last(session, commands);
		expect(accepted(confirmed)).toBe(true);
		expect(confirmed.guess).toBe(category);
		expect(confirmed.query?.url).toBe(`https://query-next.wikidata.org/#${encodeURIComponent(confirmed.query!.sparql)}`);
		expect(confirmed.table.rows.map((row) => row.id).sort()).toEqual(['Q3123', 'Q3134', 'Q3143', 'Q3169']);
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
			expect(header.includes('List status')).toBe(partial);
			expect(view.status.gaps).toEqual(partial ? ['facts'] : undefined);
			for (const encode of [toCsv, toTsv]) expect(encode(header, rows).match(/I couldn’t check facts on Wikidata/g) ?? []).toHaveLength(partial ? rows.length : 0);
		}
	})));

	test('asks for confirmation again if the saved pick no longer resolves', () => played((serve) => Effect.gen(function*() {
		const session = yield* engine(serve);
		const first = yield* last(session, [io, europa]);
		if (first.question?._tag !== 'thing') return yield* Effect.die(new Error('Expected a moon question'));
		const commands: Command[] = [io, europa, { _tag: 'answer', thing: first.question.thing.id, value: 'no' }];
		const proposed = yield* last(session, commands);
		expect(proposed.question?._tag).toBe('closing');
		const restored = yield* last(session, [...commands, { _tag: 'pick', list: 'cat:Category:Removed' }]);
		expect(accepted(restored)).toBe(false);
		expect(restored.question).toMatchObject({ _tag: 'closing', list: proposed.guess, text: expect.stringContaining('couldn’t find') });
		expect(restored.change).toBeNull();
		const confirmed = yield* last(session, [...commands, { _tag: 'pick', list: proposed.guess! }]);
		expect(accepted(confirmed)).toBe(true);
		expect(confirmed.guess).toBe(proposed.guess);
	})));

	test.each([
		['a column it was asked to add', [io, europa, { _tag: 'column', property: 'P61' }]],
		['details typed beside the names', [{ ...io, cells: ['1610'] }, { ...europa, cells: ['1610'] }]],
		['a thing it had not read about', [io, europa, { _tag: 'answer', thing: 'Q7547', value: 'yes' }]]
	] satisfies [string, Command[]][])('shows %s as if the query services had never been down, once they are back', ([, commands]) => Effect.gen(function*() {
		const [healthy, during, after] = yield* played((serve) => Effect.gen(function*() {
			const untouched = yield* engine(serve);
			yield* viewsOf(untouched, [io, europa]);
			const healthy = yield* last(untouched, commands);
			const { services, session } = yield* switched(serve);
			yield* viewsOf(session, [io, europa]);
			services.down = true;
			const during = yield* last(session, commands);
			services.down = false;
			return [healthy, during, yield* last(session, commands)] as const;
		}));
		expect(quiet(during)).not.toEqual(quiet(healthy));
		expect(quiet(after)).toEqual(quiet(healthy));
	}));

	test.each([
		['the columns to offer', 'wikibase:propertyType ?type', [io, europa]],
		['the cells of a column it was asked to add', '} ?x wdt:P61 ?v . }', [io, europa, { _tag: 'column', property: 'P61' }]]
	] satisfies [string, string, Command[]][])('says it could not read %s when their answer made no sense, and shows them once it does', ([, marker, commands]) => Effect.gen(function*() {
		const [healthy, during, after] = yield* played((serve) => Effect.gen(function*() {
			const healthy = yield* last(yield* engine(serve), commands);
			let garbled = true;
			// An answer with a row that binds nothing: a service that answered, but not what was asked.
			const session = yield* engine((input, init) => {
				const query = init?.body instanceof URLSearchParams ? (init.body.get('query') ?? '') : '';
				return garbled && query.includes(marker)
					? Promise.resolve(Response.json({ head: { vars: ['x', 'v'] }, results: { bindings: [{}] } }))
					: serve(input, init);
			});
			const during = yield* last(session, commands);
			garbled = false;
			return [healthy, during, yield* last(session, commands)] as const;
		}));
		expect(healthy.status.slow).toBeUndefined();
		expect(quiet(during)).not.toEqual(quiet(healthy));
		expect(during.status.slow).toBe('One lookup failed. I’m continuing with the answers I have.');
		expect(after).toEqual(healthy);
	}));

	test('shows a first table as if the query services had never been down, when they went down as it began to ask', () => Effect.gen(function*() {
		const { healthy, during, after, refused } = yield* played((serve) => Effect.gen(function*() {
			const healthy = yield* last(yield* engine(serve), [io, europa]);
			const { services, session } = yield* switched(serve);
			const during = (yield* viewsOf(session, [io, europa], false, (view) => { services.down = view.status.phase !== 'reading'; })).at(-1)!;
			services.down = false;
			return { healthy, during, after: yield* last(session, [io, europa]), refused: services.refused };
		}));
		// What a service refused, the run does not ask it again; the next run does.
		expect(refused.length).toBeGreaterThan(0);
		expect(new Set(refused).size).toBe(refused.length);
		expect(quiet(during)).not.toEqual(quiet(healthy));
		expect(quiet(after)).toEqual(quiet(healthy));
	}));

	test('shows a first View without asking again for a name it was just refused, and asks for it after that View', () => Effect.gen(function*() {
		const [before, atFirstView, atLastView] = yield* played((serve) => Effect.gen(function*() {
			const { services, session } = yield* switched(serve);
			// Distance from Earth: a property the first run had no reason to read the name of.
			const withColumn: Command[] = [io, europa, { _tag: 'column', property: 'P2583' }];
			yield* viewsOf(session, [io, europa]);
			services.down = true;
			yield* viewsOf(session, withColumn);
			const before = services.refused.length;
			const counts: number[] = [];
			yield* viewsOf(session, withColumn, false, () => { counts.push(services.refused.length); });
			return [before, counts[0]!, counts.at(-1)!] as const;
		}));
		expect(before).toBeGreaterThan(0);
		expect(atFirstView).toBe(before);
		expect(atLastView).toBeGreaterThan(before);
	}));

	test('reads a list again behind the next run when part of its first read was refused, and then goes on as if nothing had been', () => Effect.gen(function*() {
		const { healthy, during, next, after } = yield* played((serve) => Effect.gen(function*() {
			// A No to what the engine asks first, as a session with no outage hears it.
			const untouched = yield* engine(serve);
			const first = yield* last(untouched, [io, europa]);
			if (first.question?._tag !== 'thing') return yield* Effect.die(new Error('the engine asked about no thing'));
			const answered: Command[] = [io, europa, { _tag: 'answer', thing: first.question.thing.id, value: 'no' }];
			const healthy = yield* last(untouched, answered);

			const { services, session, idle } = yield* switched(serve);
			services.flaky = true;
			const during = yield* last(session, [io, europa]);
			services.flaky = false;
			const next = yield* viewsOf(session, [io, europa]);
			yield* idle;
			return { healthy, during, next, after: yield* last(session, answered) };
		}));
		expect(during.status.phase).not.toBe('error');
		expect(during.status.partial).toBe('list');
		expect(next.at(-1)?.status.partial).toBe('list');
		expect(after.status.partial).toBeUndefined();
		expect(next[0]!.status.phase).not.toBe('reading');
		expect(quiet(after)).toEqual(quiet(healthy));
	}));

	test('lets an explicit retry repair the displayed list during backoff, even after the old timer fires', () => played((serve) => Effect.gen(function*() {
		const { services, session, idle } = yield* switched(serve);
		services.flaky = true;
		const commands = [io, europa];
		expect((yield* last(session, commands)).status.partial).toBe('list');
		yield* last(session, commands);
		yield* idle;
		services.flaky = false;
		const repaired = yield* last(session, commands, true);
		expect(repaired.guess).toBeTruthy();
		expect(repaired.status.partial).toBeUndefined();
		// The rest that began before the retry ends now.
		yield* elapse('10 seconds');
		expect((yield* last(session, commands)).status.partial).toBeUndefined();
	})));

	test('joins the read of a list under way when asked to retry, rather than showing the list it replaces', () => played((serve) => Effect.gen(function*() {
		const { services, session } = yield* switched(serve);
		services.flaky = true;
		expect((yield* last(session, [io, europa])).status.partial).toBe('list');
		services.flaky = false;
		// This run shows the partial list and reads it again behind itself.
		expect((yield* last(session, [io, europa])).status.partial).toBe('list');
		expect((yield* last(session, [io, europa], true)).status.partial).toBeUndefined();
	})));

	test('leaves a list alone for ten seconds after a read that did no better, and for twice as long after the next', () => Effect.gen(function*() {
		const refusedIn = yield* played((serve) => Effect.gen(function*() {
			const { services, session, idle } = yield* switched(serve);
			services.flaky = true;
			const refusedIn: number[] = [];
			const run = Effect.gen(function*() {
				const before = services.refused.length;
				yield* viewsOf(session, [io, europa]);
				yield* idle;
				refusedIn.push(services.refused.length - before);
			});
			yield* run; // 0: the first read
			yield* run; // 1: a read again, which does no better; ten seconds' rest begins
			yield* run; // 2: resting
			yield* elapse(Duration.subtract(Duration.seconds(10), Duration.millis(1)));
			yield* run; // 3: still resting
			yield* elapse('1 millis');
			yield* run; // 4: a read again, which does no better; twenty seconds' rest begins
			yield* run; // 5: resting
			yield* elapse(Duration.subtract(Duration.seconds(20), Duration.millis(1)));
			yield* run; // 6: still resting
			yield* elapse('1 millis');
			yield* run; // 7: a read again
			return refusedIn;
		}));
		// A run that starts a read of the list hears the services refuse more than a run that does not.
		expect(refusedIn[2]).toBeLessThan(refusedIn[1]!);
		expect([refusedIn[3], refusedIn[4], refusedIn[5], refusedIn[6], refusedIn[7]]).toEqual([refusedIn[2], refusedIn[1], refusedIn[2], refusedIn[2], refusedIn[1]]);
	}));

	test.each([
		['the names and titles of the named things', 'SAMPLE(?en) AS ?english'],
		['which things have the shared facts', 'VALUES ?p {'],
		['the lists that Wikipedia keeps', 'ps:P4224'],
		['how many things have each fact', 'COUNT(*) AS ?n']
	])('shows a list as if nothing had been refused, once the services answer again for %s', ([, only]) => Effect.gen(function*() {
		const [healthy, after] = yield* played((serve) => Effect.gen(function*() {
			const healthy = yield* last(yield* engine(serve), [io, europa]);
			const { services, session, idle } = yield* switched(serve);
			services.only = only;
			yield* viewsOf(session, [io, europa]);
			services.only = null;
			yield* viewsOf(session, [io, europa]);
			yield* idle;
			return [healthy, yield* last(session, [io, europa])] as const;
		}));
		expect(quiet(after)).toEqual(quiet(healthy));
	}));

	/** How many queries the services refuse in a first run and in the run after it, and what that run shows last. */
	const twoRunsRefusing = (only: string) => played((serve) => Effect.gen(function*() {
		const healthy = yield* last(yield* engine(serve), [io, europa]);
		const { services, session, idle } = yield* switched(serve);
		services.only = only;
		const refusedIn: number[] = [];
		let shown = healthy;
		for (let run = 0; run < 2; run++) {
			const before = services.refused.length;
			shown = yield* last(session, [io, europa]);
			yield* idle;
			refusedIn.push(services.refused.length - before);
		}
		return { healthy, shown, refusedIn };
	}));

	test('reads a list again when the one query refused was one it can do without', () => Effect.gen(function*() {
		// The lists that Wikipedia keeps: a query that is allowed to run out of time.
		const { refusedIn, shown } = yield* twoRunsRefusing('ps:P4224');
		expect(shown.status.partial).toBe('list');
		expect(refusedIn[0]).toBeGreaterThan(0);
		expect(refusedIn[1]).toBeGreaterThan(0);
	}));

	test('does not read a list again when what was refused was then answered asked another way', () => Effect.gen(function*() {
		// The members of several lists in one query. Refused, the engine asks for each list's members alone.
		const { healthy, shown, refusedIn } = yield* twoRunsRefusing('SELECT ?f ?x ?n WHERE');
		expect(refusedIn[0]).toBeGreaterThan(0);
		expect(refusedIn[1]).toBe(0);
		expect(shown.status.partial).toBeUndefined();
		expect(quiet(shown)).toEqual(quiet(healthy));
	}));

	test('reads two things again after the query services were down for the whole of a first try', () => Effect.gen(function*() {
		const [healthy, during, after] = yield* played((serve) => Effect.gen(function*() {
			const healthy = yield* last(yield* engine(serve), [io, europa]);
			const { services, session } = yield* switched(serve);
			services.down = true;
			const during = yield* last(session, [io, europa]);
			services.down = false;
			return [healthy, during, yield* last(session, [io, europa])] as const;
		}));
		expect(during.status.phase).toBe('error');
		expect(quiet(after)).toEqual(quiet(healthy));
	}));

	test('ends a run at its next step once it is stopped, wherever that is', () => Effect.gen(function*() {
		const [whole, stopped] = yield* played((serve) => Effect.gen(function*() {
			const whole = yield* viewsOf(yield* engine(serve), [io, europa]);
			const stopped: View[][] = [];
			for (const at of whole.keys()) {
				const run = yield* follow(yield* engine(serve), [io, europa], { holdAt: (views) => views.length === at + 1 });
				yield* run.reached;
				yield* Fiber.interrupt(run.fiber);
				stopped.push(run.views);
			}
			return [whole, stopped] as const;
		}));
		expect(whole.length).toBeGreaterThan(2);
		expect(stopped).toEqual(whole.map((_, at) => whole.slice(0, at + 1)));
	}));
});
