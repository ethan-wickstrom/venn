import * as Effect from 'effect/Effect';
import { describe, expect, it } from 'vitest';
import { decodeSession, encodeSession } from './address.ts';
import { application } from './application.ts';
import { answerTo, namedIn, pastOf, revised, subjectOf } from './commands.ts';
import { arrowStep, cellsOf, combobox, shown, type Event, type State as Box } from './ui/combobox.ts';
import { mergeRows, showing } from './page/showing.ts';
import type { Command, Phase, Question, View } from './contract.ts';
import type { Fact } from './engine/facts.ts';
import { fold } from './engine/fold.ts';
import { createClient, observe } from './engine/testing.ts';
import { TooSlow, type Platform } from './engine/net.ts';
import { createReader } from './engine/wikidata.ts';
import { SPARQL } from './engine/wdqs.ts';
import { tableText, toCsv, toTsv } from './export.ts';
import { scenes, sceneView } from './fixtures/scenes.ts';
import { createSession, viewOf } from './fixtures/session.ts';
import type { EngineSession as Session } from './engine/index.ts';
import { announcement, consequence, coverage, display, inTen, nameHead, phrase } from './words.ts';

const every: Command[] = [
	{ _tag: 'name', id: 'Q103569', cells: ['Ridley Scott; a: b', '1979'] },
	{ _tag: 'name', id: 'Q184843' },
	{ _tag: 'unname', id: 'Q184843' },
	{ _tag: 'answer', thing: 'Q128518', value: 'unsure' },
	{ _tag: 'rule', list: 'director: Ridley Scott|film', value: 'no' },
	{ _tag: 'pick', list: 'member of: G20|sovereign state' },
	{ _tag: 'missing', id: 'Q1' },
	{ _tag: 'drop', id: 'Q2' },
	{ _tag: 'column', property: 'P57' },
	{ _tag: 'uncolumn', property: 'P57' }
];

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const view = (note: string): View => ({ ...sceneView(scenes.empty!), status: { phase: 'asking', note } });

describe('the address', () => {
	it('restores every kind of command and every label', () => {
		const session = { commands: every, labels: { Q128518: 'Thelma & Louise; part: 2', 'a|b: c': 'Films, by "Scott"' } };
		expect(decodeSession(encodeSession(session))).toEqual(session);
	});
	it('refuses text that is not a session', () => {
		expect(decodeSession('s=z:Q1')).toBeInstanceOf(Error);
		expect(decodeSession('s=a:Gladiator:y')).toBeInstanceOf(Error);
		expect(decodeSession('s=n:%E0%A4%A')).toBeInstanceOf(Error);
	});
});

describe('the commands', () => {
	const alien: Command = { _tag: 'name', id: 'Q103569' };
	const blade: Command = { _tag: 'name', id: 'Q184843' };
	it('name things in the order they were first named, and a thing named again after it was taken back comes last', () => {
		expect(namedIn([alien, blade, alien])).toEqual(['Q103569', 'Q184843']);
		expect(namedIn([alien, blade, { _tag: 'unname', id: 'Q103569' }, { _tag: 'unname', id: 'Q1' }, alien])).toEqual(['Q184843', 'Q103569']);
	});
	it('name the same things wherever the other commands sit', () => {
		const others = every.filter((command) => command._tag !== 'name' && command._tag !== 'unname');
		for (let at = 0; at < 2; at++) expect(namedIn([alien, blade].flatMap((command, index) => (index === at ? [...others, command] : [command])))).toEqual(['Q103569', 'Q184843']);
	});
	it('keep a label in the address for every thing and list a command is about', () => {
		const labels = Object.fromEntries(every.flatMap((command) => (subjectOf(command) === null ? [] : [[subjectOf(command), 'a label']])));
		expect(Object.keys(labels).sort()).toEqual(['Q1', 'Q103569', 'Q128518', 'Q184843', 'Q2', 'director: Ridley Scott|film', 'member of: G20|sovereign state']);
		expect(decodeSession(encodeSession({ commands: every, labels }))).toEqual({ commands: every, labels });
	});
	it('show an answer in the line of past answers under its label, or under its id until the label is known', () => {
		const past = pastOf(every, { Q128518: 'Gladiator' });
		expect(past.map((entry) => `${entry.at} ${entry.command._tag} ${entry.label}`)).toEqual(['3 answer Gladiator', '4 rule that list', '5 pick that list', '6 missing Q1', '7 drop Q2']);
	});
	it('turn an answer into the command for the question it answers', () => {
		const closing: Question = { _tag: 'closing', list: 'a', text: 'Is this your whole list?' };
		expect(answerTo(closing, 'yes')).toEqual({ _tag: 'pick', list: 'a' });
		expect(answerTo(closing, 'no')).toEqual({ _tag: 'rule', list: 'a', value: 'no' });
		expect(answerTo(closing, 'unsure')).toBeNull();
	});
	it('change a past answer in place, take any command back, and refuse to give a value to a command that has none', () => {
		expect(revised(every, 3, 'yes')?.[3]).toEqual({ _tag: 'answer', thing: 'Q128518', value: 'yes' });
		expect(revised(every, 5, null)).toEqual(every.filter((command) => command._tag !== 'pick'));
		expect(revised(every, 5, 'yes')).toBeNull();
		expect(revised(every, 99, null)).toBeNull();
	});
});

