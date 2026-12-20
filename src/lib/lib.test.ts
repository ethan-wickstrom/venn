import { describe, expect, expectTypeOf, it } from '@effect/vitest';
import * as Arr from 'effect/Array';
import * as Cause from 'effect/Cause';
import * as Context from 'effect/Context';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Function from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Logger from 'effect/Logger';
import * as Match from 'effect/Match';
import * as Num from 'effect/Number';
import * as Option from 'effect/Option';
import * as PubSub from 'effect/PubSub';
import * as Queue from 'effect/Queue';
import * as Rec from 'effect/Record';
import * as Ref from 'effect/Ref';
import * as Result from 'effect/Result';
import * as S from 'effect/Schema';
import * as Scope from 'effect/Scope';
import * as Str from 'effect/String';
import * as HttpClient from 'effect/http/HttpClient';
import * as HttpClientResponse from 'effect/http/HttpClientResponse';
import * as TestClock from 'effect/testing/TestClock';
import { AddressError, decodeSession, encodeSession } from './address.ts';
import { connect, Connection } from './application.ts';
import * as Tag from './engine/tag.ts';
import { answerTo, namedIn, pastOf, revised, subjectOf } from './commands.ts';
import { arrowStep, cellsOf, combobox, shown, type Event, type State as Box } from './ui/combobox.ts';
import { mergeRows, showing } from './page/showing.ts';
import type { Command, Phase, Question, Suggestion, View } from './contract.ts';
import type { Fact } from './engine/facts.ts';
import { fold } from './engine/fold.ts';
import type { Failure } from './engine/errors.ts';
import { Network, TooSlow, Transport } from './engine/net.ts';
import type { categories, categoryMembers, entitySearch, selectResults, Row } from './engine/responses.ts';
import { Wikidata } from './engine/wikidata.ts';
import { Pacer, SPARQL } from './engine/wdqs.ts';
import { tableText, toCsv, toTsv } from './export.ts';
import { scenes, sceneView } from './fixtures/scenes.ts';
import { layer as fixtureSession, viewOf } from './fixtures/session.ts';
import type { EngineSession as Session } from './engine/tag.ts';
import { announcement, consequence, coverage, display, inTen, nameHead, phrase } from './words.ts';

