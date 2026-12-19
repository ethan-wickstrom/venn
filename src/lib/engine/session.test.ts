// The engine on Wikidata's recorded answers. `bun run record` asks the live services again and rewrites the
// recording; do that after a change to any query these tests reach, because a request is found by its exact text.
// It asks only for what the recording lacks. Delete the recording first to have every answer asked for again.

import { getEventListeners } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { READ_STAGES, type Command, type View } from '../contract.ts';
import { theData, titleOf } from '../data/titles.ts';
import { tableText, toCsv, toTsv } from '../export.ts';
import { accepted } from '../view.ts';
import type { Platform } from './index.ts';
import { createSession } from './testing.ts';
import { replay, request, type Answer } from './recording.ts';
import { queryPacer, SITE_AGENT, SPARQL } from './wdqs.ts';

const FILE = new URL('./session.recorded.json', import.meta.url);
const RECORDING = process.env.RECORD === '1';
const answers: Record<string, Answer> = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {};
const kept = new Set<string>();

/** Plays a scenario on the recording. While recording, plays it until one whole pass needs nothing from the network,
 *  so the recording holds the requests a replay makes, whose order differs from a run that waits on real answers. */
async function played<T>(scenario: (platform: Platform) => Promise<T>): Promise<T> {
	for (;;) {
		const used = new Set<string>();
		const flying = new Set<Promise<unknown>>();
		const missed: string[] = [];
		const ask = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
			const { key } = request(input, init);
			used.add(key);
			if (!answers[key]) {
				missed.push(key);
				if (!RECORDING) throw new Error(`not in the recording: ${key.slice(0, 200)}`);
				const live = await fetch(input, { ...init, headers: { ...init?.headers, 'User-Agent': SITE_AGENT } });
				// A busy service is asked again, so only what it says in the end is kept. A refusal is an answer, and is kept.
				if (live.status === 429 || live.status === 503) return live;
				answers[key] = { status: live.status, body: live.ok ? await live.json() : null };
			}
			// A recorded answer comes in a turn of its own, as an answer from the network does. Without that the engine's
			// awaits would run in an order no network gives, and the order would change with every await added or removed.
			await new Promise((resolve) => setImmediate(resolve));
			return replay(answers[key]);
		};
		const platform: Platform = {
			beforeQuery: RECORDING ? queryPacer() : undefined,
			fetch: (input, init) => {
				const asked = ask(input, init);
				flying.add(asked);
				void asked.then(() => flying.delete(asked), () => flying.delete(asked));
				return asked;
			},
			wait: (ms) => new Promise((resolve) => setTimeout(resolve, RECORDING ? ms : 0))
		};
		const result = await scenario(platform);
		while (flying.size > 0) await Promise.allSettled([...flying]);
		if (RECORDING && missed.length > 0) continue;
		expect(missed).toEqual([]);
		for (const key of used) kept.add(key);
		return result;
	}
}

afterAll(() => {
	if (RECORDING) writeFileSync(FILE, JSON.stringify(Object.fromEntries([...kept].sort().map((key) => [key, answers[key]])), null, '\t') + '\n');
});

const engine = (platform: Platform) => createSession(platform, { titleOf, theData });

it('searches independently of SPARQL and distinguishes failure, no matches and recovery', async () => {
	let body: unknown = { error: { code: 'maxlag' } };
	const urls: string[] = [];
	const agents = new Set<string | null>();
	const session = engine({ fetch: async (url, init) => {
		urls.push(String(url));
		agents.add(new Headers(init?.headers).get('Api-User-Agent'));
		return Response.json(body);
	}, wait: async () => {} });
	await expect(session.search('Tiger', ['Q140'])).rejects.toThrow();
	body = { search: [] };
	expect(await session.search('Tiger', ['Q140'])).toEqual([]);
	body = { search: [{ id: 'Q19939', label: 'tiger' }] };
	expect(await session.search('Tiger', ['Q140'])).toMatchObject([{ id: 'Q19939' }]);
	expect(urls.every((url) => url.includes('/w/api.php'))).toBe(true);
	expect([...agents]).toEqual(['Venn (https://github.com/ethan-wickstrom; list discovery)']);
});