describe('the engine’s reading of the commands', () => {
	const alien = 'Q103569';
	it('takes naming a thing as the last word on it, and otherwise the latest answer about a thing', () => {
		const { named, evidence } = fold([
			{ _tag: 'answer', thing: alien, value: 'no' },
			{ _tag: 'name', id: alien },
			{ _tag: 'answer', thing: 'Q1', value: 'yes' },
			{ _tag: 'drop', id: 'Q1' },
			{ _tag: 'missing', id: 'Q2' }
		]);
		expect(named).toEqual([alien]);
		expect([...evidence.answers]).toEqual([['Q1', { value: 'no', how: 'drop' }], ['Q2', { value: 'yes', how: 'missing' }]]);
	});
	it('keeps "This is my list" until the person says that list is not theirs', () => {
		const pick: Command = { _tag: 'pick', list: 'a' };
		const picked = (...after: Command[]) => fold([pick, ...after]).evidence.picked;
		expect(picked()).toBe('a');
		expect(picked({ _tag: 'rule', list: 'a', value: 'yes' }, { _tag: 'rule', list: 'b', value: 'no' })).toBe('a');
		expect(picked({ _tag: 'rule', list: 'a', value: 'no' })).toBeNull();
		expect(picked({ _tag: 'rule', list: 'a', value: 'unsure' })).toBeNull();
		expect(picked({ _tag: 'rule', list: 'a', value: 'no' }, pick)).toBe('a');
	});
	it('forgets the details of a thing that is taken back, and counts a column once', () => {
		const folded = fold([
			{ _tag: 'name', id: alien, cells: ['1979'] },
			{ _tag: 'unname', id: alien },
			{ _tag: 'name', id: alien },
			{ _tag: 'column', property: 'P57' },
			{ _tag: 'column', property: 'P57' },
			{ _tag: 'column', property: 'P577' },
			{ _tag: 'uncolumn', property: 'P57' },
			{ _tag: 'uncolumn', property: 'P1' }
		]);
		expect([...folded.cellsOf]).toEqual([]);
		expect(folded.columns).toEqual(['P577']);
	});
});