const every: ReadonlyArray<Command> = [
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

/** The fixture scene called `name`. A name the fixtures lack fails the test. */
const scene = (name: string) => Option.getOrThrowWith(Rec.get(scenes, name), () => new Error(`The fixtures have no scene called ${name}.`));

const view = (note: string): View => ({ ...sceneView(scene('empty')), status: { phase: 'asking', note } });

describe('the address', () => {
	it('restores every kind of command and every label', () => {
		const session = { commands: every, labels: { Q128518: 'Thelma & Louise; part: 2', 'a|b: c': 'Films, by "Scott"' } };
		expect(decodeSession(encodeSession(session))).toEqual(Result.succeed(session));
	});
	it('refuses text that is not a session', () => {
		for (const bad of ['s=z:Q1', 's=a:Gladiator:y', 's=n:%E0%A4%A']) {
			const decoded = decodeSession(bad);
			expect(Result.isFailure(decoded)).toBe(true);
			expect(Result.getFailure(decoded)).toEqual(Option.some(expect.any(AddressError)));
		}
	});
});

describe('the commands', () => {
	const alien: Command = { _tag: 'name', id: 'Q103569' };
	const blade: Command = { _tag: 'name', id: 'Q184843' };
	const naming = (command: Command) => command._tag === 'name' || command._tag === 'unname';
	it('name things in the order they were first named, and a thing named again after it was taken back comes last', () => {
		expect(namedIn([alien, blade, alien])).toEqual(['Q103569', 'Q184843']);
		expect(namedIn([alien, blade, { _tag: 'unname', id: 'Q103569' }, { _tag: 'unname', id: 'Q1' }, alien])).toEqual(['Q184843', 'Q103569']);
	});
	it('name the same things wherever the other commands sit', () => {
		const others = Arr.filter(every, (command) => !naming(command));
		const pair = [alien, blade];
		for (const at of [0, 1]) expect(namedIn([...Arr.take(pair, at), ...others, ...Arr.drop(pair, at)])).toEqual(['Q103569', 'Q184843']);
	});
	it('keep a label in the address for every thing and list a command is about', () => {
		const labels = Function.pipe(
			every,
			Arr.flatMap((command) => Option.toArray(Option.fromNullOr(subjectOf(command)))),
			Arr.map((subject) => [subject, 'a label'] as const),
			Rec.fromEntries
		);
		expect(Arr.sort(Rec.keys(labels), Str.Order)).toEqual(['Q1', 'Q103569', 'Q128518', 'Q184843', 'Q2', 'director: Ridley Scott|film', 'member of: G20|sovereign state']);
		expect(decodeSession(encodeSession({ commands: every, labels }))).toEqual(Result.succeed({ commands: every, labels }));
	});
	it('show an answer in the line of past answers under its label, or under its id until the label is known', () => {
		const past = pastOf(every, { Q128518: 'Gladiator' });
		expect(Arr.map(past, (entry) => `${entry.at} ${entry.command._tag} ${entry.label}`)).toEqual(['3 answer Gladiator', '4 rule that list', '5 pick that list', '6 missing Q1', '7 drop Q2']);
	});
	it('turn an answer into the command for the question it answers', () => {
		const closing: Question = { _tag: 'closing', list: 'a', text: 'Is this your whole list?' };
		expect(answerTo(closing, 'yes')).toEqual({ _tag: 'pick', list: 'a' });
		expect(answerTo(closing, 'no')).toEqual({ _tag: 'rule', list: 'a', value: 'no' });
		expect(answerTo(closing, 'unsure')).toBeNull();
	});
	it('change a past answer in place, take any command back, and refuse to give a value to a command that has none', () => {
		expect(revised(every, 3, 'yes')?.[3]).toEqual({ _tag: 'answer', thing: 'Q128518', value: 'yes' });
		expect(revised(every, 5, null)).toEqual(Arr.filter(every, (command) => command._tag !== 'pick'));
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
		const picked = (...after: ReadonlyArray<Command>) => fold([pick, ...after]).evidence.picked;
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
	const select = (...bindings: ReadonlyArray<Row>) => ({ results: { bindings } }) satisfies typeof selectResults.Encoded;
	const rows = select({ n: { type: 'literal', value: '39' } });
	const entity = (id: string): NonNullable<Row['x']> => ({ type: 'uri', value: `http://www.wikidata.org/entity/${id}` });
	/** How a stand-in service treats one request: it answers, or it never answers. */
	type Reply =
		| { readonly _tag: 'Answer'; readonly status: number; readonly retryAfter?: string | undefined; readonly json?: unknown }
		| { readonly _tag: 'Silent' };
	const answer = (status: number, rest: { readonly retryAfter?: string | undefined; readonly json?: unknown } = {}): Reply => ({ _tag: 'Answer', status, ...rest });
	const silent: Reply = { _tag: 'Silent' };
	const toJson = S.encodeEffect(S.fromJsonString(S.Unknown));

	/** What the stand-in services were asked, in order, and each request once it is answered or left unanswered. */
	class Wire extends Context.Service<Wire, { readonly asked: Ref.Ref<ReadonlyArray<string>>; readonly handled: Queue.Queue<string> }>()('site/lib/lib.test/Wire') {}
	const asked = Effect.gen(function*() { return yield* Ref.get((yield* Wire).asked); });
	/** Waits until the stand-ins have handled one more request. */
	const handled = Effect.gen(function*() { return yield* Queue.take((yield* Wire).handled); });

	/** The engine's client, unpaced, talking to stand-ins for WDQS and the MediaWiki APIs that treat the nth request as `reply` says. */
	const serving = (reply: (url: string, nth: number, query: string) => Reply) => {
		const wire = Layer.effect(Wire, Effect.gen(function*() {
			return Wire.of({ asked: yield* Ref.make<ReadonlyArray<string>>([]), handled: yield* Queue.unbounded<string>() });
		}));
		const services = Layer.effect(HttpClient.HttpClient, Effect.gen(function*() {
			const { asked: requests, handled: answered } = yield* Wire;
			return HttpClient.make((request, url) => Effect.gen(function*() {
				const before = yield* Ref.getAndUpdate(requests, (urls) => [...urls, url.href]);
				const form = request.body._tag === 'Raw' && request.body.body instanceof URLSearchParams ? request.body.body : undefined;
				const given = reply(url.href, before.length, form?.get('query') ?? '');
				return yield* Match.value(given).pipe(Match.tagsExhaustive({
					Answer: ({ status, retryAfter, json }) => Effect.gen(function*() {
						// A test's own reply always encodes, so a failure here is a defect in the test.
						const body = json === undefined ? null : yield* Effect.orDie(toJson(json));
						const response = HttpClientResponse.fromWeb(request, new Response(body, { status, headers: retryAfter === undefined ? {} : { 'retry-after': retryAfter } }));
						// The body is read before the answer is handed over, so the client never waits on it.
						yield* Effect.ignore(response.text);
						yield* Queue.offer(answered, url.href);
						return response;
					}),
					Silent: () => Effect.andThen(Queue.offer(answered, url.href), Effect.never)
				}));
			}));
		}));
		return Wikidata.layer.pipe(
			Layer.provideMerge(Network.layer),
			Layer.provideMerge(Layer.mergeAll(services, Pacer.layerTest)),
			Layer.provideMerge(wire)
		);
	};
	const API = 'https://www.wikidata.org/w/api.php';
	const WIKIPEDIA = 'https://en.wikipedia.org/w/api.php';
	const anything = S.Struct({});

	it.effect('waits as long as a busy service asks, then asks it again', () => Effect.gen(function*() {
		const network = yield* Network;
		const read = yield* Effect.forkChild(network.sparql('SELECT ?n {}', ['n']));
		yield* handled;
		yield* TestClock.adjust(Duration.millis(1999));
		const once = yield* asked;
		expect(once).toEqual([SPARQL]);
		yield* TestClock.adjust(Duration.millis(1));
		const result = yield* Fiber.join(read);
		expect(result).toEqual([{ n: { type: 'literal', value: '39' } }]);
		const twice = yield* asked;
		expect(twice).toEqual([SPARQL, SPARQL]);
	}).pipe(Effect.provide(serving((_, nth) => (nth === 0 ? answer(429, { retryAfter: '2' }) : answer(200, { json: rows }))))));
	it.effect.each([
		{ status: 429, delay: 5000 },
		{ status: 503, retryAfter: 'invalid', delay: 5000 },
		{ status: 200, json: { error: { code: 'maxlag' } }, delay: 5000 },
		{ status: 200, json: { error: { code: 'ratelimited' } }, retryAfter: '17', delay: 17000 }
	])('resumes search and reads after a shared host pause: %o', ({ delay, ...reply }) => Effect.gen(function*() {
		const client = yield* Network;
		const refused = yield* Effect.flip(client.api({ search: 'Io' }, anything));
		expect(refused).toBeInstanceOf(Error);
		const pausedRead = yield* Effect.flip(client.get(API, anything));
		expect(pausedRead).toMatchObject({ _tag: 'Paused' });
		const pausedSearch = yield* Effect.flip(client.search(API, anything));
		expect(pausedSearch).toMatchObject({ _tag: 'Paused' });
		const elsewhere = yield* client.search(WIKIPEDIA, anything);
		expect(elsewhere).toEqual({});
		const beforePause = yield* asked;
		expect(beforePause).toHaveLength(2);
		yield* TestClock.adjust(Duration.millis(delay - 1));
		const stillPaused = yield* Effect.flip(client.get(API, anything));
		expect(stillPaused).toMatchObject({ _tag: 'Paused' });
		yield* TestClock.adjust(Duration.millis(1));
		const resumedRead = yield* client.get(API, anything);
		expect(resumedRead).toEqual({});
		const resumedSearch = yield* client.search(API, anything);
		expect(resumedSearch).toEqual({});
		const afterPause = yield* asked;
		expect(afterPause).toHaveLength(4);
	}).pipe(Effect.provide(serving((_, nth) => (nth > 0 ? answer(200, { json: {} }) : answer(reply.status, reply))))));
	it.effect('keeps the label without exposing uncredited thumbnails or decoding malformed file URLs', () => Effect.gen(function*() {
		const reader = yield* Wikidata;
		const names = yield* reader.searchNames('Io');
		expect(names).toEqual([{ id: 'Q3123', label: 'Io', description: '' }]);
		const looks = yield* reader.looks(['Q3123']);
		const look = looks.got.get('Q3123');
		expect(look?.label).toBe('Io');
		expect(look).not.toHaveProperty('image');
	}).pipe(Effect.provide(serving((url, _, query) => {
		// The thumbnail and the picture are what a service sends that the reader must not pass on.
		const page = { index: 1, title: 'Io', pageprops: { wikibase_item: 'Q3123' }, thumbnail: { source: 'https://example.org/io.jpg' } };
		const binding = { x: entity('Q3123'), english: { type: 'literal', value: 'Io' }, picture: { type: 'uri', value: 'https://example.org/%zz' } };
		return answer(200, {
			json: query === ''
				? (Str.includes(url, 'wikipedia.org') ? { query: { pages: [page] } } : { search: [] } satisfies typeof entitySearch.Encoded)
				: { results: { bindings: [binding] } }
		});
	}))));
	it.effect('honors maxlag in an HTTP success and retries only once', () => Effect.gen(function*() {
		const client = yield* Network;
		const read = yield* client.get(API, anything).pipe(Effect.flip, Effect.forkChild);
		yield* handled;
		yield* TestClock.adjust(Duration.millis(4999));
		const first = yield* asked;
		expect(first).toHaveLength(1);
		yield* TestClock.adjust(Duration.millis(1));
		const failure = yield* Fiber.join(read);
		expect(failure).toMatchObject({ _tag: 'Paused' });
		const retried = yield* asked;
		expect(retried).toHaveLength(2);
		// The second maxlag pauses the host for five seconds more, and nothing asks it a third time until then.
		yield* TestClock.adjust(Duration.millis(4999));
		const early = yield* Effect.flip(client.search(API, anything));
		expect(early).toMatchObject({ _tag: 'Paused' });
		yield* TestClock.adjust(Duration.millis(1));
		const refused = yield* Effect.flip(client.search(API, anything));
		expect(refused).toBeInstanceOf(Error);
		const all = yield* asked;
		expect(all).toHaveLength(3);
	}).pipe(Effect.provide(serving(() => answer(200, { json: { error: { code: 'maxlag' } } })))));
	it.effect('pauses the whole rate-limited host without blocking unrelated reads', () => Effect.gen(function*() {
		const client = yield* Network;
		const first = yield* Effect.flip(client.sparql('first', []));
		expect(first).toMatchObject({ _tag: 'Paused' });
		const second = yield* Effect.flip(client.sparql('second', []));
		expect(second).toMatchObject({ _tag: 'Paused' });
		const unrelated = yield* client.get(WIKIPEDIA, S.Unknown);
		expect(unrelated).toEqual(rows);
		const urls = yield* asked;
		expect(urls).toEqual([SPARQL, WIKIPEDIA]);
	}).pipe(Effect.provide(serving((_, nth) => (nth > 0 ? answer(200, { json: rows }) : answer(429, { retryAfter: '60' }))))));
	it.effect('reports a refused query without switching graphs', () => Effect.gen(function*() {
		const client = yield* Network;
		const heard = yield* PubSub.subscribe(client.notices);
		const refused = yield* Effect.flip(client.sparql('SELECT ?n {}', ['n']));
		expect(refused).toBeInstanceOf(Error);
		const urls = yield* asked;
		expect(urls).toEqual([SPARQL]);
		const notices = yield* PubSub.takeAll(heard);
		expect(notices.at(-1)?.text).toContain('One lookup failed');
	}).pipe(Effect.provide(serving((url) => (url === SPARQL ? answer(500) : answer(200, { json: rows }))))));
	it.effect.each([true, false])('stops on timeout but allows a later retry (optional: %s)', (optional) => Effect.gen(function*() {
		const network = yield* Network;
		const read = network.sparql('SELECT ?n {}', ['n'], 100, optional);
		const late = yield* read.pipe(Effect.flip, Effect.forkChild);
		yield* handled;
		yield* TestClock.adjust(Duration.millis(100));
		const failure = yield* Fiber.join(late);
		expect(failure).toBeInstanceOf(TooSlow);
		const once = yield* asked;
		expect(once).toEqual([SPARQL]);
		const retried = yield* read;
		expect(retried).toEqual([{ n: { type: 'literal', value: '39' } }]);
		const twice = yield* asked;
		expect(twice).toEqual([SPARQL, SPARQL]);
	}).pipe(Effect.provide(serving((_, nth) => (nth === 0 ? silent : answer(200, { json: rows }))))));
	it.effect('gives a thing with no value no cells, and fails the column when it could not read the cells of some things', () => Effect.gen(function*() {
		// 401 things are read in two requests: the first 400 by id are answered, and the last one, Q99, is refused.
		const read = yield* Wikidata;
		const ids = Arr.makeBy(401, (at) => `Q${at + 1}`);
		const cells = yield* read.fill(Arr.filter(ids, (id) => id !== 'Q99'), { _tag: 'out', p: 'P31' });
		expect([cells.get('Q1'), cells.get('Q2'), cells.size]).toMatchObject([[{ value: 'Q5' }], [], 400]);
		expect(cells.get('Q1')).toHaveLength(1);
		const failure = yield* Effect.flip(read.fill(ids, { _tag: 'out', p: 'P31' }));
		expect(failure._tag).toBe('Transport');
	}).pipe(Effect.provide(serving((_, __, query) => (Str.includes(query, 'wd:Q99 ') ? answer(500) : answer(200, { json: select({ x: entity('Q1'), v: entity('Q5') }) }))))));
	it.effect('says which sets of members it could not read, and nothing of a set it read at the second try', () => Effect.gen(function*() {
		// The query for both sets at once is refused. Asked for alone, the first set is answered and the second is refused again.
		const part = (whole: string): Fact => ({ _tag: 'item', p: 'P361', t: 'P279', v: whole });
		const reader = yield* Wikidata;
		const { got, gaps } = yield* reader.membersMany([[part('Q1')], [part('Q2')]], 10);
		expect(got.members).toEqual([['Q7'], []]);
		expect(gaps).toMatchObject([{ what: 'members', of: ['P361/P279*=Q2'], reason: { _tag: 'Transport' } }]);
	}).pipe(Effect.provide(serving((_, __, query) => (Str.includes(query, 'BIND(') || Str.includes(query, 'wd:Q2 ') ? answer(500) : answer(200, { json: select({ x: entity('Q7') }) }))))));
	it.effect('says what it could not read of fame, counts, ancestors and categories when every service refuses', () => Effect.gen(function*() {
		const reader = yield* Wikidata;
		const director: Fact = { _tag: 'item', p: 'P57', t: 'P279', v: 'Q56005' };
		const fame = yield* reader.fameOf(['Q1', 'Q2']);
		expect(fame.gaps).toMatchObject([{ what: 'fame', of: ['Q1', 'Q2'], reason: { _tag: 'Transport' } }]);
		const counts = yield* reader.cappedCounts([director], 10, () => true);
		expect(counts.gaps).toMatchObject([{ what: 'counts', of: ['P57/P279*=Q56005'], reason: { _tag: 'Transport' } }]);
		const ancestors = yield* reader.ancestorsAll(['Q1']);
		expect(Arr.map(ancestors.gaps, (gap) => [gap.what, gap.of.at(-1), gap.reason._tag])).toContainEqual(['ancestors', 'Q1', 'Transport']);
		const shared = yield* reader.sharedCategories(['Q1', 'Q2'], 100, new Map([['Q1', 'Io'], ['Q2', 'Europa']]));
		expect(shared.gaps).toMatchObject([{ what: 'categories', of: ['Io', 'Europa'], reason: { _tag: 'Transport' } }]);
	}).pipe(Effect.provide(serving(() => answer(500)))));
	it.effect('keeps unlinked articles separate from matched identities and transport failures', () => Effect.gen(function*() {
		const reader = yield* Wikidata;
		const shared = yield* reader.sharedCategories(['Q1', 'Q2'], 100, new Map([['Q1', 'Io'], ['Q2', 'Europa']]));
		expect(shared).toMatchObject({ got: [{ members: ['Q1', 'Q2'], unmatched: 1 }], gaps: [] });
	}).pipe(Effect.provide(serving((url) => {
		const pages = Arr.map(['Io', 'Europa'], (title, at) => ({ title, categories: [{ title: 'Category:Galilean moons' }], pageprops: { wikibase_item: `Q${at + 1}` } }));
		return answer(200, { json: Str.includes(url, 'categorymembers')
			? { query: { pages: [...pages, { title: 'Galilean moons' }, { title: 'Unlinked' }, { title: 'Alias', pageprops: { wikibase_item: 'Q1' } }] } } satisfies typeof categoryMembers.Encoded
			: { query: { pages } } satisfies typeof categories.Encoded });
	}))));
	it.effect('says which category it could not read the members of', () => Effect.gen(function*() {
		const reader = yield* Wikidata;
		const shared = yield* reader.sharedCategories(['Q3123', 'Q3143'], 100, new Map([['Q3123', 'Io'], ['Q3143', 'Europa']]));
		expect(shared.got).toEqual([]);
		expect(shared.gaps).toMatchObject([{ what: 'categories', of: ['Category:Galilean moons'], reason: { _tag: 'Transport' } }]);
	}).pipe(Effect.provide(serving((url) => {
		const inMoons = (title: string) => ({ title, categories: [{ title: 'Category:Galilean moons' }] });
		return Str.includes(url, 'categorymembers') ? answer(500) : answer(200, { json: { query: { pages: [inMoons('Io'), inMoons('Europa')] } } satisfies typeof categories.Encoded });
	}))));
	it.effect('reports the missing rules whether the service timed out or refused the query', () => Effect.gen(function*() {
		const rulesWhen = (reply: Reply) => Effect.gen(function*() {
			const reader = yield* Wikidata;
			const rules = yield* Effect.forkChild(reader.keptLists([{ p: 'P57', v: 'Q56005' }]));
			yield* handled;
			// The rules query has eight seconds.
			yield* TestClock.adjust(Duration.seconds(8));
			return yield* Fiber.join(rules);
		}).pipe(Effect.provide(serving(() => reply)));
		for (const [reply, tag] of [[silent, 'TooSlow'], [answer(500), 'Transport']] as const) {
			const missing = yield* rulesWhen(reply);
			expect(missing.got).toEqual([]);
			expect(missing.gaps).toMatchObject([{ what: 'rules', of: ['P57=Q56005'], reason: { _tag: tag } }]);
		}
	}));
	it.effect('counts the properties things have, without the ones that describe Wikidata’s record of them', () => Effect.gen(function*() {
		const reader = yield* Wikidata;
		const counted = yield* reader.commonProperties(['Q3123', 'Q3143', 'Q3169', 'Q3134']);
		expect(counted).toEqual([{ p: 'P2067', n: 3, kind: 'amount' }]);
	}).pipe(Effect.provide(serving(() => {
		// Topic has template (P1424) is about the record. Mass (P2067) is about the thing.
		const count = (property: string, n: number): Row => ({ p: entity(property), type: { type: 'uri', value: 'http://wikiba.se/ontology#Quantity' }, n: { type: 'literal', value: String(n) } });
		return answer(200, { json: select(count('P1424', 4), count('P2067', 3)) });
	}))));
});

describe('the page program', () => {
	/** The page's connection to an engine built lazily from `layer`. */
	const connected = (layer: Layer.Layer<Tag.Session, Failure>) => {
		const { connection, program } = connect();
		return { connection, program: program.pipe(Effect.provide(Connection.layer.pipe(Layer.provide(Tag.Session.lazy(layer))))) };
	};
	/** Starts the program in the test's scope. `stop` closes the connection and waits for the program to end. */
	const openLayer = (layer: Layer.Layer<Tag.Session, Failure>) => Effect.gen(function*() {
		const { program, connection } = connected(layer);
		const ended = yield* Effect.forkScoped(program);
		return { ...connection, stop: Effect.gen(function*() { connection.close(); yield* Fiber.join(ended); }) };
	});
	const open = (session: Readonly<Session>) => openLayer(Layer.succeed(Tag.Session, session));
	const quiet = (run: Session['run']): Session => ({ search: () => Effect.succeed([]), run });

	it.effect('delivers reading immediately, marks only the last view final and gives previews just that view', () => Effect.gen(function*() {
		const reading: View = { ...view('Reading'), status: { phase: 'reading', note: 'Reading' } };
		const seen: Array<string> = [];
		const final = yield* Deferred.make<void, string>();
		const preview = yield* Deferred.make<string>();
		const app = yield* open(quiet((_, retry, onProgress) => Effect.gen(function*() {
			if (onProgress !== undefined) {
				yield* onProgress(reading);
				if (retry === true) expect(seen).toEqual(['Reading false']);
				yield* onProgress(view('First'));
			}
			return view('Last');
		})));
		app.session([], (shown, done) => {
			seen.push(`${shown.status.note} ${done}`);
			if (done) Deferred.doneUnsafe(final, Effect.void);
		}, (message) => { Deferred.doneUnsafe(final, Effect.fail(message)); }, true);
		app.preview([], (shown) => { Deferred.doneUnsafe(preview, Effect.succeed(shown.status.note)); });
		yield* Deferred.await(final);
		const previewed = yield* Deferred.await(preview);
		expect(previewed).toBe('Last');
		expect(seen).toEqual(['Reading false', 'First false', 'Last true']);
		yield* app.stop;
	}));

	it.effect('keeps search independent when a session is replaced and a preview is cancelled', () => Effect.gen(function*() {
		const app = yield* openLayer(fixtureSession({ pace: 0 }));
		const seen: Array<string> = [];
		const final = yield* Deferred.make<void, string>();
		const search = yield* Deferred.make<Suggestion | undefined, string>();
		app.session([], () => { seen.push('stale'); }, (message) => { Deferred.doneUnsafe(final, Effect.fail(message)); });
		app.preview([], () => { seen.push('preview'); });
		app.search('Ali', ['Q184843'], (items) => { Deferred.doneUnsafe(search, Effect.succeed(items[0])); }, (message) => { Deferred.doneUnsafe(search, Effect.fail(message)); });
		app.session(scene('asking').commands, (shown, done) => {
			if (!done) return;
			seen.push(shown.status.phase);
			Deferred.doneUnsafe(final, Effect.void);
		}, (message) => { Deferred.doneUnsafe(final, Effect.fail(message)); });
		app.cancel('preview');
		yield* Deferred.await(final);
		const suggestion = yield* Deferred.await(search);
		expect(suggestion).toMatchObject({ label: 'Alien', shared: ['directed by Ridley Scott', 'made in the United States'] });
		expect(seen).toEqual(['asking']);
		yield* app.stop;
	}));

	it.effect.each(['cancel', 'replace', 'close'])('interrupts an active request on %s and ignores late completion', (action) => Effect.gen(function*() {
		const started = yield* Deferred.make<void>();
		const interrupted = yield* Deferred.make<void>();
		const gate = yield* Deferred.make<void>();
		const seen: Array<string> = [];
		const app = yield* open(quiet((_, retry) => Effect.gen(function*() {
			if (retry !== true) yield* Deferred.complete(started, Effect.void).pipe(
				Effect.andThen(Deferred.await(gate)),
				Effect.onInterrupt(() => Deferred.complete(interrupted, Effect.void))
			);
			return view(retry === true ? 'replacement' : 'stale');
		})));
		const receive = (shown: View) => { seen.push(shown.status.note); };
		const refuse = (message: string) => { seen.push(message); };
		app.session([], receive, refuse);
		yield* Deferred.await(started);
		if (action === 'close') yield* app.stop;
		else if (action === 'cancel') app.cancel('session');
		else app.session([], receive, refuse, true);
		yield* Deferred.await(interrupted);
		yield* Deferred.complete(gate, Effect.void);
		yield* Effect.yieldNow;
		yield* app.stop;
		expect(seen).toEqual(action === 'replace' ? ['replacement'] : []);
	}));

	it.effect('stops a request replaced from inside its own callback, even one the engine cannot interrupt, before it calls back again', () => Effect.gen(function*() {
		const seen: Array<string> = [];
		const done = yield* Deferred.make<void>();
		const app = yield* open(quiet((commands, _, onProgress) => Effect.uninterruptible(Effect.gen(function*() {
			if (onProgress !== undefined) {
				yield* onProgress(view(`${commands.length} first`));
				yield* onProgress(view(`${commands.length} second`));
			}
			return view(`${commands.length} last`);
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

	it.effect('ends a request closed from inside its own callback before it calls back again', () => Effect.gen(function*() {
		const seen: Array<string> = [];
		const { program, connection } = connected(Layer.succeed(Tag.Session, quiet((_, __, onProgress) => Effect.gen(function*() {
			if (onProgress !== undefined) {
				yield* onProgress(view('first'));
				yield* onProgress(view('second'));
			}
			return view('last');
		}))));
		connection.session([], (shown) => {
			seen.push(shown.status.note);
			connection.close();
		}, (message) => { seen.push(message); });
		yield* program;
		expect(seen).toEqual(['first']);
	}));

	it.effect('tells a typed failure in its own words and a defect in full, without losing the next request', () => Effect.gen(function*() {
		const app = yield* open({
			search: () => Effect.fail(Transport.make({ message: 'Wikidata did not answer.' })),
			run: (_, retry) => retry === true ? Effect.succeed(view('Ready')) : Effect.die(new Error('No service answered.'))
		});
		const refused = yield* Deferred.make<string>();
		const defect = yield* Deferred.make<string>();
		const ready = yield* Deferred.make<string>();
		app.search('Io', [], () => {}, (message) => { Deferred.doneUnsafe(refused, Effect.succeed(message)); });
		const refusal = yield* Deferred.await(refused);
		expect(refusal).toBe('Wikidata did not answer.');
		app.session([], () => {}, (message) => { Deferred.doneUnsafe(defect, Effect.succeed(message)); });
		const trace = yield* Deferred.await(defect);
		expect(trace).toMatch(/^Error: No service answered\.\n\s+at /u);
		app.session([], (shown) => { Deferred.doneUnsafe(ready, Effect.succeed(shown.status.note)); }, () => {}, true);
		const note = yield* Deferred.await(ready);
		expect(note).toBe('Ready');
		yield* app.stop;
	}));

	it.effect('queues requests made before it starts, keeping the last in each slot, and loads nothing once closed', () => Effect.gen(function*() {
		const seen: Array<string> = [];
		const loads: Array<string> = [];
		const shown = yield* Deferred.make<void>();
		const session = quiet((commands) => Effect.succeed(view(`${commands.length}`)));
		const firstLayer = Layer.effect(Tag.Session, Effect.sync(() => { loads.push('first'); return session; }));
		const first = connected(firstLayer);
		first.connection.session([], (stale) => { seen.push(`stale ${stale.status.note}`); }, () => {});
		first.connection.preview([], () => { seen.push('cancelled preview'); });
		first.connection.cancel('preview');
		first.connection.session([{ _tag: 'name', id: 'Q1' }], (last) => {
			seen.push(`session ${last.status.note}`);
			Deferred.doneUnsafe(shown, Effect.void);
		}, () => {});
		const running = yield* Effect.forkScoped(first.program);
		yield* Deferred.await(shown);
		first.connection.close();
		yield* Fiber.join(running);
		const closedLayer = Layer.effect(Tag.Session, Effect.sync(() => { loads.push('closed'); return session; }));
		const closed = connected(closedLayer);
		closed.connection.session([], (late) => { seen.push(`closed ${late.status.note}`); }, () => {});
		closed.connection.close();
		yield* closed.program;
		expect([seen, loads]).toEqual([['session 1'], ['first']]);
	}));

	it.effect.each(['none', 'session', 'cancel', 'close'] as const)('waits in the session slot until %s replaces it', (action) => Effect.gen(function*() {
		const seen: Array<string> = [];
		const app = yield* open(quiet(() => Effect.succeed(view('Read'))));
		app.after(Duration.seconds(1), () => { seen.push('waited'); });
		yield* TestClock.adjust(Duration.millis(999));
		expect(seen).toEqual([]);
		if (action === 'session') app.session([], (shown) => { seen.push(shown.status.note); }, () => {});
		else if (action === 'cancel') app.cancel('session');
		else if (action === 'close') yield* app.stop;
		yield* TestClock.adjust(Duration.seconds(1));
		yield* app.stop;
		expect(seen).toEqual(action === 'none' ? ['waited'] : action === 'session' ? ['Read'] : []);
	}));

	it.effect('defers Session.lazy acquisition until first use and keeps one session alive until outer scope closes', () => Effect.gen(function*() {
		const events: Array<string> = [];
		const scope = yield* Scope.make();
		const built = yield* Layer.buildWithScope(
			Tag.Session.lazy(Layer.effect(Tag.Session, Effect.gen(function*() {
				events.push('acquire');
				yield* Effect.addFinalizer(() => Effect.sync(() => { events.push('release'); }));
				return quiet(() => Effect.succeed(view('Ready')));
			}))),
			scope
		);
		const session = Context.get(built, Tag.Session);
		expect(events).toEqual([]);
		const found = yield* session.search('Io', []);
		expect(found).toEqual([]);
		expect(events).toEqual(['acquire']);
		const shown = yield* session.run([]);
		expect(shown.status.note).toBe('Ready');
		expect(events).toEqual(['acquire']);
		yield* Scope.close(scope, Exit.void);
		expect(events).toEqual(['acquire', 'release']);
	}));

	it.effect('recovers Session.lazy after a Transport load failure, closes partial scopes LIFO, and succeeds on retry', () => Effect.gen(function*() {
		class Dep extends Context.Service<Dep, { readonly attempt: number }>()('site/lib/lib.test/Dep') {}
		const events: Array<string> = [];
		let attempts = 0;
		const depLayer = Layer.effect(Dep, Effect.gen(function*() {
			attempts += 1;
			const attempt = attempts;
			events.push(`open:dep:${attempt}`);
			yield* Effect.addFinalizer(() => Effect.sync(() => { events.push(`close:dep:${attempt}`); }));
			return Dep.of({ attempt });
		}));
		const sessionLayer: Layer.Layer<Tag.Session, Failure> = Layer.effect(Tag.Session, Effect.gen(function*() {
			const dep = yield* Dep;
			events.push(`open:session:${dep.attempt}`);
			yield* Effect.addFinalizer(() => Effect.sync(() => { events.push(`close:session:${dep.attempt}`); }));
			if (dep.attempt === 1) return yield* Transport.make({ message: 'Could not load the lookup engine.' });
			return quiet(() => Effect.succeed(view(`Recovered ${dep.attempt}`)));
		})).pipe(Layer.provide(depLayer));
		const scope = yield* Scope.make();
		const built = yield* Layer.buildWithScope(Tag.Session.lazy(sessionLayer), scope);
		const session = Context.get(built, Tag.Session);
		const firstFailure = yield* Effect.flip(session.run([]));
		expect(firstFailure._tag).toBe('Transport');
		expect(firstFailure.message).toBe('Could not load the lookup engine.');
		expect(events).toEqual(['open:dep:1', 'open:session:1', 'close:session:1', 'close:dep:1']);
		const recovered = yield* session.run([]);
		expect(recovered.status.note).toBe('Recovered 2');
		expect(events).toEqual(['open:dep:1', 'open:session:1', 'close:session:1', 'close:dep:1', 'open:dep:2', 'open:session:2']);
		yield* Scope.close(scope, Exit.void);
		expect(events).toEqual([
			'open:dep:1', 'open:session:1', 'close:session:1', 'close:dep:1',
			'open:dep:2', 'open:session:2', 'close:session:2', 'close:dep:2'
		]);

		let calls = 0;
		const retrying = Effect.suspend(() => {
			calls += 1;
			return calls === 1
				? Effect.fail(Transport.make({ message: 'Could not load the lookup engine.' }))
				: Effect.succeed(Layer.succeed(Tag.Session, quiet(() => Effect.succeed(view('Loaded')))));
		}).pipe(Layer.unwrap);
		const app = yield* openLayer(retrying);
		const failedMessage = yield* Deferred.make<string>();
		const loadedNote = yield* Deferred.make<string>();
		app.session([], () => {}, (message) => { Deferred.doneUnsafe(failedMessage, Effect.succeed(message)); });
		const message = yield* Deferred.await(failedMessage);
		expect(message).toBe('Could not load the lookup engine.');
		app.session([], (shown, done) => { if (done) Deferred.doneUnsafe(loadedNote, Effect.succeed(shown.status.note)); }, () => {}, true);
		const loaded = yield* Deferred.await(loadedNote);
		expect(loaded).toBe('Loaded');
		yield* app.stop;
	}));

	it.effect('cancels Session.lazy acquire on sole-caller interrupt and allows retry, while a 2-caller concurrent acquire keeps running when caller 1 cancels', () => Effect.gen(function*() {
		const events: Array<string> = [];
		const started1 = yield* Deferred.make<void>();
		const interrupted1 = yield* Deferred.make<void>();
		const gate1 = yield* Deferred.make<void>();
		let soleAttempts = 0;
		const soleScope = yield* Scope.make();
		const soleBuilt = yield* Layer.buildWithScope(
			Tag.Session.lazy(Layer.effect(Tag.Session, Effect.gen(function*() {
				soleAttempts += 1;
				const attempt = soleAttempts;
				yield* Effect.addFinalizer(() => Effect.sync(() => { events.push(`close:${attempt}`); }));
				if (attempt === 1) {
					yield* Deferred.complete(started1, Effect.void).pipe(
						Effect.andThen(Deferred.await(gate1)),
						Effect.onInterrupt(() => Deferred.complete(interrupted1, Effect.void))
					);
				}
				return quiet(() => Effect.succeed(view(`Attempt ${attempt}`)));
			}))),
			soleScope
		);
		const soleSession = Context.get(soleBuilt, Tag.Session);
		const firstCaller = yield* Effect.forkChild(soleSession.run([]), { startImmediately: true });
		yield* Deferred.await(started1);
		yield* Fiber.interrupt(firstCaller);
		yield* Deferred.await(interrupted1);
		expect(events).toEqual(['close:1']);
		const retried = yield* soleSession.run([]);
		expect(retried.status.note).toBe('Attempt 2');
		yield* Scope.close(soleScope, Exit.void);
		expect(events).toEqual(['close:1', 'close:2']);

		const started2 = yield* Deferred.make<void>();
		const gate2 = yield* Deferred.make<void>();
		let sharedAttempts = 0;
		let sharedInterrupted = false;
		const sharedScope = yield* Scope.make();
		const sharedBuilt = yield* Layer.buildWithScope(
			Tag.Session.lazy(Layer.effect(Tag.Session, Effect.gen(function*() {
				sharedAttempts += 1;
				yield* Deferred.complete(started2, Effect.void).pipe(
					Effect.andThen(Deferred.await(gate2)),
					Effect.onInterrupt(() => Effect.sync(() => { sharedInterrupted = true; }))
				);
				return quiet(() => Effect.succeed(view('Shared')));
			}))),
			sharedScope
		);
		const sharedSession = Context.get(sharedBuilt, Tag.Session);
		const caller1 = yield* Effect.forkChild(sharedSession.run([]), { startImmediately: true });
		yield* Deferred.await(started2);
		const caller2 = yield* Effect.forkChild(sharedSession.run([]), { startImmediately: true });
		yield* Effect.yieldNow;
		yield* Fiber.interrupt(caller1);
		yield* Effect.yieldNow;
		expect(sharedInterrupted).toBe(false);
		yield* Deferred.complete(gate2, Effect.void);
		const result = yield* Fiber.join(caller2);
		expect(result.status.note).toBe('Shared');
		expect(sharedAttempts).toBe(1);
		yield* Scope.close(sharedScope, Exit.void);
	}));

	it.effect('closes Connection and Session finalizers LIFO when connect() is closed during acquire and rejects post-close calls cleanly', () => Effect.gen(function*() {
		const events: Array<string> = [];
		const acquiring = yield* Deferred.make<void>();
		const releaseAcquire = yield* Deferred.make<void>();
		const slowSession = Layer.effect(Tag.Session, Effect.gen(function*() {
			events.push('open:session');
			yield* Effect.addFinalizer(() => Effect.sync(() => { events.push('close:session'); }));
			return quiet(() => Effect.succeed(view('Never')));
		}));
		const slowConnection = Layer.effect(Connection, Effect.gen(function*() {
			const inner = yield* Connection;
			events.push('open:connection');
			yield* Effect.addFinalizer(() => Effect.sync(() => { events.push('close:connection'); }));
			yield* Deferred.complete(acquiring, Effect.void);
			yield* Deferred.await(releaseAcquire);
			return inner;
		})).pipe(Layer.provide(Connection.layer), Layer.provide(slowSession));
		const { connection, program } = connect();
		connection.session([], (shown) => { events.push(`view:${shown.status.note}`); }, (message) => { events.push(`err:${message}`); });
		const running = yield* program.pipe(Effect.provide(slowConnection), Effect.forkScoped);
		yield* Deferred.await(acquiring);
		connection.close();
		expect(connection.closed?.()).toBe(true);
		yield* Deferred.complete(releaseAcquire, Effect.void);
		yield* Fiber.join(running);
		expect(events).toEqual(['open:session', 'open:connection', 'close:connection', 'close:session']);
		expect(connection.closed?.()).toBe(true);

		const postClose: Array<string> = [];
		connection.session([], () => { postClose.push('session:view'); }, (message) => { postClose.push(`session:${message}`); });
		connection.search('Io', [], () => { postClose.push('search:items'); }, (message) => { postClose.push(`search:${message}`); });
		connection.preview([], () => { postClose.push('preview:view'); }, () => { postClose.push('preview:failed'); });
		connection.after(Duration.millis(1), () => { postClose.push('after'); });
		expect(postClose).toEqual([
			'session:The engine connection is closed.',
			'search:The engine connection is closed.',
			'preview:failed'
		]);
	}));

	it.effect('notifies preview failure cleanly on typed Failure, logs unexpected defects with Effect.logError, and stays quiet on cancel', () => Effect.gen(function*() {
		const logged: Array<{ readonly level: string; readonly message: unknown; readonly cause: Cause.Cause<unknown> }> = [];
		const capture = Logger.make<unknown, void>(({ logLevel, message, cause }) => {
			logged.push({ level: logLevel, message, cause });
		});
		const started = yield* Deferred.make<void>();
		const gate = yield* Deferred.make<void>();
		let mode: 'transport' | 'defect' | 'hang' = 'transport';
		const { connection, program } = connect();
		const layer = Connection.layer.pipe(
			Layer.provide(Tag.Session.lazy(Layer.succeed(Tag.Session, quiet(() => {
				if (mode === 'transport') return Effect.fail(Transport.make({ message: 'Offline.' }));
				if (mode === 'defect') return Effect.die(new Error('preview exploded'));
				return Deferred.complete(started, Effect.void).pipe(Effect.andThen(Deferred.await(gate)), Effect.as(view('Late')));
			})))),
			Layer.provide(Logger.layer([capture]))
		);
		const running = yield* program.pipe(Effect.provide(layer), Effect.forkScoped);

		const failedTransport = yield* Deferred.make<void>();
		connection.preview([], () => {}, () => { Deferred.doneUnsafe(failedTransport, Effect.void); });
		yield* Deferred.await(failedTransport);
		expect(logged).toEqual([]);

		mode = 'defect';
		const failedDefect = yield* Deferred.make<void>();
		connection.preview([], () => {}, () => { Deferred.doneUnsafe(failedDefect, Effect.void); });
		yield* Deferred.await(failedDefect);
		expect(logged).toHaveLength(1);
		expect(logged[0]?.level).toBe('Error');
		expect(logged[0]?.message).toEqual(['Preview failed']);
		expect(Cause.hasDies(logged[0]?.cause ?? Cause.empty)).toBe(true);
		expect(Cause.pretty(logged[0]?.cause ?? Cause.empty)).toContain('preview exploded');

		mode = 'hang';
		let cancelNotified = false;
		connection.preview([], () => { cancelNotified = true; }, () => { cancelNotified = true; });
		yield* Deferred.await(started);
		connection.cancel('preview');
		yield* Deferred.complete(gate, Effect.void);
		yield* Effect.yieldNow;
		expect(cancelNotified).toBe(false);
		expect(logged).toHaveLength(1);

		connection.close();
		yield* Fiber.join(running);
	}));

	it.effect('starts and cancels synchronous Layer.succeed sessions immediately and preserves re-entrant sync-to-async replacement', () => Effect.gen(function*() {
		const events: Array<string> = [];
		const gate = yield* Deferred.make<void>();
		const { connection, program } = connect();
		const directLayer = Connection.layer.pipe(
			Layer.provide(Layer.succeed(Tag.Session, quiet((commands) => {
				const id = commands.length;
				events.push(`start:${id}`);
				return Deferred.await(gate).pipe(
					Effect.onInterrupt(() => Effect.sync(() => { events.push(`cancel:${id}`); })),
					Effect.as(view(`done:${id}`))
				);
			})))
		);
		const running = yield* program.pipe(Effect.provide(directLayer), Effect.forkScoped({ startImmediately: true }));
		connection.session([], () => {}, () => {});
		expect(events).toEqual(['start:0']);
		connection.session([{ _tag: 'name', id: 'Q1' }], () => {}, () => {});
		expect(events).toEqual(['start:0', 'cancel:0', 'start:1']);
		connection.cancel('session');
		expect(events).toEqual(['start:0', 'cancel:0', 'start:1', 'cancel:1']);
		connection.close();
		yield* Fiber.join(running);

		const trace: Array<string> = [];
		const asyncGate = yield* Deferred.make<void>();
		const finished = yield* Deferred.make<void>();
		const reentrant = connect();
		const reentrantLayer = Connection.layer.pipe(
			Layer.provide(Layer.succeed(Tag.Session, quiet((commands, _, onProgress) => commands.length === 0
				? Effect.uninterruptible(Effect.gen(function*() {
					if (onProgress !== undefined) {
						yield* onProgress(view('0:first'));
						yield* onProgress(view('0:second'));
					}
					return view('0:last');
				}))
				: Effect.gen(function*() {
					trace.push('1:start');
					yield* Deferred.await(asyncGate);
					return view('1:done');
				}))))
		);
		const reentrantFiber = yield* reentrant.program.pipe(Effect.provide(reentrantLayer), Effect.forkScoped({ startImmediately: true }));
		reentrant.connection.session([], (shown) => {
			trace.push(shown.status.note);
			reentrant.connection.session([{ _tag: 'name', id: 'Q1' }], (next, done) => {
				if (done) {
					trace.push(next.status.note);
					Deferred.doneUnsafe(finished, Effect.void);
				}
			}, () => {});
		}, () => {});
		expect(trace).toEqual(['0:first', '1:start']);
		yield* Deferred.complete(asyncGate, Effect.void);
		yield* Deferred.await(finished);
		reentrant.connection.close();
		yield* Fiber.join(reentrantFiber);
		expect(trace).toEqual(['0:first', '1:start', '1:done']);
	}));

	it.effect.each([
		['immediate success cached', [true, true, true]],
		['all failures retry each call', [false, false, false]],
		['single failure then recovery', [false, true, true]],
		['multiple failures then recovery cached', [false, false, true, false, true]]
	] as const)('recovers across leading Transport failures and caches the first Session.lazy success (%s)', ([, outcomes]) => Effect.gen(function*() {
		let attempts = 0;
		let cachedIndex = -1;
		const scope = yield* Scope.make();
		const built = yield* Layer.build(
			Tag.Session.lazy(
				Layer.effect(
					Tag.Session,
					Effect.suspend(() => {
						const index = attempts++;
						const shouldSucceed = outcomes[index] ?? true;
						if (!shouldSucceed) {
							return Effect.fail(Transport.make({ message: `load-${index}` }));
						}
						cachedIndex = index;
						return Effect.succeed(quiet(() => Effect.succeed(view(`session-${index}`))));
					})
				)
			)
		).pipe(Scope.provide(scope));
		const session = Context.get(built, Tag.Session);
		let firstSuccessAttempt = -1;
		for (let i = 0; i < outcomes.length; i += 1) {
			const result = yield* Effect.result(session.run([]));
			if (firstSuccessAttempt === -1) {
				if (outcomes[i] === true) {
					firstSuccessAttempt = i;
					expect(Result.isSuccess(result)).toBe(true);
					if (Result.isSuccess(result)) expect(result.success.status.note).toBe(`session-${i}`);
				} else {
					expect(Result.isFailure(result)).toBe(true);
				}
			} else {
				expect(Result.isSuccess(result)).toBe(true);
				if (Result.isSuccess(result)) expect(result.success.status.note).toBe(`session-${firstSuccessAttempt}`);
			}
		}
		const expectedAttempts = firstSuccessAttempt === -1 ? outcomes.length : firstSuccessAttempt + 1;
		expect(attempts).toBe(expectedAttempts);
		if (firstSuccessAttempt !== -1) expect(cachedIndex).toBe(firstSuccessAttempt);
		yield* Scope.close(scope, Exit.void);
	}));

	it('enforces scoped-free EngineSession.run and Session.lazy layer types at compile time', () => {
		expectTypeOf<Tag.EngineSession['run']>().returns.toEqualTypeOf<Effect.Effect<View, Failure>>();
		expectTypeOf<Tag.EngineSession['search']>().returns.toEqualTypeOf<Effect.Effect<ReadonlyArray<Suggestion>, Failure>>();
		expectTypeOf(Tag.Session.lazy).toEqualTypeOf<
			<R>(layer: Layer.Layer<Tag.Session, Failure, R>) => Layer.Layer<Tag.Session, never, R>
		>();
		expect(typeof Tag.Session.lazy).toBe('function');
	});
});

describe('the fixtures', () => {
	const views = Arr.map(Rec.values(scenes), (each) => sceneView(each));
	const rows = Arr.flatMap(views, (each) => each.table.rows);
	const questionKind = (each: View) => each.question?._tag ?? 'none';
	const hasSource = (list: View['lists'][number]) => (list.source?.size ?? 0) > 0;
	const zoneOrder = { yours: 0, sure: 1, doubt: 2, out: 3 };
	it('cover every phase, question kind, zone and exception in the contract', () => {
		const phases = new Set(Arr.map(views, (each) => each.status.phase));
		expect(Arr.sort(phases, Str.Order)).toEqual(
			Arr.sort(['asking', 'empty', 'error', 'guessed', 'naming', 'nothing', 'reading'] satisfies ReadonlyArray<Phase>, Str.Order)
		);
		expect(new Set(Arr.map(views, (each) => questionKind(each)))).toEqual(new Set(['thing', 'rule', 'closing', 'none']));
		expect(new Set(Arr.map(rows, (row) => row.zone))).toEqual(new Set(['yours', 'sure', 'doubt', 'out']));
		expect(new Set(Arr.map(rows, (row) => row.exception))).toEqual(new Set([undefined, 'added', 'dropped']));
		expect(Arr.some(views, (each) => each.status.slow !== undefined)).toBe(true);
		expect(Arr.some(views, (each) => each.table.more > 0)).toBe(true);
		expect(Arr.some(views, (each) => each.query !== null)).toBe(true);
		expect(Arr.some(views, (each) => Arr.some(each.lists, (list) => hasSource(list)))).toBe(true);
		expect(new Set(Arr.map(rows, (row) => row.only))).toEqual(new Set([undefined, 'wikidata', 'wikipedia']));
		expect(Arr.some(rows, (row) => 'image' in row)).toBe(false);
		expect(Arr.some(rows, (row) => 'credit' in row)).toBe(false);
		expect(Arr.some(rows, (row) => Arr.some(row.cells, (cell) => Option.exists(Option.fromUndefinedOr(cell.url), (url) => Str.includes(url, '$'))))).toBe(true);
	});
	it('keep every row as wide as the header and sorted by zone', () => {
		for (const each of views) {
			for (const row of each.table.rows) expect(row.cells.length).toBe(each.table.columns.length - 1);
			const zones = Arr.map(each.table.rows, (row) => zoneOrder[row.zone]);
			expect(zones).toEqual(Arr.sort(zones, Num.Order));
		}
	});
	it('turn a typed detail into a column, and say so when no column holds it', () => {
		const labels = (name: string) => Arr.map(sceneView(scene(name)).table.columns, (column) => column.label);
		expect(labels('bare')).toEqual(['Film']);
		expect(labels('stray')).toEqual(['Film', 'Release year']);
		expect(sceneView(scene('stray')).status.note).toBe('I found no column that holds “Sigourney Weaver” for Alien.');
		expect(Arr.map(sceneView(scene('bare')).table.offered, (column) => column.label)).toContain('publication date');
	});
	it('let a row answer: "On my list" makes it sure and "Remove" takes it out', () => {
		const answered = sceneView(scene('confirmed')).table.rows;
		expect(Arr.findFirst(answered, (row) => row.id === 'Q192686')).toMatchObject(Option.some({ zone: 'sure' }));
		expect(Arr.findFirst(answered, (row) => row.id === 'Q18547944')).toMatchObject(Option.some({ zone: 'out', exception: 'dropped' }));
	});
	it('say what an answer changed', () => {
		const changed = viewOf(scene('small').commands);
		expect(changed.change?.text).toBe(
			'No to Gladiator. My guess changed to films directed by Ridley Scott that are in the National Film Registry and 36 rows left the table.'
		);
		expect(changed.change?.left.length).toBe(36);
	});
});

describe('the table rows', () => {
	const row = (id: `Q${number}`, zone: 'sure' | 'doubt') => ({ id, label: id, description: '', chance: 0.5, zone, cells: [] });
	const marked = (entry: Readonly<ReturnType<typeof mergeRows>[number]>) => `${entry.id}${entry.leaving ? ' leaving' : ''}`;
	it('keep a ruled-out row in place for one fold and keep rows in doubt in their old order', () => {
		const shownRows = mergeRows([], [row('Q1', 'sure'), row('Q2', 'doubt'), row('Q3', 'doubt'), row('Q4', 'doubt')]);
		const next = mergeRows(shownRows, [row('Q1', 'sure'), row('Q4', 'sure'), row('Q3', 'doubt'), row('Q2', 'doubt'), row('Q5', 'doubt')]);
		expect(Arr.map(next, (entry) => entry.id)).toEqual(['Q1', 'Q4', 'Q2', 'Q3', 'Q5']);
		const after = mergeRows(next, [row('Q1', 'sure'), row('Q3', 'doubt')]);
		expect(Arr.map(after, (entry) => marked(entry))).toEqual(['Q1', 'Q4 leaving', 'Q2 leaving', 'Q3', 'Q5 leaving']);
	});
});

describe('the words', () => {
	it('never round an uncertain chance to certain', () => {
		expect(inTen(0.996)).toBe('more than 9 in 10');
		expect(inTen(0.004)).toBe('less than 1 in 10');
		expect(inTen(0.82)).toBe('about 8 in 10');
	});
	it('announces known omissions even after confirmation, without presenting model scores as odds', () => {
		const picked = sceneView(scene('picked'));
		const text = announcement({ ...picked, status: { ...picked.status, limit: { _tag: 'unmatched', articles: 2 } } });
		expect(text).toContain('2 Wikipedia articles');
		expect(text).not.toMatch(/in 10|Your list is/u);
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
	const warning = 'I couldn’t check Wikipedia categories. Some entries may be missing.';
	/** How many times `text` says "Wikipedia categories". */
	const mentions = (text: string) => Arr.fromIterable(Str.matchAll(text, /Wikipedia categories/gu)).length;
	it('quotes commas and disarms formulas', () => {
		expect(toCsv(['a', 'b'], [['=1+2";=1+2', 'x, y']])).toBe('a,b\r\n"\'=1+2"";=1+2","x, y"');
	});
	it('gives one line per row with the Wikidata address last', () => {
		const { header, rows } = tableText(sceneView(scene('small')));
		expect(header).toEqual(['Film', 'Director', 'Release year', 'Group', 'Wikidata item']);
		expect(rows[0]).toEqual(['Alien', 'Ridley Scott', '1979', 'On your list', 'https://www.wikidata.org/wiki/Q103569']);
		expect(Arr.map(tableText(sceneView(scene('asking'))).rows, (row) => row[3])).toEqual([
			'On your list',
			'On your list',
			'Sure',
			...Arr.replicate('Maybe', 36)
		]);
		expect(rows.length).toBe(3);
		const linked = tableText(sceneView(scene('small')), true);
		expect(linked.header).toEqual(['Film', 'Director', 'Director Wikidata link', 'Release year', 'Release year Wikidata link', 'Group', 'Wikidata item']);
		expect(linked.rows[0]?.[4]).toBe('https://www.wikidata.org/wiki/Q103569#Q103569$05961385-F2BD-439F-BA3A-49E18AE36D65');
		expect(linked.rows[0]?.[2]).toMatch(/^https:\/\/www\.wikidata\.org\/wiki\/Q103569#/u);
	});
	it('reports a limited sample separately from a failed read', () => {
		const small = sceneView(scene('small'));
		const { rows } = tableText({ ...small, status: { ...small.status, limit: { _tag: 'sample', loaded: 3, total: 90 } } });
		expect(rows[0]?.at(-2)).toBe('Sample: 3/90');
	});
	it('keeps omitted rows, uncertain membership and unmatched articles distinct in one cell', () => {
		const small = sceneView(scene('small'));
		const { rows } = tableText({ ...small, table: { ...small.table, more: 12 },
			status: { ...small.status, partial: 'membership', limit: { _tag: 'unmatched', articles: 2 } } });
		expect(rows[0]?.at(-2)).toBe('Omitted: 12 rows; Unmatched: 2; I couldn’t check whether every example fits this list.');
	});
	it('drops only the repaired checks from the visible warning and export', () => {
		const picked = scene('picked');
		const pickedView = sceneView(picked);
		const machine = showing();
		const [running] = machine.step(machine.initial, { _tag: 'asked', ask: picked.commands });
		const [both] = machine.step(running, { _tag: 'viewed', done: true, view: {
			...pickedView, status: { ...pickedView.status, partial: 'list', gaps: ['categories', 'facts'] }
		} });
		expect(coverage(both.view.status)).toBe('I couldn’t check Wikipedia categories and facts on Wikidata. Some entries may be missing.');
		const [one] = machine.step(both, { _tag: 'repaired', view: {
			...pickedView, status: { ...pickedView.status, partial: 'list', gaps: ['categories'] }
		} });
		expect(coverage(one.view.status)).toBe(warning);
		expect(tableText(one.view).rows[0]?.at(-2)).toBe(coverage(one.view.status));
		const [done] = machine.step(one, { _tag: 'repaired', view: pickedView });
		expect(coverage(done.view.status)).toBe('');
		expect(tableText(done.view).header).not.toContain('List status');
	});
	it.each([false, true])('keeps uncertainty with each exported row (sources: %s)', (links) => {
		const asking = sceneView(scene('asking'));
		const { header, rows } = tableText({ ...asking, status: { ...asking.status, partial: 'list', gaps: ['categories'] } }, links);
		expect(header.at(-2)).toBe('List status');
		expect(Arr.every(rows, (row) => row.length === header.length)).toBe(true);
		expect(Arr.every(rows, (row) => row.at(-2) === warning)).toBe(true);
		expect(rows[2]?.at(-3)).toBe('Likely matches');
		for (const encode of [toCsv, toTsv]) expect(mentions(encode(header, rows))).toBe(rows.length);
	});
});

describe('the combobox', () => {
	const machine = combobox<string>();
	const empty = machine.initial;
	const step = (from: Box<string>, event: Event<string>) => machine.step(from, event);
	const play = (events: ReadonlyArray<Event<string>>, from: Box<string> = empty) => Arr.reduce(events, from, (box, event) => step(box, event)[0]);
	const typed = (text: string): Event<string> => ({ _tag: 'typed', text });
	const found = (query: string, ...items: ReadonlyArray<string>): Event<string> => ({ _tag: 'found', query, items: [...items] });

	/** A combobox, the query it last asked about and has no answer to, and whether it ever asked while another query was unanswered. */
	type World = { readonly box: Box<string>; readonly waiting: string | null; readonly doubled: boolean };
	const send = (world: World, event: Event<string>): World => {
		const [box, effects] = step(world.box, event);
		return Arr.reduce(effects, { ...world, box }, (next, effect) => Match.value(effect).pipe(
			Match.tag('search', ({ query }) => ({ ...next, waiting: query, doubled: next.doubled || next.waiting !== null })),
			Match.tag('unsearch', () => ({ ...next, waiting: null })),
			Match.orElse(() => next)
		));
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
	/** Every path of up to `depth` more moves from `world` that leaves the text unanswered or asks twice. */
	const broken = (world: World, path: ReadonlyArray<string>, depth: number): Array<string> => {
		const query = Str.trim(Arr.headNonEmpty(Str.split(world.box.text, ',')));
		const unanswered = query !== '' && world.box.answer?.query !== query && world.waiting !== query;
		if (unanswered || world.doubled) return [Arr.join(path, ', ')];
		if (depth === 0) return [];
		return Arr.flatMap(Rec.toEntries(moves), ([name, move]) => broken(move(world), [...path, name], depth - 1));
	};

	it.each([['ArrowDown', 1], ['ArrowUp', -1]] satisfies ReadonlyArray<readonly [string, number]>)('leaves %s to the input method during composition', (key, by) => {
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
		const unmatched = play([found('Tokyo'), found('Paris', 'Paris'), found('Berlin', 'Berlin')], waiting);
		expect(shown(unmatched)).toEqual({ query: 'Tokyo', items: [] });
		expect(step(unmatched, { _tag: 'picked', item: 'Berlin' })).toEqual([unmatched, []]);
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
			const down = Arr.replicate<Event<string>>({ _tag: 'stepped', by: 1 }, items.length);
			expect(Arr.map(down, (_, count) => play(Arr.take(down, count + 1), start).markedAt)).toEqual(Arr.makeBy(items.length, (at) => (at + 1) % items.length));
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
		expect(broken({ box: empty, waiting: null, doubled: false }, [], 5)).toEqual([]);
	});
});