it('keeps Wikipedia meanings in rank order and joins descriptions only by Wikidata ID', async () => {
	const requests: string[] = [];
	const session = engine({ fetch: async input => {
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
	}, wait: async () => {} });
	try {
		expect(await session.search('Io', [])).toMatchObject([
			{ id: 'Q3123', label: 'Io (moon)', description: '' },
			{ id: 'Q179014', label: 'Io (mythology)', description: 'nymph' },
			{ id: 'Q5919763', label: 'Io', description: 'genus of plants' }
		]);
		expect(requests).toEqual(['prefixsearch:pageprops', 'search:pageprops']);
	} finally {
		await session.close();
	}
});

async function viewsOf(run: AsyncIterable<View>): Promise<View[]> {
	const views: View[] = [];
	for await (const view of run) views.push(view);
	return views;
}

const io: Command = { _tag: 'name', id: 'Q3123' };
const europa: Command = { _tag: 'name', id: 'Q3143' };

it('rejoins a detached read without retrying failed shared labels as offered columns in the same round', async () => {
	const gate = Promise.withResolvers<void>();
	const properties: string[] = [];
	let facts = 0;
	const session = engine({ wait: async () => {}, fetch: async (input, init) => {
		const { key, query } = request(input, init);
		await gate.promise;
		if (query?.includes('SELECT ?x ?p ?v WHERE { VALUES ?x { wd:Q3123 wd:Q3143 }')) facts++;
		if (query?.includes('SAMPLE(?en)') && !query.includes('wd:Q3123 wd:Q3143 } OPTIONAL')) return new Response(null, { status: 500 });
		if (key.includes('wbgetentities')) properties.push(...new URL(String(input)).searchParams.get('ids')!.split('|'));
		return replay(answers[key]);
	} });
	try {
		const stop = new AbortController();
		const first = session.run([io, europa], stop.signal);
		await first.next();
		stop.abort();
		await first.return(undefined);
		gate.resolve();
		await new Promise(resolve => setImmediate(resolve));
		const last = (await viewsOf(session.run([io, europa]))).at(-1)!;
		expect(facts).toBe(1);
		expect(last.guess).toBe('P361/P279*=Q3203');
		expect(properties).not.toContain('P3938');
		expect(last.shared.map(fact => fact.label)).toContain('have Q76684 as their P3938');
		expect(last.table.offered).toHaveLength(17);
	} finally { await session.close(); }
});

it('starts facts and reports progress while labels are blocked; cancelling detaches the reader', async () => {
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	const queries: string[] = [];
	const session = engine({ wait: async () => {}, fetch: async (_, init) => {
		queries.push(String(init?.body instanceof URLSearchParams && init.body.get('query')));
		await gate;
		return Response.json({ results: { bindings: [] } });
	} });
	const stop = new AbortController();
	const run = session.run([io, europa], stop.signal)[Symbol.asyncIterator]();
	try {
		expect((await run.next()).value.status.read.stage).toBe('start');
		expect(queries.some((query) => query.includes('SELECT ?x ?p ?v'))).toBe(true);
		const waiting = run.next();
		stop.abort();
		expect((await waiting).done).toBe(true);
	} finally { release(); }
});
const labels = (view: View, zone: string) => view.table.rows.filter((row) => row.zone === zone).map((row) => row.label);
const guessed = (view: View) => view.lists.find((list) => list.key === view.guess)?.title;