describe('the engine’s requests', () => {
	const rows = { results: { bindings: [{ n: { type: 'literal', value: '39' } }] } };
	type Reply = { status: number; retryAfter?: string; json?: unknown } | Error;
	function scripted(reply: (url: string, nth: number, query: string) => Reply) {
		const asked: string[] = [];
		const waited: number[] = [];
		const platform: Platform = {
			fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				asked.push(url);
				const answer = reply(url, asked.length - 1, init?.body instanceof URLSearchParams ? (init.body.get('query') ?? '') : '');
				if (answer instanceof Error) throw answer;
				return { ok: answer.status === 200, status: answer.status, headers: new Headers(answer.retryAfter ? { 'retry-after': answer.retryAfter } : {}), json: async () => answer.json };
			}) as typeof fetch,
			wait: async (ms) => void waited.push(ms)
		};
		return { platform, asked, waited };
	}

	it('waits as long as a busy service asks, then asks it again', async () => {
		const { platform, asked, waited } = scripted((_, nth) => (nth === 0 ? { status: 429, retryAfter: '2' } : { status: 200, json: rows }));
		expect(await createClient(platform).sparql('SELECT ?n {}', ['n'])).toEqual([{ n: { type: 'literal', value: '39' } }]);
		expect(waited).toEqual([2000]);
		expect(asked).toEqual([SPARQL, SPARQL]);
	});
	it.each([
		{ status: 429, delay: 5000 },
		{ status: 503, retryAfter: 'invalid', delay: 5000 },
		{ status: 200, json: { error: { code: 'maxlag' } }, delay: 5000 },
		{ status: 200, json: { error: { code: 'ratelimited' } }, retryAfter: '17', delay: 17000 }
	])('resumes search and reads after a shared host pause: %o', async (reply) => {
		const { platform, asked } = scripted((_, n) => n ? { status: 200, json: {} } : reply);
		const resume = Promise.withResolvers<void>();
		const waits: number[] = [];
		const client = createClient({ ...platform, wait: (ms) => { waits.push(ms); return resume.promise; } });
		const url = 'https://www.wikidata.org/w/api.php';
		expect(await client.api({ search: 'Io' }, () => true)).toBeInstanceOf(Error);
		expect(await client.get(url, () => true)).toBeInstanceOf(Error);
		expect(await client.search(url, () => true)).toBeInstanceOf(Error);
		expect(await client.search('https://en.wikipedia.org/w/api.php', () => true)).toBe(true);
		expect(asked).toHaveLength(2);
		expect(waits).toEqual([reply.delay]);
		resume.resolve();
		await new Promise<void>((done) => setImmediate(done));
		expect(await client.get(url, () => true)).toBe(true);
		expect(await client.search(url, () => true)).toBe(true);
		expect(asked).toHaveLength(4);
	});
	it('keeps the label without exposing uncredited thumbnails or decoding malformed file URLs', async () => {
		const page = { index: 1, title: 'Io', pageprops: { wikibase_item: 'Q3123' }, thumbnail: { source: 'https://example.org/io.jpg' } };
		const binding = { x: { type: 'uri', value: 'http://www.wikidata.org/entity/Q3123' }, english: { type: 'literal', value: 'Io' }, picture: { type: 'uri', value: 'https://example.org/%zz' } };
		const { platform } = scripted((url, _, query) => ({ status: 200, json: query
			? { results: { bindings: [binding] } }
			: url.includes('wikipedia.org') ? { query: { pages: [page] } } : { search: [] } }));
		const reader = createReader(createClient(platform).client);
		expect(await observe(reader.searchNames('Io'))).toEqual([{ id: 'Q3123', label: 'Io', description: '' }]);
		const look = (await observe(reader.looks(['Q3123']))).get('Q3123');
		expect(look?.label).toBe('Io');
		expect(look).not.toHaveProperty('image');
	});
	it('honors maxlag in an HTTP success and retries only once', async () => {
		const { platform, waited, asked } = scripted(() => ({ status: 200, json: { error: { code: 'maxlag' } } }));
		const client = createClient(platform);
		expect(await client.get('https://www.wikidata.org/w/api.php', () => [])).toBeInstanceOf(Error);
		expect(asked).toHaveLength(2);
		expect(waited).toEqual([5000, 5000]);
	});
	it('pauses the whole rate-limited host without blocking unrelated reads', async () => {
		const { platform, asked } = scripted((_, n) => n ? { status: 200, json: rows } : { status: 429, retryAfter: '60' });
		const resume = Promise.withResolvers<void>();
		const client = createClient({ ...platform, wait: () => resume.promise });
		await client.sparql('first', []);
		await client.sparql('second', []);
		const other = 'https://en.wikipedia.org/w/api.php';
		expect(await client.get(other, () => true)).toBe(true);
		expect(asked).toEqual([SPARQL, other]);
		resume.resolve();
	});
	it('reports a refused query without switching graphs', async () => {
		const said: string[] = [];
		const { platform, asked } = scripted((url) => (url === SPARQL ? { status: 500 } : { status: 200, json: rows }));
		const client = createClient(platform, { onSlow: (text) => said.push(text) });
		expect(await client.sparql('SELECT ?n {}', ['n'])).toBeInstanceOf(Error);
		expect(asked).toEqual([SPARQL]);
		expect(said.at(-1)).toContain('One lookup failed');
	});
	it.each([true, false])('stops on timeout but allows a later retry (optional: %s)', async (optional) => {
		const late = Object.assign(new Error('late'), { name: 'TimeoutError' });
		const { platform, asked } = scripted((_, nth) => (nth === 0 ? late : { status: 200, json: rows }));
		const client = createClient(platform);
		expect(await client.sparql('SELECT ?n {}', ['n'], 100, optional)).toBeInstanceOf(TooSlow);
		expect(asked).toEqual([SPARQL]);
		expect(await client.sparql('SELECT ?n {}', ['n'], 100, optional)).toEqual([{ n: { type: 'literal', value: '39' } }]);
		expect(asked).toEqual([SPARQL, SPARQL]);
	});
	it('gives a thing with no value no cells, and leaves out the things whose cells it could not read', async () => {
		// 401 things are read in two requests: the first 400 by id are answered, and the last one, Q99, is refused.
		const ids = Array.from({ length: 401 }, (_, at) => `Q${at + 1}`);
		const entity = (id: string) => ({ type: 'uri', value: `http://www.wikidata.org/entity/${id}` });
		const { platform } = scripted((_, nth) => (nth === 0 ? { status: 200, json: { results: { bindings: [{ x: entity('Q1'), v: entity('Q5') }] } } } : { status: 500 }));
		const cells = await observe(createReader(createClient(platform).client).fill(ids, { shape: 'out', key: ['P31'] }));
		expect([cells.get('Q1')?.map((cell) => cell.value), cells.get('Q2'), cells.has('Q99'), cells.size]).toEqual([['Q5'], [], false, 400]);
	});
	it('says which sets of members it could not read, and nothing of a set it read at the second try', async () => {
		// The query for both sets at once is refused. Asked for alone, the first set is answered and the second is refused again.
		const part = (whole: string): Fact => ({ kind: 'item', p: 'P361', t: 'P279', v: whole });
		const { platform } = scripted((_, __, query) => (query.includes('BIND(') || query.includes('wd:Q2 ') ? { status: 500 } : { status: 200, json: { results: { bindings: [{ x: { type: 'uri', value: 'http://www.wikidata.org/entity/Q7' } }] } } }));
		const { got, gaps } = await observe(createReader(createClient(platform).client).membersMany([[part('Q1')], [part('Q2')]], 10));
		expect([got.members, gaps]).toEqual([[['Q7'], []], [{ what: 'members', of: ['P361/P279*=Q2'] }]]);
	});
	it('says what it could not read of fame, counts, ancestors and categories when every service refuses', async () => {
		const reader = () => createReader(createClient(scripted(() => ({ status: 500 })).platform).client);
		const director: Fact = { kind: 'item', p: 'P57', t: 'P279', v: 'Q56005' };
		expect((await observe(reader().fameOf(['Q1', 'Q2']))).gaps).toEqual([{ what: 'fame', of: ['Q1', 'Q2'] }]);
		expect((await observe(reader().cappedCounts([director], 10, () => true))).gaps).toEqual([{ what: 'counts', of: ['P57/P279*=Q56005'] }]);
		expect((await observe(reader().ancestorsAll(['Q1']))).gaps.map((gap) => [gap.what, gap.of.at(-1)])).toContainEqual(['ancestors', 'Q1']);
		expect((await observe(reader().sharedCategories(['Q1', 'Q2'], 100, new Map([['Q1', 'Io'], ['Q2', 'Europa']])))).gaps).toEqual([{ what: 'categories', of: ['Io', 'Europa'] }]);
	});
	it('keeps unlinked articles separate from matched identities and transport failures', async () => {
		const pages = ['Io', 'Europa'].map((title, i) => ({ title, categories: [{ title: 'Category:Galilean moons' }], pageprops: { wikibase_item: `Q${i + 1}` } }));
		const { platform } = scripted((url) => ({ status: 200, json: { query: { pages: url.includes('categorymembers')
			? [...pages, { title: 'Galilean moons' }, { title: 'Unlinked' }, { title: 'Alias', pageprops: { wikibase_item: 'Q1' } }] : pages } } }));
		const reader = createReader(createClient(platform).client);
		expect(await observe(reader.sharedCategories(['Q1', 'Q2'], 100, new Map([['Q1', 'Io'], ['Q2', 'Europa']])))).toMatchObject({
			got: [{ members: ['Q1', 'Q2'], unmatched: 1 }], gaps: []
		});
	});
	it('says which category it could not read the members of', async () => {
		const inMoons = (title: string) => ({ title, categories: [{ title: 'Category:Galilean moons' }] });
		const { platform } = scripted((url) => (url.includes('categorymembers') ? { status: 500 } : { status: 200, json: { query: { pages: [inMoons('Io'), inMoons('Europa')] } } }));
		const read = createReader(createClient(platform).client);
		expect(await observe(read.sharedCategories(['Q3123', 'Q3143'], 100, new Map([['Q3123', 'Io'], ['Q3143', 'Europa']])))).toEqual({ got: [], gaps: [{ what: 'categories', of: ['Category:Galilean moons'] }] });
	});
	it('reports the missing rules whether the service timed out or refused the query', async () => {
		const late = Object.assign(new Error('late'), { name: 'TimeoutError' });
		const rulesWhen = async (reply: Reply) => observe(createReader(createClient(scripted(() => reply).platform).client).keptLists([{ p: 'P57', v: 'Q56005' }]));
		for (const reply of [late, { status: 500 }])
			expect(await rulesWhen(reply)).toEqual({ got: [], gaps: [{ what: 'rules', of: ['P57=Q56005'] }] });
	});
	it('counts the properties things have, without the ones that describe Wikidata’s record of them', async () => {
		// Topic has template (P1424) is about the record. Mass (P2067) is about the thing.
		const count = (property: string, n: number) => ({ p: { type: 'uri', value: `http://www.wikidata.org/entity/${property}` }, type: { type: 'uri', value: 'http://wikiba.se/ontology#Quantity' }, n: { type: 'literal', value: String(n) } });
		const { platform } = scripted(() => ({ status: 200, json: { results: { bindings: [count('P1424', 4), count('P2067', 3)] } } }));
		expect(await observe(createReader(createClient(platform).client).commonProperties(['Q3123', 'Q3143', 'Q3169', 'Q3134']))).toEqual([{ p: 'P2067', n: 3, kind: 'amount' }]);
	});
});

