import { it as effect } from '@effect/vitest';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Match from 'effect/Match';
import * as PubSub from 'effect/PubSub';
import * as Queue from 'effect/Queue';
import * as Ref from 'effect/Ref';
import * as S from 'effect/Schema';
import * as HttpClient from 'effect/http/HttpClient';
import * as HttpClientResponse from 'effect/http/HttpClientResponse';
import * as TestClock from 'effect/testing/TestClock';
import { describe, expect, it } from '@effect/vitest';
import { decodeSession, encodeSession } from './address.ts';
import { connect, Connection } from './application.ts';
import * as Tag from './engine/tag.ts';
import { answerTo, namedIn, pastOf, revised, subjectOf } from './commands.ts';
import { arrowStep, cellsOf, combobox, shown, type Event, type State as Box } from './ui/combobox.ts';
import { mergeRows, showing } from './page/showing.ts';
import type { Command, Phase, Question, Suggestion, View } from './contract.ts';
import type { Fact } from './engine/facts.ts';
import { fold } from './engine/fold.ts';
import { Network, TooSlow, Transport } from './engine/net.ts';
import { categories, categoryMembers, entitySearch, selectResults, type Row } from './engine/responses.ts';
import { createReader } from './engine/wikidata.ts';
import { Pacer, SPARQL } from './engine/wdqs.ts';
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
	const select = (...bindings: Row[]) => ({ results: { bindings } }) satisfies typeof selectResults.Encoded;
	const rows = select({ n: { type: 'literal', value: '39' } });
	const entity = (id: string): NonNullable<Row['x']> => ({ type: 'uri', value: `http://www.wikidata.org/entity/${id}` });
	/** How a stand-in service treats one request: it answers, or it never answers. */
	type Reply =
		| { readonly _tag: 'Answer'; readonly status: number; readonly retryAfter?: string | undefined; readonly json?: unknown }
		| { readonly _tag: 'Silent' };
	const answer = (status: number, rest: { retryAfter?: string | undefined; json?: unknown } = {}): Reply => ({ _tag: 'Answer', status, ...rest });
	const silent: Reply = { _tag: 'Silent' };

	/** What the stand-in services were asked, in order, and each request once it is answered or left unanswered. */
	class Wire extends Context.Service<Wire, { readonly asked: Ref.Ref<readonly string[]>; readonly handled: Queue.Queue<string> }>()('venn/test/Wire') {}
	const asked = Effect.gen(function*() { return yield* Ref.get((yield* Wire).asked); });
	/** Waits until the stand-ins have handled one more request. */
	const handled = Effect.gen(function*() { return yield* Queue.take((yield* Wire).handled); });

	/** The engine's client, unpaced, talking to stand-ins for WDQS and the MediaWiki APIs that treat the nth request as `reply` says. */
	const serving = (reply: (url: string, nth: number, query: string) => Reply) => {
		const wire = Layer.effect(Wire, Effect.gen(function*() {
			return Wire.of({ asked: yield* Ref.make<readonly string[]>([]), handled: yield* Queue.unbounded<string>() });
		}));
		const services = Layer.effect(HttpClient.HttpClient, Effect.gen(function*() {
			const { asked, handled } = yield* Wire;
			return HttpClient.make((request, url) => Effect.gen(function*() {
				const before = yield* Ref.getAndUpdate(asked, (urls) => [...urls, url.href]);
				const form = request.body._tag === 'Raw' && request.body.body instanceof URLSearchParams ? request.body.body : undefined;
				const given = reply(url.href, before.length, form?.get('query') ?? '');
				return yield* Match.value(given).pipe(Match.tagsExhaustive({
					Answer: ({ status, retryAfter, json }) => Effect.gen(function*() {
						const response = HttpClientResponse.fromWeb(request, new Response(JSON.stringify(json), { status, headers: retryAfter ? { 'retry-after': retryAfter } : {} }));
						// The body is read before the answer is handed over, so the client never waits on it.
						yield* Effect.ignore(response.text);
						yield* Queue.offer(handled, url.href);
						return response;
					}),
					Silent: () => Effect.andThen(Queue.offer(handled, url.href), Effect.never)
				}));
			}));
		}));
		return Network.layer.pipe(Layer.provideMerge(Layer.mergeAll(services, Pacer.layerTest)), Layer.provideMerge(wire));
	};
	const API = 'https://www.wikidata.org/w/api.php';
	const WIKIPEDIA = 'https://en.wikipedia.org/w/api.php';
	const anything = S.Struct({});

	it.effect('waits as long as a busy service asks, then asks it again', () => Effect.gen(function*() {
		const read = yield* Effect.forkChild((yield* Network).sparql('SELECT ?n {}', ['n']));
		yield* handled;
		yield* TestClock.adjust(Duration.millis(1999));
		expect(yield* asked).toEqual([SPARQL]);
		yield* TestClock.adjust(Duration.millis(1));
		expect(yield* Fiber.join(read)).toEqual([{ n: { type: 'literal', value: '39' } }]);
		expect(yield* asked).toEqual([SPARQL, SPARQL]);
	}).pipe(Effect.provide(serving((_, nth) => (nth === 0 ? answer(429, { retryAfter: '2' }) : answer(200, { json: rows }))))));
	it.effect.each([
		{ status: 429, delay: 5000 },
		{ status: 503, retryAfter: 'invalid', delay: 5000 },
		{ status: 200, json: { error: { code: 'maxlag' } }, delay: 5000 },
		{ status: 200, json: { error: { code: 'ratelimited' } }, retryAfter: '17', delay: 17000 }
	])('resumes search and reads after a shared host pause: %o', ({ delay, ...reply }) => Effect.gen(function*() {
		const client = yield* Network;
		expect(yield* Effect.flip(client.api({ search: 'Io' }, anything))).toBeInstanceOf(Error);
		expect(yield* Effect.flip(client.get(API, anything))).toMatchObject({ _tag: 'Paused' });
		expect(yield* Effect.flip(client.search(API, anything))).toMatchObject({ _tag: 'Paused' });
		expect(yield* client.search(WIKIPEDIA, anything)).toEqual({});
		expect(yield* asked).toHaveLength(2);
		yield* TestClock.adjust(Duration.millis(delay - 1));
		expect(yield* Effect.flip(client.get(API, anything))).toMatchObject({ _tag: 'Paused' });
		yield* TestClock.adjust(Duration.millis(1));
		expect(yield* client.get(API, anything)).toEqual({});
		expect(yield* client.search(API, anything)).toEqual({});
		expect(yield* asked).toHaveLength(4);
	}).pipe(Effect.provide(serving((_, n) => (n ? answer(200, { json: {} }) : answer(reply.status, reply))))));
	it.effect('keeps the label without exposing uncredited thumbnails or decoding malformed file URLs', () => Effect.gen(function*() {
		const reader = createReader(yield* Network);
		expect(yield* reader.searchNames('Io')).toEqual([{ id: 'Q3123', label: 'Io', description: '' }]);
		const look = (yield* reader.looks(['Q3123'])).got.get('Q3123');
		expect(look?.label).toBe('Io');
		expect(look).not.toHaveProperty('image');
	}).pipe(Effect.provide(serving((url, _, query) => {
		// The thumbnail and the picture are what a service sends that the reader must not pass on.
		const page = { index: 1, title: 'Io', pageprops: { wikibase_item: 'Q3123' }, thumbnail: { source: 'https://example.org/io.jpg' } };
		const binding = { x: entity('Q3123'), english: { type: 'literal', value: 'Io' }, picture: { type: 'uri', value: 'https://example.org/%zz' } };
		return answer(200, { json: query
			? { results: { bindings: [binding] } }
			: url.includes('wikipedia.org') ? { query: { pages: [page] } } : { search: [] } satisfies typeof entitySearch.Encoded });
	}))));
	it.effect('honors maxlag in an HTTP success and retries only once', () => Effect.gen(function*() {
		const client = yield* Network;
		const read = yield* Effect.forkChild(Effect.flip(client.get(API, S.Unknown)));
		yield* handled;
		yield* TestClock.adjust(Duration.millis(4999));
		expect(yield* asked).toHaveLength(1);
		yield* TestClock.adjust(Duration.millis(1));
		expect(yield* Fiber.join(read)).toMatchObject({ _tag: 'Paused' });
		expect(yield* asked).toHaveLength(2);
		// The second maxlag pauses the host for five seconds more, and nothing asks it a third time until then.
		yield* TestClock.adjust(Duration.millis(4999));
		expect(yield* Effect.flip(client.search(API, S.Unknown))).toMatchObject({ _tag: 'Paused' });
		yield* TestClock.adjust(Duration.millis(1));
		expect(yield* Effect.flip(client.search(API, S.Unknown))).toBeInstanceOf(Error);
		expect(yield* asked).toHaveLength(3);
	}).pipe(Effect.provide(serving(() => answer(200, { json: { error: { code: 'maxlag' } } })))));
	it.effect('pauses the whole rate-limited host without blocking unrelated reads', () => Effect.gen(function*() {
		const client = yield* Network;
		expect(yield* Effect.flip(client.sparql('first', []))).toMatchObject({ _tag: 'Paused' });
		expect(yield* Effect.flip(client.sparql('second', []))).toMatchObject({ _tag: 'Paused' });
		expect(yield* client.get(WIKIPEDIA, S.Unknown)).toEqual(rows);
		expect(yield* asked).toEqual([SPARQL, WIKIPEDIA]);
	}).pipe(Effect.provide(serving((_, n) => (n ? answer(200, { json: rows }) : answer(429, { retryAfter: '60' }))))));
	it.effect('reports a refused query without switching graphs', () => Effect.gen(function*() {
		const client = yield* Network;
		const heard = yield* PubSub.subscribe(client.notices);
		expect(yield* Effect.flip(client.sparql('SELECT ?n {}', ['n']))).toBeInstanceOf(Error);
		expect(yield* asked).toEqual([SPARQL]);
		expect((yield* PubSub.takeAll(heard)).at(-1)?.text).toContain('One lookup failed');
	}).pipe(Effect.provide(serving((url) => (url === SPARQL ? answer(500) : answer(200, { json: rows }))))));
	it.effect.each([true, false])('stops on timeout but allows a later retry (optional: %s)', (optional) => Effect.gen(function*() {
		const read = (yield* Network).sparql('SELECT ?n {}', ['n'], 100, optional);
		const late = yield* Effect.forkChild(Effect.flip(read));
		yield* handled;
		yield* TestClock.adjust(Duration.millis(100));
		expect(yield* Fiber.join(late)).toBeInstanceOf(TooSlow);
		expect(yield* asked).toEqual([SPARQL]);
		expect(yield* read).toEqual([{ n: { type: 'literal', value: '39' } }]);
		expect(yield* asked).toEqual([SPARQL, SPARQL]);
	}).pipe(Effect.provide(serving((_, nth) => (nth === 0 ? silent : answer(200, { json: rows }))))));
	it.effect('gives a thing with no value no cells, and fails the column when it could not read the cells of some things', () => Effect.gen(function*() {
		// 401 things are read in two requests: the first 400 by id are answered, and the last one, Q99, is refused.
		const read = createReader(yield* Network);
		const ids = Array.from({ length: 401 }, (_, at) => `Q${at + 1}`);
		const cells = yield* read.fill(ids.filter((id) => id !== 'Q99'), { shape: 'out', key: ['P31'] });
		expect([cells.get('Q1')?.map((cell) => cell.value), cells.get('Q2'), cells.size]).toEqual([['Q5'], [], 400]);
		expect((yield* Effect.flip(read.fill(ids, { shape: 'out', key: ['P31'] })))._tag).toBe('Transport');
	}).pipe(Effect.provide(serving((_, __, query) => (query.includes('wd:Q99 ') ? answer(500) : answer(200, { json: select({ x: entity('Q1'), v: entity('Q5') }) }))))));
	it.effect('says which sets of members it could not read, and nothing of a set it read at the second try', () => Effect.gen(function*() {
		// The query for both sets at once is refused. Asked for alone, the first set is answered and the second is refused again.
		const part = (whole: string): Fact => ({ kind: 'item', p: 'P361', t: 'P279', v: whole });
		const { got, gaps } = yield* createReader(yield* Network).membersMany([[part('Q1')], [part('Q2')]], 10);
		expect([got.members, gaps]).toEqual([[['Q7'], []], [{ what: 'members', of: ['P361/P279*=Q2'] }]]);
	}).pipe(Effect.provide(serving((_, __, query) => (query.includes('BIND(') || query.includes('wd:Q2 ') ? answer(500) : answer(200, { json: select({ x: entity('Q7') }) }))))));
	it.effect('says what it could not read of fame, counts, ancestors and categories when every service refuses', () => Effect.gen(function*() {
		const reader = createReader(yield* Network);
		const director: Fact = { kind: 'item', p: 'P57', t: 'P279', v: 'Q56005' };
		expect((yield* reader.fameOf(['Q1', 'Q2'])).gaps).toEqual([{ what: 'fame', of: ['Q1', 'Q2'] }]);
		expect((yield* reader.cappedCounts([director], 10, () => true)).gaps).toEqual([{ what: 'counts', of: ['P57/P279*=Q56005'] }]);
		expect((yield* reader.ancestorsAll(['Q1'])).gaps.map((gap) => [gap.what, gap.of.at(-1)])).toContainEqual(['ancestors', 'Q1']);
		expect((yield* reader.sharedCategories(['Q1', 'Q2'], 100, new Map([['Q1', 'Io'], ['Q2', 'Europa']]))).gaps).toEqual([{ what: 'categories', of: ['Io', 'Europa'] }]);
	}).pipe(Effect.provide(serving(() => answer(500)))));
	it.effect('keeps unlinked articles separate from matched identities and transport failures', () => Effect.gen(function*() {
		const reader = createReader(yield* Network);
		expect(yield* reader.sharedCategories(['Q1', 'Q2'], 100, new Map([['Q1', 'Io'], ['Q2', 'Europa']]))).toMatchObject({
			got: [{ members: ['Q1', 'Q2'], unmatched: 1 }], gaps: []
		});
	}).pipe(Effect.provide(serving((url) => {
		const pages = ['Io', 'Europa'].map((title, i) => ({ title, categories: [{ title: 'Category:Galilean moons' }], pageprops: { wikibase_item: `Q${i + 1}` } }));
		return answer(200, { json: url.includes('categorymembers')
			? { query: { pages: [...pages, { title: 'Galilean moons' }, { title: 'Unlinked' }, { title: 'Alias', pageprops: { wikibase_item: 'Q1' } }] } } satisfies typeof categoryMembers.Encoded
			: { query: { pages } } satisfies typeof categories.Encoded });
	}))));
	it.effect('says which category it could not read the members of', () => Effect.gen(function*() {
		const read = createReader(yield* Network);
		expect(yield* read.sharedCategories(['Q3123', 'Q3143'], 100, new Map([['Q3123', 'Io'], ['Q3143', 'Europa']]))).toEqual({ got: [], gaps: [{ what: 'categories', of: ['Category:Galilean moons'] }] });
	}).pipe(Effect.provide(serving((url) => {
		const inMoons = (title: string) => ({ title, categories: [{ title: 'Category:Galilean moons' }] });
		return url.includes('categorymembers') ? answer(500) : answer(200, { json: { query: { pages: [inMoons('Io'), inMoons('Europa')] } } satisfies typeof categories.Encoded });
	}))));
	it.effect('reports the missing rules whether the service timed out or refused the query', () => Effect.gen(function*() {
		const rulesWhen = (reply: Reply) => Effect.gen(function*() {
			const rules = yield* Effect.forkChild(createReader(yield* Network).keptLists([{ p: 'P57', v: 'Q56005' }]));
			yield* handled;
			// The rules query has eight seconds.
			yield* TestClock.adjust(Duration.seconds(8));
			return yield* Fiber.join(rules);
		}).pipe(Effect.provide(serving(() => reply)));
		for (const reply of [silent, answer(500)])
			expect(yield* rulesWhen(reply)).toEqual({ got: [], gaps: [{ what: 'rules', of: ['P57=Q56005'] }] });
	}));
	it.effect('counts the properties things have, without the ones that describe Wikidata’s record of them', () => Effect.gen(function*() {
		expect(yield* createReader(yield* Network).commonProperties(['Q3123', 'Q3143', 'Q3169', 'Q3134'])).toEqual([{ p: 'P2067', n: 3, kind: 'amount' }]);
	}).pipe(Effect.provide(serving(() => {
		// Topic has template (P1424) is about the record. Mass (P2067) is about the thing.
		const count = (property: string, n: number): Row => ({ p: entity(property), type: { type: 'uri', value: 'http://wikiba.se/ontology#Quantity' }, n: { type: 'literal', value: String(n) } });
		return answer(200, { json: select(count('P1424', 4), count('P2067', 3)) });
	}))));
});