describe('the engine, on recorded answers', { timeout: RECORDING ? 120_000 : 5_000 }, () => {
	it('says what it is reading, step by step, then guesses the list two things share and asks about a thing in doubt', async () => {
		const views = await played((platform) => viewsOf(engine(platform).run([io, europa])));
		const last = views.at(-1)!;
		const reading = views.filter((view) => view.status.phase === 'reading');
		expect(reading.length).toBeGreaterThan(1);
		const stages = reading.map((view) => READ_STAGES.indexOf(view.status.read!.stage));
		expect(stages).toEqual([...stages].sort((a, b) => a - b));
		expect(views.slice(reading.length).map((view) => view.status.phase)).toEqual(views.slice(reading.length).map(() => 'asking'));
		expect([guessed(last), labels(last, 'yours'), labels(last, 'sure')]).toEqual(['Galilean moons', ['Io', 'Europa'], ['Ganymede', 'Callisto']]);
		expect(last.question?._tag).toBe('thing');
		expect([...labels(last, 'yours'), ...labels(last, 'sure')]).not.toContain(last.question?._tag === 'thing' && last.question.thing.label);
	});

	it('reports gathering before labels arrive and gives its first guess while members are still loading', async () => {
		await played(async (platform) => {
			const labels = Promise.withResolvers<void>();
			const members = Promise.withResolvers<void>();
			let held = false, reported = false;
			const session = engine({ ...platform, fetch: async (input, init) => {
				const query = init?.body instanceof URLSearchParams && init.body.get('query');
				if (query && query.includes('SAMPLE(?en)') && query.includes('wd:P31')) {
					held = true;
					await labels.promise;
					held = false;
				}
				if (query && query.includes('SELECT ?f ?x ?n')) await members.promise;
				return platform.fetch(input, init);
			} });
			const views: View[] = [];
			try {
				for await (const view of session.run([io, europa])) {
					views.push(view);
					if (view.status.read?.stage === 'loading') {
						if (held && view.status.read.facts > 0) reported = true;
						labels.resolve();
					}
					if (view.guess) members.resolve();
				}
			} finally { labels.resolve(); members.resolve(); }
			expect(reported).toBe(true);
			expect(views.find((view) => view.guess)?.status.read?.stage).toBe('loading');
		});
	});

	it('finds the column a typed year belongs to, with no service refusing the question', async () => {
		const views = await played((platform) => viewsOf(engine(platform).run([{ ...io, cells: ['1610'] }, { ...europa, cells: ['1610'] }])));
		expect(views.at(-1)!.table.columns.filter((column) => column.from === 'typed').map((column) => column.label)).toEqual(['Year discovered']);
		const query = views.at(-1)!.query!.sparql;
		expect(query).toContain('BIND(YEAR(?value2date) AS ?value2)');
		expect(query).toContain('(MIN(?value2) AS ?Year_discovered)');
		expect(views.at(-1)!.table.rows.find((row) => row.id === io.id)?.cells).toContainEqual({
			text: '1610', source: 'Wikidata', url: 'https://www.wikidata.org/wiki/Q3123#P575'
		});
		expect(views.flatMap((view) => view.status.slow ?? [])).toEqual([]);
	});

	it('grows surer of its guess after a No to a thing outside it, and does not ask about that thing again', async () => {
		const [before, after] = await played(async (platform) => {
			const session = engine(platform);
			const first = (await viewsOf(session.run([io, europa]))).at(-1)!;
			if (first.question?._tag !== 'thing') throw new Error('the engine asked about no thing');
			const no: Command = { _tag: 'answer', thing: first.question.thing.id, value: 'no' };
			return [first, (await viewsOf(session.run([io, europa, no]))).at(-1)!];
		});
		const asked = before.question?._tag === 'thing' ? before.question.thing : null;
		const chance = (view: View) => view.lists.find((list) => list.key === view.guess)!.chance;
		expect(guessed(after)).toBe('Galilean moons');
		expect(chance(after)).toBeGreaterThan(chance(before));
		expect(after.question?._tag === 'thing' && after.question.thing.id).not.toBe(asked?.id);
		expect(after.table.rows.length).toBeLessThan(before.table.rows.length);
	});

	it('shows a session opened on an answer what the session that heard the answer shows', async () => {
		const [heard, opened] = await played(async (platform) => {
			const session = engine(platform);
			const first = (await viewsOf(session.run([io, europa]))).at(-1)!;
			if (first.question?._tag !== 'thing') throw new Error('the engine asked about no thing');
			const answered: Command[] = [io, europa, { _tag: 'answer', thing: first.question.thing.id, value: 'no' }];
			return [(await viewsOf(session.run(answered))).at(-1)!, (await viewsOf(engine(platform).run(answered))).at(-1)!];
		});
		expect(heard.table.offered.length).toBeGreaterThan(6);
		expect(heard.table.offered.every((column) => column.label && column.label !== column.property)).toBe(true);
		expect(opened).toEqual(heard);
	});

	it('finishes two runs asked at once, each with its own answer', async () => {
		const { alone, session, preview, other } = await played(async (platform) => {
			const first = (await viewsOf(engine(platform).run([io, europa]))).at(-1)!;
			const other = first.lists.find((list) => list.key !== first.guess)!;
			const fresh = engine(platform);
			const both = await Promise.all([viewsOf(fresh.run([io, europa])), viewsOf(fresh.run([io, europa, { _tag: 'rule', list: other.key, value: 'yes' }]))]);
			return { alone: first, session: both[0].at(-1)!, preview: both[1].at(-1)!, other };
		});
		expect(session).toEqual(alone);
		expect([preview.status.phase, guessed(preview)]).toEqual(['asking', other.title]);
	});

	it('tells each of two runs at once what a failing service did while it ran', async () => {
		const [first, second] = await played((platform) => {
			// Refuse optional column discovery while preserving the question.
			const failing: Platform = {
				...platform,
				fetch: (input, init) => {
					return request(input, init).query?.includes('SELECT ?p ?type') ? Promise.resolve(new Response(null, { status: 500 })) : platform.fetch(input, init);
				}
			};
			const session = engine(failing);
			return Promise.all([viewsOf(session.run([io, europa])), viewsOf(session.run([io, europa]))]);
		});
		const said = (views: View[]) => views.flatMap((view) => view.status.slow ?? []);
		expect(said(first).length).toBeGreaterThan(0);
		expect(said(second)).toEqual(said(first));
		expect(first.at(-1)!.status.phase).toBe('asking');
	});

	/** Wikidata's query services behind three switches: while `down`, each of them refuses every query, while `flaky`,
	 *  about every third query, picked by its text so that the same ones are refused however the requests fall, and
	 *  while `only` is set, the queries that hold that text. */
	function switched(platform: Platform) {
		const services: {
			down: boolean; flaky: boolean; only: string | null; refused: string[];
			pauses: { ms: number; end: () => Promise<void> }[];
		} = { down: false, flaky: false, only: null, refused: [], pauses: [] };
		const third = (query: string) => [...query].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 3 === 1;
		let onTheirWay = 0;
		const fetch: Platform['fetch'] = (input, init) => {
			const query = init?.body instanceof URLSearchParams ? (init.body.get('query') ?? '') : '';
			if (String(input) !== SPARQL || !(services.down || (services.flaky && third(String(new URLSearchParams({ query })))) || (services.only !== null && query.includes(services.only)))) {
				onTheirWay++;
				return platform.fetch(input, init).finally(() => onTheirWay--);
			}
			services.refused.push(`${String(input)} ${String(init?.body)}`);
			return Promise.resolve(new Response(null, { status: 500 }));
		};
		/** Settles when the engine has gone two turns with no request on its way: what it read behind a run has arrived. */
		const idle = async () => {
			for (let still = 0; still < 2; still = onTheirWay ? 0 : still + 1) await new Promise((resolve) => setImmediate(resolve));
		};
		// On recorded answers a wait lasts until the test ends it, so the test says how much time has passed. While
		// recording it lasts as long as it was asked to, because a live service may have asked for it.
		const wait: Platform['wait'] = (ms) => {
			let end = () => {};
			const over = RECORDING ? platform.wait(ms) : new Promise<void>((resolve) => { end = resolve; });
			services.pauses.push({ ms, end: () => { end(); return over; } });
			return over;
		};
		return { services, session: engine({ ...platform, fetch, wait }), idle };
	}
	const quiet = (view: View): View => ({ ...view, status: { ...view.status, slow: undefined } });
	const last = async (run: AsyncIterable<View>) => (await viewsOf(run)).at(-1)!;

	it.each(['initial load', 'refresh'])('ends both observers after a rejected %s and lets them rejoin', async (stage) => {
		const unhandled: unknown[] = [];
		const record = (reason: unknown) => unhandled.push(reason);
		process.on('unhandledRejection', record);
		try {
			await played(async (platform) => {
				const commands = [io, europa];
				let broken = false;
				const { session, services, idle } = switched({ ...platform, beforeQuery: async () => {
					if (broken) throw new Error('pacer failed');
					await platform.beforeQuery?.();
				} });
				if (stage === 'refresh') {
					services.only = 'ps:P4224';
					const first = await last(session.run(commands));
					expect(first.status.gaps).toEqual(['rules']);
					await idle();
					services.only = null;
				}
				broken = true;
				const stop = new AbortController();
				const observe = () => last(session.run(commands, stop.signal, stage === 'refresh'));
				const readers = Promise.all([observe(), observe()]);
				// The faulty pacer rejects without I/O. Detach hung observers after the microtasks drain.
				await idle();
				expect.soft(getEventListeners(stop.signal, 'abort')).toHaveLength(0);
				stop.abort();
				for (const view of await readers) {
					expect(view.status.phase).toBe('error');
					expect(view.status.partial).toBeUndefined();
				}
				if (stage === 'refresh') {
					const kept = await last(session.run(commands));
					expect(guessed(kept)).toBe('Galilean moons');
					expect(kept.status.gaps).toEqual(['rules']);
				}
				broken = false;
				const fresh = await last(session.run(commands, undefined, stage === 'refresh'));
				expect(guessed(fresh)).toBe('Galilean moons');
				expect(fresh.status.partial).toBeUndefined();
				await idle();
			});
		} finally {
			process.off('unhandledRejection', record);
			expect.soft(unhandled).toEqual([]);
		}
	});

	it.each([false, true])('keeps a category through a statement outage, confirmation and export (recovery: %s)', async (recover) => {
		await played(async (platform) => {
			const { services, session, idle } = switched(platform);
			services.only = '?x ?p ?v . FILTER(STRSTARTS';
			const commands: Command[] = [io, europa];
			const first = await last(session.run(commands));
			expect(services.refused.length).toBeGreaterThan(0);
			expect(first.status.partial).toBe('list');
			expect(first.guess).toMatch(/^cat:/);
			commands.push({ _tag: 'answer', thing: 'Q194', value: 'no' }); // Rings of Saturn
			const answered = await last(session.run(commands));
			expect(answered.status.partial).toBe('list');
			const category = 'cat:Category:Galilean moons';
			expect(answered.lists.map((list) => list.key)).toContain(category);
			commands.push({ _tag: 'pick', list: category });
			const confirmed = await last(session.run(commands));
			expect(accepted(confirmed)).toBe(true);
			expect(confirmed.guess).toBe(category);
			expect(confirmed.query?.url).toBe(`https://query-next.wikidata.org/#${encodeURIComponent(confirmed.query!.sparql)}`);
			expect(confirmed.table.rows.map((row) => row.id).sort()).toEqual(['Q3123', 'Q3134', 'Q3143', 'Q3169']);
			expect(confirmed.status.partial).toBe('list');
			await idle();
			const failures = services.refused.length;
			if (recover) services.only = null;
			const retried = await last(session.run(commands, undefined, true));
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
		});
	});

	it('asks for confirmation again if the saved pick no longer resolves', async () => {
		await played(async (platform) => {
			const session = engine(platform);
			const first = await last(session.run([io, europa]));
			if (first.question?._tag !== 'thing') throw new Error('Expected a moon question');
			const commands: Command[] = [io, europa, { _tag: 'answer', thing: first.question.thing.id, value: 'no' }];
			const proposed = await last(session.run(commands));
			expect(proposed.question?._tag).toBe('closing');
			const restored = await last(session.run([...commands, { _tag: 'pick', list: 'cat:Category:Removed' }]));
			expect(accepted(restored)).toBe(false);
			expect(restored.question).toMatchObject({ _tag: 'closing', list: proposed.guess, text: expect.stringContaining('couldn’t find') });
			expect(restored.change).toBeNull();
			const confirmed = await last(session.run([...commands, { _tag: 'pick', list: proposed.guess! }]));
			expect(accepted(confirmed)).toBe(true);
			expect(confirmed.guess).toBe(proposed.guess);
		});
	});

	it.each([
		['a column it was asked to add', [io, europa, { _tag: 'column', property: 'P61' }]],
		['details typed beside the names', [{ ...io, cells: ['1610'] }, { ...europa, cells: ['1610'] }]],
		['a thing it had not read about', [io, europa, { _tag: 'answer', thing: 'Q7547', value: 'yes' }]]
	] satisfies [string, Command[]][])('shows %s as if the query services had never been down, once they are back', async (_, commands) => {
		const [healthy, during, after] = await played(async (platform) => {
			const untouched = engine(platform);
			await viewsOf(untouched.run([io, europa]));
			const healthy = await last(untouched.run(commands));
			const { services, session } = switched(platform);
			await viewsOf(session.run([io, europa]));
			services.down = true;
			const during = await last(session.run(commands));
			services.down = false;
			return [healthy, during, await last(session.run(commands))];
		});
		expect(quiet(during)).not.toEqual(quiet(healthy));
		expect(quiet(after)).toEqual(quiet(healthy));
	});

	it('shows a first table as if the query services had never been down, when they went down as it began to ask', async () => {
		const { healthy, during, after, refused } = await played(async (platform) => {
			const healthy = await last(engine(platform).run([io, europa]));
			const { services, session } = switched(platform);
			let during: View | undefined;
			for await (const view of session.run([io, europa])) services.down = (during = view).status.phase !== 'reading';
			services.down = false;
			return { healthy, during: during!, after: await last(session.run([io, europa])), refused: services.refused };
		});
		// What a service refused, the run does not ask it again; the next run does.
		expect(refused.length).toBeGreaterThan(0);
		expect(new Set(refused).size).toBe(refused.length);
		expect(quiet(during)).not.toEqual(quiet(healthy));
		expect(quiet(after)).toEqual(quiet(healthy));
	});

	it('shows a first View without asking again for a name it was just refused, and asks for it after that View', async () => {
		const [before, atFirstView, atLastView] = await played(async (platform) => {
			const { services, session } = switched(platform);
			// Distance from Earth: a property the first run had no reason to read the name of.
			const withColumn: Command[] = [io, europa, { _tag: 'column', property: 'P2583' }];
			await viewsOf(session.run([io, europa]));
			services.down = true;
			await viewsOf(session.run(withColumn));
			const before = services.refused.length;
			const counts: number[] = [];
			for await (const _ of session.run(withColumn)) counts.push(services.refused.length);
			return [before, counts[0]!, counts.at(-1)!];
		});
		expect(before).toBeGreaterThan(0);
		expect(atFirstView).toBe(before);
		expect(atLastView).toBeGreaterThan(before);
	});

	it('reads a list again behind the next run when part of its first read was refused, and then goes on as if nothing had been', async () => {
		const { healthy, during, next, after } = await played(async (platform) => {
			// A No to what the engine asks first, as a session with no outage hears it.
			const untouched = engine(platform);
			const first = await last(untouched.run([io, europa]));
			if (first.question?._tag !== 'thing') throw new Error('the engine asked about no thing');
			const answered: Command[] = [io, europa, { _tag: 'answer', thing: first.question.thing.id, value: 'no' }];
			const healthy = await last(untouched.run(answered));

			const { services, session, idle } = switched(platform);
			services.flaky = true;
			const during = await last(session.run([io, europa]));
			services.flaky = false;
			const next = await viewsOf(session.run([io, europa]));
			await idle();
			return { healthy, during, next, after: await last(session.run(answered)) };
		});
		expect(during.status.phase).not.toBe('error');
		expect(during.status.partial).toBe('list');
		expect(next.at(-1)?.status.partial).toBe('list');
		expect(after.status.partial).toBeUndefined();
		expect(next[0]!.status.phase).not.toBe('reading');
		expect(quiet(after)).toEqual(quiet(healthy));
	});

	it('lets an explicit retry repair the displayed list during backoff, even after the old timer fires', async () => {
		await played(async (platform) => {
			const { services, session, idle } = switched(platform);
			services.flaky = true;
			const commands = [io, europa];
			expect((await last(session.run(commands))).status.partial).toBe('list');
			await last(session.run(commands));
			await idle();
			services.flaky = false;
			const repaired = await last(session.run(commands, undefined, true));
			expect(repaired.guess).toBeTruthy();
			expect(repaired.status.partial).toBeUndefined();
			await services.pauses[0]!.end();
			expect((await last(session.run(commands))).status.partial).toBeUndefined();
		});
	});

	it('leaves a list alone for a while after a read that did no better, and for twice as long after the next', async () => {
		const [refusedIn, pauses] = await played(async (platform) => {
			const { services, session, idle } = switched(platform);
			services.flaky = true;
			const refusedIn: number[] = [];
			const run = async () => {
				const before = services.refused.length;
				await viewsOf(session.run([io, europa]));
				await idle();
				refusedIn.push(services.refused.length - before);
			};
			await run();
			await run();
			await run();
			await services.pauses[0]!.end();
			await run();
			await run();
			return [refusedIn, services.pauses.map((pause) => pause.ms)];
		});
		// The second run and the fourth start a read of the list, so the services refuse more in them than in the runs after them.
		expect(refusedIn[2]).toBeLessThan(refusedIn[1]!);
		expect(refusedIn.slice(3)).toEqual(refusedIn.slice(1, 3));
		expect(pauses).toEqual([pauses[0], 2 * pauses[0]!]);
	});

	it.each([
		['the names and titles of the named things', 'SAMPLE(?en) AS ?english'],
		['which things have the shared facts', 'VALUES ?p {'],
		['the lists that Wikipedia keeps', 'ps:P4224'],
		['how many things have each fact', 'COUNT(*) AS ?n']
	])('shows a list as if nothing had been refused, once the services answer again for %s', async (_, only) => {
		const [healthy, after] = await played(async (platform) => {
			const healthy = await last(engine(platform).run([io, europa]));
			const { services, session, idle } = switched(platform);
			services.only = only;
			await viewsOf(session.run([io, europa]));
			services.only = null;
			await viewsOf(session.run([io, europa]));
			await idle();
			return [healthy, await last(session.run([io, europa]))];
		});
		expect(quiet(after)).toEqual(quiet(healthy));
	});

	/** How many queries the services refuse in a first run and in the run after it, and what that run shows last. */
	const twoRunsRefusing = (only: string) => played(async (platform) => {
		const healthy = await last(engine(platform).run([io, europa]));
		const { services, session, idle } = switched(platform);
		services.only = only;
		const refusedIn: number[] = [];
		let shown = healthy;
		for (let run = 0; run < 2; run++) {
			const before = services.refused.length;
			shown = await last(session.run([io, europa]));
			await idle();
			refusedIn.push(services.refused.length - before);
		}
		return { healthy, shown, refusedIn };
	});

	it('reads a list again when the one query refused was one it can do without', async () => {
		// The lists that Wikipedia keeps: a query that is allowed to run out of time.
		const { refusedIn, shown } = await twoRunsRefusing('ps:P4224');
		expect(shown.status.partial).toBe('list');
		expect(refusedIn[0]).toBeGreaterThan(0);
		expect(refusedIn[1]).toBeGreaterThan(0);
	});

	it('does not read a list again when what was refused was then answered asked another way', async () => {
		// The members of several lists in one query. Refused, the engine asks for each list's members alone.
		const { healthy, shown, refusedIn } = await twoRunsRefusing('SELECT ?f ?x ?n WHERE');
		expect(refusedIn[0]).toBeGreaterThan(0);
		expect(refusedIn[1]).toBe(0);
		expect(shown.status.partial).toBeUndefined();
		expect(quiet(shown)).toEqual(quiet(healthy));
	});

	it('reads two things again after the query services were down for the whole of a first try', async () => {
		const [healthy, during, after] = await played(async (platform) => {
			const healthy = await last(engine(platform).run([io, europa]));
			const { services, session } = switched(platform);
			services.down = true;
			const during = await last(session.run([io, europa]));
			services.down = false;
			return [healthy, during, await last(session.run([io, europa]))];
		});
		expect(during.status.phase).toBe('error');
		expect(quiet(after)).toEqual(quiet(healthy));
	});

	it('ends a run at its next step once it is stopped, wherever that is', async () => {
		const [whole, stopped] = await played(async (platform) => {
			const whole = await viewsOf(engine(platform).run([io, europa]));
			const stopped: View[][] = [];
			for (const at of whole.keys()) {
				const control = new AbortController();
				const views: View[] = [];
				for await (const view of engine(platform).run([io, europa], control.signal)) if (views.push(view) === at + 1) control.abort();
				stopped.push(views);
			}
			return [whole, stopped];
		});
		expect(whole.length).toBeGreaterThan(2);
		expect(stopped).toEqual(whole.map((_, at) => whole.slice(0, at + 1)));
	});
});