describe('the page program', () => {
	function open(session: Session) {
		const { program, connection } = application(Effect.succeed(session));
		const ended = observe(program);
		return { ...connection, async stop() { connection.close(); await ended; } };
	}

	it('delivers reading immediately, marks only the last view final and gives previews just that view', async () => {
		const reading: View = { ...view('Reading'), status: { phase: 'reading', note: 'Reading' } };
		const seen: string[] = [];
		const final = Promise.withResolvers<void>();
		const preview = Promise.withResolvers<string>();
		const app = open({ search: () => Effect.succeed([]), run: (_, retry, emit) => Effect.gen(function*() {
			yield* emit(reading);
			if (retry) expect(seen).toEqual(['Reading false']);
			yield* emit(view('First'));
			yield* emit(view('Last'));
		}) });
		try {
			app.session([], (shown, done) => {
				seen.push(`${shown.status.note} ${done}`);
				if (done) final.resolve();
			}, final.reject, true);
			app.preview([], shown => preview.resolve(shown.status.note));
			await final.promise;
			expect(await preview.promise).toBe('Last');
			expect(seen).toEqual(['Reading false', 'First false', 'Last true']);
		} finally { await app.stop(); }
	});

	it('keeps search independent when a session is replaced and a preview is cancelled', async () => {
		const app = open(createSession({ pace: 0 }));
		const seen: string[] = [];
		const final = Promise.withResolvers<void>();
		const search = Promise.withResolvers<unknown>();
		try {
			app.session([], () => seen.push('stale'), final.reject);
			app.preview([], () => seen.push('preview'));
			app.search('Ali', ['Q184843'], items => search.resolve(items[0]), search.reject);
			app.session(scenes.asking.commands, (shown, done) => {
				if (done) { seen.push(shown.status.phase); final.resolve(); }
			}, final.reject);
			app.cancel('preview');
			await final.promise;
			expect(await search.promise).toMatchObject({ label: 'Alien', shared: ['directed by Ridley Scott', 'made in the United States'] });
			expect(seen).toEqual(['asking']);
		} finally { await app.stop(); }
	});

	it.each(['cancel', 'replace', 'close'])('interrupts an active request on %s and ignores late completion', async action => {
		const started = Promise.withResolvers<AbortSignal>();
		const gate = Promise.withResolvers<void>();
		const seen: string[] = [];
		const app = open({ search: () => Effect.succeed([]), run: (_, retry, emit) => Effect.gen(function*() {
			if (!retry) yield* Effect.promise(signal => { started.resolve(signal); return gate.promise; });
			yield* emit(view(retry ? 'replacement' : 'stale'));
		}) });
		const receive = (shown: View) => seen.push(shown.status.note);
		app.session([], receive, message => seen.push(message));
		const signal = await started.promise;
		if (action === 'close') await app.stop();
		else if (action === 'cancel') app.cancel('session');
		else app.session([], receive, message => seen.push(message), true);
		await new Promise<void>(resolve => signal.aborted ? resolve() : signal.addEventListener('abort', () => resolve()));
		gate.resolve();
		await settle();
		await app.stop();
		expect(seen).toEqual(action === 'replace' ? ['replacement'] : []);
	});

	it('reports a defect without losing the next request', async () => {
		const app = open({ search: () => Effect.succeed([]), run: (_, retry, emit) => retry ? emit(view('Ready')) : Effect.die(new Error('No service answered.')) });
		const failure = Promise.withResolvers<string>();
		const ready = Promise.withResolvers<string>();
		try {
			app.session([], failure.reject, failure.resolve);
			expect(await failure.promise).toBe('No service answered.');
			app.session([], shown => ready.resolve(shown.status.note), ready.reject, true);
			expect(await ready.promise).toBe('Ready');
		} finally { await app.stop(); }
	});
});