describe('the page program', () => {
	/** The page's connection to an engine that loads with `load`. */
	const connected = (load: Effect.Effect<Session>) => connect(Connection.layer.pipe(Layer.provide(Tag.Session.loading(load))));
	/** Starts the program in the test's scope. `stop` closes the connection and waits for the program to end. */
	const open = (session: Session) => Effect.gen(function*() {
		const { program, connection } = connected(Effect.succeed(session));
		const ended = yield* Effect.forkScoped(program);
		return { ...connection, stop: Effect.gen(function*() { connection.close(); yield* Fiber.join(ended); }) };
	});
	const quiet = (run: Session['run']): Session => ({ search: () => Effect.succeed([]), run });

	effect.effect('delivers reading immediately, marks only the last view final and gives previews just that view', () => Effect.gen(function*() {
		const reading: View = { ...view('Reading'), status: { phase: 'reading', note: 'Reading' } };
		const seen: string[] = [];
		const final = yield* Deferred.make<void, string>();
		const preview = yield* Deferred.make<string>();
		const app = yield* open(quiet((_, retry, emit) => Effect.gen(function*() {
			yield* emit(reading);
			if (retry) expect(seen).toEqual(['Reading false']);
			yield* emit(view('First'));
			yield* emit(view('Last'));
		})));
		app.session([], (shown, done) => {
			seen.push(`${shown.status.note} ${done}`);
			if (done) Deferred.doneUnsafe(final, Effect.void);
		}, (message) => Deferred.doneUnsafe(final, Effect.fail(message)), true);
		app.preview([], (shown) => Deferred.doneUnsafe(preview, Effect.succeed(shown.status.note)));
		yield* Deferred.await(final);
		expect(yield* Deferred.await(preview)).toBe('Last');
		expect(seen).toEqual(['Reading false', 'First false', 'Last true']);
		yield* app.stop;
	}));

	effect.effect('keeps search independent when a session is replaced and a preview is cancelled', () => Effect.gen(function*() {
		const app = yield* open(createSession({ pace: 0 }));
		const seen: string[] = [];
		const final = yield* Deferred.make<void, string>();
		const search = yield* Deferred.make<Suggestion | undefined, string>();
		app.session([], () => seen.push('stale'), (message) => Deferred.doneUnsafe(final, Effect.fail(message)));
		app.preview([], () => seen.push('preview'));
		app.search('Ali', ['Q184843'], (items) => Deferred.doneUnsafe(search, Effect.succeed(items[0])), (message) => Deferred.doneUnsafe(search, Effect.fail(message)));
		app.session(scenes.asking.commands, (shown, done) => {
			if (!done) return;
			seen.push(shown.status.phase);
			Deferred.doneUnsafe(final, Effect.void);
		}, (message) => Deferred.doneUnsafe(final, Effect.fail(message)));
		app.cancel('preview');
		yield* Deferred.await(final);
		expect(yield* Deferred.await(search)).toMatchObject({ label: 'Alien', shared: ['directed by Ridley Scott', 'made in the United States'] });
		expect(seen).toEqual(['asking']);
		yield* app.stop;
	}));

	effect.effect.each(['cancel', 'replace', 'close'])('interrupts an active request on %s and ignores late completion', (action) => Effect.gen(function*() {
		const started = yield* Deferred.make<void>();
		const interrupted = yield* Deferred.make<void>();
		const gate = yield* Deferred.make<void>();
		const seen: string[] = [];
		const app = yield* open(quiet((_, retry, emit) => Effect.gen(function*() {
			if (!retry) yield* Deferred.succeed(started, undefined).pipe(
				Effect.andThen(Deferred.await(gate)),
				Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined))
			);
			yield* emit(view(retry ? 'replacement' : 'stale'));
		})));
		const receive = (shown: View) => seen.push(shown.status.note);
		app.session([], receive, (message) => seen.push(message));
		yield* Deferred.await(started);
		if (action === 'close') yield* app.stop;
		else if (action === 'cancel') app.cancel('session');
		else app.session([], receive, (message) => seen.push(message), true);
		yield* Deferred.await(interrupted);
		yield* Deferred.succeed(gate, undefined);
		yield* Effect.yieldNow;
		yield* app.stop;
		expect(seen).toEqual(action === 'replace' ? ['replacement'] : []);
	}));

	effect.effect('stops a request replaced from inside its own callback, even one the engine cannot interrupt, before it calls back again', () => Effect.gen(function*() {
		const seen: string[] = [];
		const done = yield* Deferred.make<void>();
		const app = yield* open(quiet((commands, _, emit) => Effect.uninterruptible(Effect.gen(function*() {
			yield* emit(view(`${commands.length} first`));
			yield* emit(view(`${commands.length} second`));
			yield* emit(view(`${commands.length} last`));
		}))));
		app.session([], (shown) => {
			seen.push(shown.status.note);
			app.session([{ _tag: 'name', id: 'Q1' }], (next, final) => {
				seen.push(next.status.note);
				if (final) Deferred.doneUnsafe(done, Effect.void);
			}, () => {});
		}, () => {});
		yield* Deferred.await(done);
		yield* app.stop;
		expect(seen).toEqual(['0 first', '1 first', '1 second', '1 last']);
	}));

	effect.effect('ends a request closed from inside its own callback before it calls back again', () => Effect.gen(function*() {
		const seen: string[] = [];
		const { program, connection } = connected(Effect.succeed(quiet((_, __, emit) => Effect.gen(function*() {
			yield* emit(view('first'));
			yield* emit(view('second'));
			yield* emit(view('last'));
		}))));
		connection.session([], (shown) => {
			seen.push(shown.status.note);
			connection.close();
		}, (message) => seen.push(message));
		yield* program;
		expect(seen).toEqual(['first']);
	}));

	effect.effect('tells a typed failure in its own words and a defect in full, without losing the next request', () => Effect.gen(function*() {
		const app = yield* open({
			search: () => Effect.fail(new Transport({ message: 'Wikidata did not answer.' })),
			run: (_, retry, emit) => retry ? emit(view('Ready')) : Effect.die(new Error('No service answered.'))
		});
		const refused = yield* Deferred.make<string>();
		const defect = yield* Deferred.make<string>();
		const ready = yield* Deferred.make<string>();
		app.search('Io', [], () => {}, (message) => Deferred.doneUnsafe(refused, Effect.succeed(message)));
		expect(yield* Deferred.await(refused)).toBe('Wikidata did not answer.');
		app.session([], () => {}, (message) => Deferred.doneUnsafe(defect, Effect.succeed(message)));
		expect(yield* Deferred.await(defect)).toMatch(/^Error: No service answered\.\n\s+at /);
		app.session([], (shown) => Deferred.doneUnsafe(ready, Effect.succeed(shown.status.note)), () => {}, true);
		expect(yield* Deferred.await(ready)).toBe('Ready');
		yield* app.stop;
	}));

	effect.effect('queues requests made before it starts, keeping the last in each slot, and loads nothing once closed', () => Effect.gen(function*() {
		const seen: string[] = [];
		const loads: string[] = [];
		const shown = yield* Deferred.make<void>();
		const session = quiet((commands, _, emit) => emit(view(`${commands.length}`)));
		const first = connected(Effect.sync(() => { loads.push('first'); return session; }));
		first.connection.session([], (stale) => seen.push(`stale ${stale.status.note}`), () => {});
		first.connection.preview([], () => seen.push('cancelled preview'));
		first.connection.cancel('preview');
		first.connection.session([{ _tag: 'name', id: 'Q1' }], (last) => {
			seen.push(`session ${last.status.note}`);
			Deferred.doneUnsafe(shown, Effect.void);
		}, () => {});
		const running = yield* Effect.forkScoped(first.program);
		yield* Deferred.await(shown);
		first.connection.close();
		yield* Fiber.join(running);
		const closed = connected(Effect.sync(() => { loads.push('closed'); return session; }));
		closed.connection.session([], (shown) => seen.push(`closed ${shown.status.note}`), () => {});
		closed.connection.close();
		yield* closed.program;
		expect([seen, loads]).toEqual([['session 1'], ['first']]);
	}));

	effect.effect.each(['none', 'session', 'cancel', 'close'] as const)('waits in the session slot until %s replaces it', (action) => Effect.gen(function*() {
		const seen: string[] = [];
		const app = yield* open(quiet((_, __, emit) => emit(view('Read'))));
		app.after(Duration.seconds(1), () => seen.push('waited'));
		yield* TestClock.adjust(Duration.millis(999));
		expect(seen).toEqual([]);
		if (action === 'session') app.session([], (shown) => seen.push(shown.status.note), () => {});
		else if (action === 'cancel') app.cancel('session');
		else if (action === 'close') yield* app.stop;
		yield* TestClock.adjust(Duration.seconds(1));
		yield* app.stop;
		expect(seen).toEqual(action === 'none' ? ['waited'] : action === 'session' ? ['Read'] : []);
	}));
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

	it.each([['ArrowDown', 1], ['ArrowUp', -1]] satisfies [string, number][])('leaves %s to the input method during composition', (key, by) => {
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