describe('the fixtures', () => {
	const views = Object.values(scenes).map(sceneView);
	it('cover every phase, question kind, zone and exception in the contract', () => {
		const phases = new Set(views.map((view) => view.status.phase));
		expect([...phases].sort()).toEqual(
			(['asking', 'empty', 'error', 'guessed', 'naming', 'nothing', 'reading'] satisfies Phase[]).sort()
		);
		expect(new Set(views.map((view) => view.question?._tag ?? 'none'))).toEqual(
			new Set(['thing', 'rule', 'closing', 'none'])
		);
		const rows = views.flatMap((view) => view.table.rows);
		expect(new Set(rows.map((row) => row.zone))).toEqual(new Set(['yours', 'sure', 'doubt', 'out']));
		expect(new Set(rows.map((row) => row.exception))).toEqual(new Set([undefined, 'added', 'dropped']));
		expect(views.some((view) => view.status.slow)).toBe(true);
		expect(views.some((view) => view.table.more > 0)).toBe(true);
		expect(views.some((view) => view.query)).toBe(true);
		expect(views.some((view) => view.lists.some((list) => list.source?.size))).toBe(true);
		expect(new Set(rows.map((row) => row.only))).toEqual(new Set([undefined, 'wikidata', 'wikipedia']));
		expect(rows.some((row) => 'image' in row || 'credit' in row)).toBe(false);
		expect(rows.some((row) => row.cells.some((cell) => cell.url?.includes('$')))).toBe(true);
	});
	it('keep every row as wide as the header and sorted by zone', () => {
		const order = { yours: 0, sure: 1, doubt: 2, out: 3 };
		for (const view of views) {
			for (const row of view.table.rows) expect(row.cells.length).toBe(view.table.columns.length - 1);
			const zones = view.table.rows.map((row) => order[row.zone]);
			expect(zones).toEqual([...zones].sort((a, b) => a - b));
		}
	});
	it('turn a typed detail into a column, and say so when no column holds it', () => {
		const labels = (name: string) => sceneView(scenes[name]!).table.columns.map((column) => column.label);
		expect(labels('bare')).toEqual(['Film']);
		expect(labels('stray')).toEqual(['Film', 'Release year']);
		expect(sceneView(scenes.stray!).status.note).toBe('I found no column that holds “Sigourney Weaver” for Alien.');
		expect(sceneView(scenes.bare!).table.offered.map((column) => column.label)).toContain('publication date');
	});
	it('let a row answer: "On my list" makes it sure and "Remove" takes it out', () => {
		const rows = sceneView(scenes.confirmed!).table.rows;
		expect(rows.find((row) => row.id === 'Q192686')?.zone).toBe('sure');
		expect(rows.find((row) => row.id === 'Q18547944')).toMatchObject({ zone: 'out', exception: 'dropped' });
	});
	it('say what an answer changed', () => {
		const view = viewOf(scenes.small!.commands);
		expect(view.change?.text).toBe(
			'No to Gladiator. My guess changed to films directed by Ridley Scott that are in the National Film Registry and 36 rows left the table.'
		);
		expect(view.change?.left.length).toBe(36);
	});
});

describe('the table rows', () => {
	it('keep a ruled-out row in place for one fold and keep rows in doubt in their old order', () => {
		const row = (id: `Q${number}`, zone: 'sure' | 'doubt') => ({ id, label: id, description: '', chance: 0.5, zone, cells: [] });
		const shown = mergeRows([], [row('Q1', 'sure'), row('Q2', 'doubt'), row('Q3', 'doubt'), row('Q4', 'doubt')]);
		const next = mergeRows(shown, [row('Q1', 'sure'), row('Q4', 'sure'), row('Q3', 'doubt'), row('Q2', 'doubt'), row('Q5', 'doubt')]);
		expect(next.map((entry) => entry.id)).toEqual(['Q1', 'Q4', 'Q2', 'Q3', 'Q5']);
		const after = mergeRows(next, [row('Q1', 'sure'), row('Q3', 'doubt')]);
		expect(after.map((entry) => `${entry.id}${entry.leaving ? ' leaving' : ''}`)).toEqual(['Q1', 'Q4 leaving', 'Q2 leaving', 'Q3', 'Q5 leaving']);
	});
});

describe('the words', () => {
	it('never round an uncertain chance to certain', () => {
		expect(inTen(0.996)).toBe('more than 9 in 10');
		expect(inTen(0.004)).toBe('less than 1 in 10');
		expect(inTen(0.82)).toBe('about 8 in 10');
	});
	it('announces known omissions even after confirmation, without presenting model scores as odds', () => {
		const view = sceneView(scenes.picked!);
		const text = announcement({ ...view, status: { ...view.status, limit: { _tag: 'unmatched', articles: 2 } } });
		expect(text).toContain('2 Wikipedia articles');
		expect(text).not.toMatch(/in 10|Your list is/);
	});
	it('keep the capital of a proper adjective or a name inside a sentence', () => {
		expect(phrase('Films directed by Ridley Scott')).toBe('films directed by Ridley Scott');
		expect(phrase('Galilean moons')).toBe('Galilean moons');
		expect(phrase('Roman emperors')).toBe('Roman emperors');
		expect(phrase('G20 members')).toBe('G20 members');
		expect(phrase('Human spaceflights')).toBe('human spaceflights');
	});
	it('capitalize a lowercase name for a chip or a row, and leave a name with capitals alone', () => {
		expect(display('snow leopard')).toBe('Snow leopard');
		expect(display('iPhone')).toBe('iPhone');
		expect(display('Blade Runner')).toBe('Blade Runner');
	});
	it('head the name column with the title\'s head noun in the singular', () => {
		expect(nameHead('Films directed by Ridley Scott', 'Film')).toBe('Film');
		expect(nameHead('Galilean moons', 'Regular moon')).toBe('Moon');
		expect(nameHead('Countries whose currency is the euro', 'Sovereign state')).toBe('Country');
		expect(nameHead('People who won the Nobel Prize in Physics', 'Human')).toBe('Person');
		expect(nameHead('Taxa whose main food source is ungulate', 'Taxon')).toBe('Taxon');
		expect(nameHead(undefined, 'Thing')).toBe('Thing');
	});
	it('say what an answer will do in one short sentence', () => {
		const list = { key: 'a', title: 'Films directed by Ridley Scott', size: 39, loaded: 39, chance: 0.8, inside: [] };
		const same = { guess: 'a', guessTitle: list.title, guessSize: 39, chance: 0.9, rowsIn: 0, rowsOut: 2, done: false };
		expect(consequence(same, list)).toBe('My guess stays the same.');
		expect(consequence({ ...same, guess: 'b', guessTitle: 'Science fiction films by Ridley Scott', guessSize: 6, done: true }, list)).toBe(
			'My guess becomes the 6 science fiction films by Ridley Scott. That would be my last question.'
		);
	});
});

describe('the export', () => {
	it('quotes commas and disarms formulas', () => {
		expect(toCsv(['a', 'b'], [['=1+2";=1+2', 'x, y']])).toBe('a,b\r\n"\'=1+2"";=1+2","x, y"');
	});
	it('gives one line per row with the Wikidata address last', () => {
		const { header, rows } = tableText(sceneView(scenes.small!));
		expect(header).toEqual(['Film', 'Director', 'Release year', 'Group', 'Wikidata item']);
		expect(rows[0]).toEqual(['Alien', 'Ridley Scott', '1979', 'On your list', 'https://www.wikidata.org/wiki/Q103569']);
		expect(tableText(sceneView(scenes.asking!)).rows.map((row) => row[3])).toEqual([
			'On your list',
			'On your list',
			'Sure',
			...Array<string>(36).fill('Maybe')
		]);
		expect(rows.length).toBe(3);
		const linked = tableText(sceneView(scenes.small!), true);
		expect(linked.header).toEqual(['Film', 'Director', 'Director Wikidata link', 'Release year', 'Release year Wikidata link', 'Group', 'Wikidata item']);
		expect(linked.rows[0]![4]).toBe('https://www.wikidata.org/wiki/Q103569#Q103569$05961385-F2BD-439F-BA3A-49E18AE36D65');
		expect(linked.rows[0]![2]).toMatch(/^https:\/\/www\.wikidata\.org\/wiki\/Q103569#/);
	});
	it('reports a limited sample separately from a failed read', () => {
		const view = sceneView(scenes.small!);
		const { rows } = tableText({ ...view, status: { ...view.status, limit: { _tag: 'sample', loaded: 3, total: 90 } } });
		expect(rows[0]?.at(-2)).toBe('Sample: 3/90');
	});
	it('keeps omitted rows, uncertain membership and unmatched articles distinct in one cell', () => {
		const view = sceneView(scenes.small!);
		const { rows } = tableText({ ...view, table: { ...view.table, more: 12 },
			status: { ...view.status, partial: 'membership', limit: { _tag: 'unmatched', articles: 2 } } });
		expect(rows[0]?.at(-2)).toBe('Omitted: 12 rows; Unmatched: 2; I couldn’t check whether every example fits this list.');
	});
	it('drops only the repaired checks from the visible warning and export', () => {
		const view = sceneView(scenes.picked);
		const machine = showing();
		const [running] = machine.step(machine.initial, { _tag: 'asked', ask: scenes.picked.commands });
		const [both] = machine.step(running, { _tag: 'viewed', done: true, view: {
			...view, status: { ...view.status, partial: 'list', gaps: ['categories', 'facts'] }
		} });
		expect(coverage(both.view.status)).toBe('I couldn’t check Wikipedia categories and facts on Wikidata. Some entries may be missing.');
		const [one] = machine.step(both, { _tag: 'repaired', view: {
			...view, status: { ...view.status, partial: 'list', gaps: ['categories'] }
		} });
		expect(coverage(one.view.status)).toBe('I couldn’t check Wikipedia categories. Some entries may be missing.');
		expect(tableText(one.view).rows[0]?.at(-2)).toBe(coverage(one.view.status));
		const [done] = machine.step(one, { _tag: 'repaired', view });
		expect(coverage(done.view.status)).toBe('');
		expect(tableText(done.view).header).not.toContain('List status');
	});
	it.each([false, true])('keeps uncertainty with each exported row (sources: %s)', (links) => {
		const view = sceneView(scenes.asking!);
		const { header, rows } = tableText({ ...view, status: { ...view.status, partial: 'list', gaps: ['categories'] } }, links);
		expect(header.at(-2)).toBe('List status');
		expect(rows.every((r) => r.length === header.length && r.at(-2) === 'I couldn’t check Wikipedia categories. Some entries may be missing.')).toBe(true);
		expect(rows[2]?.at(-3)).toBe('Likely matches');
		for (const encode of [toCsv, toTsv]) expect(encode(header, rows).match(/Wikipedia categories/g)).toHaveLength(rows.length);
	});
});

describe('the combobox', () => {
	const { initial: empty, step } = combobox<string>();
	const play = (events: Event<string>[], from: Box<string> = empty) => events.reduce((box, event) => step(box, event)[0], from);
	const typed = (text: string): Event<string> => ({ _tag: 'typed', text });
	const found = (query: string, ...items: string[]): Event<string> => ({ _tag: 'found', query, items });

	it.each([['ArrowDown', 1], ['ArrowUp', -1]] as const)('leaves %s to the input method during composition', (key, by) => {
		expect(arrowStep({ key, isComposing: true }, true)).toBeNull();
		const ordinary = { key, isComposing: false };
		const withProcessCode = { ...ordinary, keyCode: 229 };
		expect(arrowStep(ordinary, true)).toEqual({ by, cancel: true });
		expect(arrowStep(withProcessCode, true)).toEqual({ by, cancel: true });
		expect(arrowStep(ordinary, false)).toEqual({ by, cancel: false });
	});

	it('searches when the query changes, and not when only the details after the comma do', () => {
		const [box, effects] = step(empty, typed('Alien'));
		expect(effects).toContainEqual({ _tag: 'search', query: 'Alien' });
		expect(step(box, typed(' Alien , 1979'))[1]).toEqual([]);
		expect(step(box, typed('Aliens'))[1]).toContainEqual({ _tag: 'search', query: 'Aliens' });
		expect(step(box, typed(''))[1]).toEqual([{ _tag: 'unsearch' }]);
	});
	it('retries only the current failed query and never offers stale matches', () => {
		const waiting = play([typed('lion'), typed('tiger')]);
		expect(play([{ _tag: 'failed', query: 'lion' }], waiting)).toEqual(waiting);
		const failed = play([{ _tag: 'failed', query: 'tiger' }], waiting);
		expect(step(failed, { _tag: 'retry' })).toEqual([waiting, [{ _tag: 'search', query: 'tiger' }]]);
		const noMatch = play([found('tiger')], waiting);
		for (const box of [empty, waiting, noMatch]) expect(step(box, { _tag: 'retry' })).toEqual([box, []]);
	});
	it('rejects a stale pointer selection and out-of-order replies through rapid edits', () => {
		const waiting = play([typed('Berlin'), found('Berlin', 'Berlin'), typed('P'), typed('Paris'), typed('Tokyo')]);
		expect(step(waiting, { _tag: 'picked', item: 'Berlin' })).toEqual([waiting, []]);
		const empty = play([found('Tokyo'), found('Paris', 'Paris'), found('Berlin', 'Berlin')], waiting);
		expect(shown(empty)).toEqual({ query: 'Tokyo', items: [] });
		expect(step(empty, { _tag: 'picked', item: 'Berlin' })).toEqual([empty, []]);
	});
	it('shows only an answer to the current text', () => {
		const waiting = play([typed('al')]);
		expect(shown(play([found('a', 'Aachen')], waiting))).toBeNull();
		const answered = play([found('al', 'Alien', 'Albania')], waiting);
		expect(shown(answered)).toEqual({ query: 'al', items: ['Alien', 'Albania'] });
		expect(shown(play([typed('alb')], answered))).toBeNull();
		expect(shown(play([typed('')], answered))).toBeNull();
		expect(shown(play([{ _tag: 'blurred' }], answered))).toBeNull();
		expect(shown(play([{ _tag: 'blurred' }, { _tag: 'focused' }], answered))?.query).toBe('al');
	});
	it('moves the mark through the list and around its ends, and asks for the marked thing to be in view', () => {
		for (const items of [['a'], ['a', 'b'], ['a', 'b', 'c', 'd']]) {
			const start = play([typed('x'), found('x', ...items)]);
			const down = Array<Event<string>>(items.length).fill({ _tag: 'stepped', by: 1 });
			expect(down.map((_, count) => play(down.slice(0, count + 1), start).markedAt)).toEqual([...items.keys()].map((at) => (at + 1) % items.length));
			expect(step(start, { _tag: 'stepped', by: -1 })).toEqual([{ ...start, markedAt: items.length - 1 }, [{ _tag: 'reveal', at: items.length - 1 }]]);
			expect(play([{ _tag: 'stepped', by: 1 }, { _tag: 'stepped', by: -1 }], start).markedAt).toBe(0);
		}
	});
	it('picks a thing with the details typed after it, and starts again empty', () => {
		const answered = play([typed('alien, 1979 , , Scott'), found('alien', 'Alien')]);
		const [box, effects] = step(answered, { _tag: 'picked', item: 'Alien' });
		expect(effects).toContainEqual({ _tag: 'pick', item: 'Alien', cells: ['1979', 'Scott'] });
		expect(cellsOf('alien')).toEqual([]);
		expect(box.text).toBe('');
		expect(shown(play([{ _tag: 'stepped', by: 1 }], box))).toBeNull();
		expect(step(box, typed('alien'))[1]).toContainEqual({ _tag: 'search', query: 'alien' });
	});
	it('closes the list on the first Escape, opens it again on ArrowDown, and empties the input on the second Escape', () => {
		const closed = play([typed('al'), found('al', 'Alien'), { _tag: 'dismissed' }]);
		expect([closed.text, shown(closed)]).toEqual(['al', null]);
		expect(shown(play([{ _tag: 'stepped', by: 1 }], closed))?.items).toEqual(['Alien']);
		expect(play([{ _tag: 'dismissed' }], closed).text).toBe('');
	});
	it('always has an answer or one search on its way for the text in the input, and never two, whatever the order of events', () => {
		type World = { box: Box<string>; waiting: string | null; doubled: boolean };
		const send = (world: World, event: Event<string>): World => {
			const [box, effects] = step(world.box, event);
			return effects.reduce<World>(
				(next, effect) => {
					if (effect._tag === 'search') return { ...next, waiting: effect.query, doubled: next.doubled || next.waiting !== null };
					return effect._tag === 'unsearch' ? { ...next, waiting: null } : next;
				},
				{ ...world, box }
			);
		};
		const moves: Record<string, (world: World) => World> = {
			'type a': (world) => send(world, typed('a')),
			'type ab': (world) => send(world, typed('ab')),
			'type a, 1': (world) => send(world, typed('a, 1')),
			'empty the input': (world) => send(world, typed('')),
			Escape: (world) => send(world, { _tag: 'dismissed' }),
			ArrowDown: (world) => send(world, { _tag: 'stepped', by: 1 }),
			'leave and return': (world) => send(send(world, { _tag: 'blurred' }), { _tag: 'focused' }),
			pick: (world) => send(world, { _tag: 'picked', item: 'A' }),
			answer: (world) => (world.waiting === null ? world : { ...send(world, found(world.waiting, 'A')), waiting: null })
		};
		const broken: string[] = [];
		const explore = (world: World, path: string[], depth: number) => {
			const query = world.box.text.split(',')[0]!.trim();
			const unanswered = query !== '' && world.box.answer?.query !== query && world.waiting !== query;
			if (unanswered || world.doubled) broken.push(path.join(', '));
			else if (depth > 0) for (const [name, move] of Object.entries(moves)) explore(move(world), [...path, name], depth - 1);
		};
		explore({ box: empty, waiting: null, doubled: false }, [], 5);
		expect(broken).toEqual([]);
	});
});
