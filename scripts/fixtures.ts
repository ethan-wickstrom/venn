import * as BunRuntime from '@effect/platform-bun/BunRuntime';
import * as BunServices from '@effect/platform-bun/BunServices';
import * as Arr from 'effect/Array';
import * as Console from 'effect/Console';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Function from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Num from 'effect/Number';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Path from 'effect/Path';
import * as Rec from 'effect/Record';
import * as Ref from 'effect/Ref';
import * as S from 'effect/Schema';
import * as Str from 'effect/String';
import * as Struct from 'effect/Struct';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as HttpClient from 'effect/http/HttpClient';
import * as HttpClientRequest from 'effect/http/HttpClientRequest';
import * as HttpClientResponse from 'effect/http/HttpClientResponse';
import { SITE_AGENT as AGENT, SPARQL } from '../src/lib/engine/wdqs.ts';

const SOURCE = new URL('../../sketches/data.json', import.meta.url);
const TARGET = new URL('../src/lib/fixtures/recorded.json', import.meta.url);
const OFFLINE = process.argv.includes('--offline');
const WIKIPEDIA = 'https://en.wikipedia.org/w/api.php';

const PROPERTY: Readonly<Record<string, string>> = {
	director: 'P57',
	'publication date': 'P577',
	'date of birth': 'P569',
	'time of discovery or invention': 'P575',
	'country of origin': 'P495',
	'original language of film or TV show': 'P364',
	genre: 'P136',
	color: 'P462',
	'part of': 'P361',
	'member of': 'P463',
	'participant in': 'P1344',
	occupation: 'P106',
	'parent astronomical body': 'P397',
	'position held': 'P39',
	'award received': 'P166',
	'film editor': 'P1040',
	'diplomatic relation': 'P530'
};

const CLAUSE: Readonly<Record<string, (who: string) => string>> = {
	director: () => 'directed by $',
	'film editor': () => 'edited by $',
	'part of': () => 'in the $',
	'award received': (who) => `${who} received the $`,
	'participant in': (who) => `${who} took part in the $`,
	'member of': (who) => `${who} are members of the $`,
	'position held': (who) => `${who} held the position of $`,
	'nominated for': (who) => `${who} were nominated for the $`,
	'diplomatic relation': (who) => `${who} have diplomatic relations with $`,
	'parent astronomical body': (who) => `${who} orbit $`,
	'language used': () => 'where people use $'
};

const SHARED: Readonly<Record<string, string>> = {
	director: 'directed by $',
	'film editor': 'edited by $',
	'part of': 'part of the $',
	'award received': 'received the $',
	'participant in': 'took part in the $',
	'member of': 'member of the $',
	'position held': 'held the position of $',
	'country of origin': 'made in the $',
	'original language of film or TV show': 'made in $',
	occupation: 'worked as a $',
	'parent astronomical body': 'orbits $',
	genre: '$'
};

interface Kind {
	readonly noun: string;
	readonly who: string;
	readonly classes: ReadonlyArray<string>;
}

const KIND = {
	'Two films': { noun: 'Films', who: 'that', classes: ['film'] },
	'Three physicists': { noun: 'People', who: 'who', classes: ['human', 'part of group of humans'] },
	'Six moons': { noun: 'Moons', who: 'that', classes: ['moon of Jupiter', 'part of planetary system'] },
	'Two countries': { noun: 'Sovereign states', who: 'that', classes: ['sovereign state'] }
} satisfies Readonly<Record<string, Kind>>;

const CATEGORIES: Readonly<Record<string, string>> = {
	'director: Ridley Scott|film': 'Films directed by Ridley Scott',
	'moon of Jupiter': 'Moons of Jupiter'
};

const TITLES: Readonly<Record<string, string>> = {
	'award received: United Kingdom|director: Ridley Scott':
		'Films directed by Ridley Scott that won an award given in the United Kingdom',
	'director: Ridley Scott|film editor: Terry Rawlings': 'Films directed by Ridley Scott and edited by Terry Rawlings',
	'human|participant in: Brussels': 'People who took part in an event in Brussels',
	'part of group of humans|participant in: Brussels': 'People and groups who took part in an event in Brussels',
	'participant in: Group of Five': 'Sovereign states in the Group of Five',
	'participant in: BASIC countries': 'Sovereign states in the BASIC group',
	'member of: states with nuclear weapons|sovereign state': 'Sovereign states with nuclear weapons',
	'member of: BRICS|sovereign state': 'Sovereign states in BRICS',
	'member of: Shanghai Cooperation Organisation': 'Members of the Shanghai Cooperation Organisation'
};

// The sketch's recording: the input this script turns into fixtures.
const text = S.optionalKey(S.String);
const recordedState = S.Struct({
	lists: S.Array(S.Struct({ facts: S.Array(S.String), count: S.Finite, loaded: S.Boolean, share: S.Finite })),
	things: S.Array(S.Struct({
		id: S.String, name: S.String, about: text, fame: S.optionalKey(S.Finite), cells: S.String.pipe(S.Array, S.Array),
		has: S.Array(S.Int), mark: S.String, chance: S.Finite, in: S.Array(S.Finite)
	})),
	facts: S.Array(S.Struct({ text: S.String })), elsewhere: S.Finite, ask: S.NullOr(S.String),
	notes: S.Array(S.String), counts: S.Struct({ unsure: S.Finite })
}).check(S.makeFilter(
	(state) => Arr.every(state.things, (thing) => Arr.every(thing.has, (index) => index >= 0 && index < state.facts.length)),
	{ description: 'every fact a thing has is one of the state’s facts' }
));
const Recording = S.Struct({
	made: S.String,
	examples: S.Array(S.Struct({
		name: S.Literals(Struct.keys(KIND)),
		columns: S.Array(S.Struct({ header: S.String, property: text, offered: S.optionalKey(S.Boolean), source: S.String, record: text })),
		// Every example starts from the state at the empty path.
		states: S.Record(S.String, recordedState).check(S.makeFilter((states) => Rec.has(states, ''), { description: 'a start state' }))
	}))
});
type RecordedExample = (typeof Recording.Type)['examples'][number];
type RecordedState = typeof recordedState.Type;

// The fixtures the page replays.
const member = S.Struct({ id: S.String, label: S.String, description: S.String });
type Member = typeof member.Type;
const anchors = S.Record(S.String, S.Record(S.String, S.String));
type Anchors = typeof anchors.Type;
const thing = S.Struct({
	id: S.String, label: S.String, description: S.String, fame: S.Finite, cells: S.Array(S.String), has: S.Array(S.String),
	statements: S.optionalKey(anchors)
});
type Thing = typeof thing.Type;
const list = S.Struct({
	key: S.String, title: S.String, size: S.Finite, whole: S.Boolean, chance: S.Finite, facts: S.Array(S.String),
	source: S.optionalKey(S.Struct({ label: S.String, url: S.String, size: S.Finite })), members: S.String.pipe(S.Array, S.optionalKey)
});
type List = typeof list.Type;
const state = S.Struct({
	lists: S.Array(list), other: S.Finite, ask: S.NullOr(S.String), note: S.String, more: S.Finite, facts: S.Array(S.String),
	rows: S.Array(S.Struct({ id: S.String, zone: S.String, chance: S.Finite, in: S.Array(S.Finite) }))
});
type State = typeof state.Type;
const example = S.Struct({
	name: S.String,
	classes: S.Array(S.String),
	start: S.Array(S.String),
	columns: S.Array(S.Struct({
		label: S.String, property: S.optionalKey(S.String), from: S.Literals(['offered', 'typed']), source: S.String, record: S.optionalKey(S.String)
	})),
	offered: S.Array(S.Struct({ label: S.String, property: S.String })),
	extras: S.Record(S.String, S.Array(member)),
	shared: S.Record(S.String, S.String),
	things: S.Array(thing),
	states: S.Record(S.String, state)
});
type Example = typeof example.Type;
const Fixtures = S.Struct({ recorded: S.String, examples: S.Array(example) });

// WDQS and Action API answers, decoded where they enter.
const value = S.Struct({ value: S.String });
const label = S.optionalKey(value);
const StatementBinding = S.Struct({ item: value, property: value, statement: value, label });
const MemberBinding = S.Struct({ item: S.optionalKey(value), label, description: S.optionalKey(value) });
const Category = S.Struct({
	query: S.Struct({ pages: S.Array(S.Struct({
		pageprops: S.Struct({ wikibase_item: S.optionalKey(S.String) }).pipe(S.optionalKey)
	})) }).pipe(S.optionalKey),
	continue: S.optionalKey(S.Unknown), error: S.optionalKey(S.Unknown)
});

class RequestFailed extends S.TaggedError<RequestFailed, { readonly brand: unique symbol }>()('RequestFailed', { message: S.String }) {}
class FixturesKept extends S.TaggedError<FixturesKept, { readonly brand: unique symbol }>()('FixturesKept', { message: S.String }) {}

/**
 * Wikimedia requests, one at a time with a second before each. A 429 or 503 pauses the refresh: every later request
 * fails at once, and the run keeps the previous fixtures.
 */
class Wikimedia extends Context.Service<Wikimedia, {
	readonly send: (request: HttpClientRequest.HttpClientRequest) => Effect.Effect<HttpClientResponse.HttpClientResponse, RequestFailed>;
	readonly blocked: Effect.Effect<boolean>;
}>()('site/scripts/fixtures/Wikimedia') {
	static readonly layer = Layer.effect(Wikimedia, Effect.gen(function* () {
		const client = (yield* HttpClient.HttpClient).pipe(HttpClient.mapRequest(HttpClientRequest.setHeader('User-Agent', AGENT)));
		const blocked = yield* Ref.make(false);
		const send = Effect.fn('Wikimedia.send')(function* (request: HttpClientRequest.HttpClientRequest) {
			if (yield* Ref.get(blocked)) return yield* RequestFailed.make({ message: 'Fixture refresh paused' });
			yield* Effect.sleep('1 second');
			const response = yield* client.execute(request).pipe(
				Effect.timeout('25 seconds'),
				Effect.mapError((error) => RequestFailed.make({ message: error.message }))
			);
			if (response.status === 429 || response.status === 503) yield* Ref.set(blocked, true);
			if (!Num.between(response.status, { minimum: 200, maximum: 299 })) return yield* RequestFailed.make({ message: `HTTP ${response.status}` });
			return response;
		});
		return Wikimedia.of({ send, blocked: Ref.get(blocked) });
	})).pipe(Layer.provide(FetchHttpClient.layer));
}

const sparql = Effect.fnUntraced(function* <A, I>(binding: S.Codec<A, I>, query: string) {
	const wikimedia = yield* Wikimedia;
	const response = yield* wikimedia.send(HttpClientRequest.post(SPARQL).pipe(
		HttpClientRequest.setHeader('accept', 'application/sparql-results+json'),
		HttpClientRequest.bodyUrlParams({ query, timeout: '20s' })
	));
	const answer = yield* HttpClientResponse.schemaBodyJson(S.Struct({ results: S.Struct({ bindings: S.Array(binding) }) }))(response);
	return answer.results.bindings;
});

const values = (ids: ReadonlyArray<string>) => Function.pipe(ids, Arr.map((id) => `wd:${id}`), Arr.join(' '));
const tail = (iri: string) => Function.pipe(iri, Str.split('/'), Arr.lastNonEmpty);

/** A fact reads `property: value`; a class has no property. */
const split = (fact: string) => Option.map(Str.indexOf(fact, ': '), (at) => ({ property: Str.slice(fact, 0, at), value: Str.slice(fact, at + 2) }));
const article = (phrase: string) => Str.replace(phrase, /^the the /iu, 'the ');

function title(facts: ReadonlyArray<string>, kind: Kind) {
	const clauses: Array<string> = [];
	let noun = kind.noun;
	for (const fact of facts) {
		const parts = split(fact);
		if (Option.isNone(parts)) {
			if (fact === 'moon of Jupiter') noun = 'Moons of Jupiter';
			else if (fact === 'part of planetary system') clauses.push('that are part of a planetary system');
			continue;
		}
		const { property, value: object } = parts.value;
		clauses.push(article(Rec.get(CLAUSE, property).pipe(Option.match({
			onNone: () => `with ${property} ${object}`,
			onSome: (clause) => Str.replace(clause(kind.who), '$', object)
		}))));
	}
	const joined = Arr.map(clauses, (clause, index) => (index > 0 && !/^(?:that|who|where|with) /u.test(clause) ? `${kind.who} are ${clause}` : clause));
	return Function.pipe([noun, ...joined], Arr.join(' '), Str.replaceAll(/ (that|who) are (?:that|who) /gu, ' $1 '));
}

function shared(fact: string) {
	return Option.match(split(fact), {
		onNone: () => (fact === 'human' ? 'people' : Str.replace(fact, /^part of /u, 'part of a ') + (/^(?:film|sovereign state)$/u.test(fact) ? 's' : '')),
		onSome: ({ property, value: object }) => article(Rec.get(SHARED, property).pipe(Option.match({
			onNone: () => `${property} ${object}`,
			onSome: (template) => Str.replace(template, '$', object)
		})))
	});
}

/** Statement IDs for each thing's values of the given properties, keyed by property and then by value label. */
const anchorsOf = (bindings: ReadonlyArray<typeof StatementBinding.Type>) => {
	const found = new Map<string, Record<string, Record<string, string>>>();
	for (const binding of bindings) {
		const anchor = Str.replace(tail(binding.statement.value), '-', '$');
		const byProperty = found.get(tail(binding.item.value)) ?? {};
		const byValue = (byProperty[binding.property.value] ??= {});
		byValue[''] ??= anchor;
		if (binding.label !== undefined) byValue[binding.label.value] ??= anchor;
		found.set(tail(binding.item.value), byProperty);
	}
	return found;
};

const statements = Effect.fn('statements')(function* (ids: ReadonlyArray<string>, properties: ReadonlyArray<string>) {
	if (OFFLINE || !Arr.isReadonlyArrayNonEmpty(ids) || !Arr.isReadonlyArrayNonEmpty(properties)) return new Map<string, Anchors>();
	const pairs = Function.pipe(properties, Arr.map((property) => `(p:${property} ps:${property} "${property}")`), Arr.join(' '));
	return yield* sparql(StatementBinding,
		`SELECT ?item ?property ?statement ?label WHERE { VALUES ?item { ${values(ids)} } VALUES (?p ?ps ?property) { ${pairs} } ?item ?p ?statement . ?statement ?ps ?value . OPTIONAL { ?value rdfs:label ?label . FILTER(LANG(?label) = "en") } }`
	).pipe(
		Effect.map((bindings) => anchorsOf(bindings)),
		Effect.catch((error) => Console.error(`No statement IDs for this example: ${error.message}`).pipe(Effect.as(new Map<string, Anchors>())))
	);
});

const category = Effect.fn('category')(function* (name: string) {
	if (OFFLINE) return Option.none<ReadonlyMap<string, Member>>();
	const wikimedia = yield* Wikimedia;
	return yield* Effect.gen(function* () {
		const response = yield* wikimedia.send(HttpClientRequest.get(WIKIPEDIA).pipe(HttpClientRequest.setUrlParams({
			action: 'query', format: 'json', formatversion: '2', maxlag: '5', generator: 'categorymembers', gcmtitle: `Category:${name}`,
			gcmnamespace: '0', gcmlimit: 'max', prop: 'pageprops', ppprop: 'wikibase_item'
		})));
		const page = yield* HttpClientResponse.schemaBodyJson(Category)(response);
		// These two small fixture categories must fit in one page. Never publish a prefix as a whole category.
		if (page.error !== undefined || page.continue !== undefined || page.query === undefined) return yield* RequestFailed.make({ message: 'Incomplete category' });
		const ids = Function.pipe(
			page.query.pages,
			Arr.map((member) => Option.fromUndefinedOr(member.pageprops?.wikibase_item).pipe(Option.filter((id) => /^Q\d+$/u.test(id)))),
			Arr.getSomes
		);
		if (!Arr.isArrayNonEmpty(ids)) return Option.none<ReadonlyMap<string, Member>>();
		const bindings = yield* sparql(MemberBinding,
			`SELECT ?item ?label ?description WHERE { VALUES ?item { ${values(ids)} } OPTIONAL { ?item rdfs:label ?label . FILTER(LANG(?label) = "en") } OPTIONAL { ?item schema:description ?description . FILTER(LANG(?description) = "en") } }`
		);
		const members = new Map<string, Member>();
		for (const binding of bindings) {
			if (binding.item === undefined) continue;
			const id = tail(binding.item.value);
			members.set(id, { id, label: binding.label?.value ?? id, description: binding.description?.value ?? '' });
		}
		return Option.some<ReadonlyMap<string, Member>>(members);
	}).pipe(
		Effect.catch((error) => Console.error(`No category members for ${name}: ${error.message}`).pipe(Effect.as(Option.none<ReadonlyMap<string, Member>>())))
	);
});

const membersOf = Effect.fnUntraced(function* (name: string, categories: Map<string, ReadonlyMap<string, Member>>) {
	const cached = categories.get(name);
	if (cached !== undefined) return Option.some(cached);
	const fetched = yield* category(name);
	if (Option.isSome(fetched)) categories.set(name, fetched.value);
	return fetched;
});

const ZONE: Readonly<Record<string, string>> = { unsure: 'doubt', kept: 'sure' };

const thingOf = (thing: RecordedState['things'][number], state: RecordedState): Thing => ({
	id: thing.id,
	label: thing.name,
	description: thing.about ?? '',
	fame: thing.fame ?? 0,
	cells: Arr.map(thing.cells, (cell) => Arr.join(cell, ', ')),
	has: Arr.getSomes(Arr.map(thing.has, (index) => Option.map(Arr.get(state.facts, index), (fact) => fact.text)))
});

const stateOf = (state: RecordedState, kind: Kind): State => ({
	lists: Arr.map(state.lists, (list) => {
		const key = Function.pipe(list.facts, Arr.sort(Order.String), Arr.join('|'));
		return { key, title: Option.getOrElse(Rec.get(TITLES, key), () => title(list.facts, kind)), size: list.count, whole: list.loaded, chance: list.share, facts: list.facts };
	}),
	other: state.elsewhere,
	ask: state.ask,
	note: Option.getOrElse(Arr.head(state.notes), () => ''),
	more: Math.max(0, state.counts.unsure - Arr.countBy(state.things, (thing) => thing.mark === 'unsure')),
	facts: Arr.map(state.facts, (fact) => fact.text),
	rows: Arr.map(state.things, (thing) => ({
		id: thing.id,
		zone: Option.getOrElse(Rec.get(ZONE, thing.mark), () => thing.mark),
		chance: thing.chance,
		in: thing.in
	}))
});

/** Keeps the statement IDs whose values the thing shows. */
const anchored = (thing: Thing, own: Anchors): Thing => {
	const shown = new Set(['', ...Arr.flatMap(thing.cells, (cell) => Str.split(cell, ', ')), ...Arr.getSomes(Arr.map(thing.has, (fact) => Option.map(split(fact), (parts) => parts.value)))]);
	return { ...thing, statements: Rec.map(own, (byValue) => Rec.filter(byValue, (_anchor, shownValue) => shown.has(shownValue))) };
};

const exampleOf = Effect.fn('exampleOf')(function* (example: RecordedExample, categories: Map<string, ReadonlyMap<string, Member>>) {
	const kind = KIND[example.name];
	const things = new Map<string, Thing>();
	for (const state of Rec.values(example.states)) {
		for (const thing of state.things) if (!things.has(thing.id)) things.set(thing.id, thingOf(thing, state));
	}
	const start = example.states[''];
	if (start === undefined) return yield* FixturesKept.make({ message: `${example.name} has no start state` });
	const offered = Function.pipe(
		Arr.dedupe(Arr.getSomes(Arr.map(start.facts, (fact) => Option.map(split(fact.text), (parts) => parts.property)))),
		Arr.filter((property) => property !== 'diplomatic relation' && !Arr.some(example.columns, (column) => column.header === property)),
		Arr.map((property) => Option.map(Rec.get(PROPERTY, property), (id) => ({ label: property, property: id }))),
		Arr.getSomes
	);
	const properties = [
		...Function.pipe(
			example.columns,
			Arr.map((column) => Option.fromUndefinedOr(column.property).pipe(
				Option.orElse(() => Rec.get(PROPERTY, column.header)),
				Option.filter((property) => property !== '')
			)),
			Arr.getSomes
		),
		...Arr.map(offered, (column) => column.property)
	];

	const anchors = yield* statements([...things.keys()], properties);
	for (const [id, thing] of things) {
		const own = anchors.get(id);
		if (own !== undefined) things.set(id, anchored(thing, own));
	}

	const extras: Record<string, ReadonlyArray<Member>> = {};
	const states: Record<string, State> = {};
	for (const [path, recorded] of Rec.toEntries(example.states)) {
		const state = stateOf(recorded, kind);
		const lists: Array<List> = [];
		for (const list of state.lists) {
			const members = yield* Option.match(Rec.get(CATEGORIES, list.key), {
				onNone: () => Effect.succeed(Option.none<ReadonlyMap<string, Member>>()),
				onSome: (name) => membersOf(name, categories)
			});
			if (Option.isNone(members)) {
				lists.push(list);
				continue;
			}
			const name = Option.getOrElse(Rec.get(CATEGORIES, list.key), () => list.key);
			lists.push({
				...list,
				source: { label: `The Wikipedia category ${name}`, url: `https://en.wikipedia.org/wiki/Category:${Str.replaceAll(name, ' ', '_')}`, size: members.value.size },
				members: [...members.value.keys()]
			});
			extras[list.key] = Arr.filter([...members.value.values()], (member) => !things.has(member.id));
		}
		states[path] = { ...state, lists };
	}

	return {
		name: example.name,
		classes: kind.classes,
		start: Arr.getSomes(Arr.map(start.things, (thing) => (thing.mark === 'yours' ? Option.some(thing.id) : Option.none()))),
		columns: Arr.map(example.columns, (column) => ({
			label: column.header,
			...Option.fromUndefinedOr(column.property).pipe(
				Option.orElse(() => Rec.get(PROPERTY, column.header)),
				Option.match({ onNone: () => ({}), onSome: (property) => ({ property }) })
			),
			from: column.offered === true ? 'offered' : 'typed',
			source: column.source,
			...(column.record === undefined ? {} : { record: column.record })
		})),
		offered,
		extras,
		shared: Rec.fromEntries(Arr.map(Arr.dedupe(Arr.flatMap(Rec.values(example.states), (state) => Arr.map(state.facts, (fact) => fact.text))), (fact) => [fact, shared(fact)] as const)),
		things: [...things.values()],
		states
	} satisfies Example;
});

const main = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const source = yield* path.fromFileUrl(SOURCE);
	const target = yield* path.fromFileUrl(TARGET);
	const recording = yield* fs.readFileString(source).pipe(Effect.flatMap(S.decodeEffect(S.fromJsonString(Recording))));
	const categories = new Map<string, ReadonlyMap<string, Member>>();
	const examples = yield* Effect.forEach(recording.examples, (example) => exampleOf(example, categories), { concurrency: 1 });
	if (yield* (yield* Wikimedia).blocked) return yield* FixturesKept.make({ message: 'Wikimedia is busy. Keeping the previous fixtures.' });
	const json = yield* S.encodeEffect(S.fromJsonString(Fixtures))({ recorded: recording.made, examples });
	yield* fs.writeFileString(target, json);
	return yield* Console.log(Function.pipe(examples, Arr.map((example) => `${example.name}: ${example.things.length} things`), Arr.join('\n')));
});

BunRuntime.runMain(main.pipe(Effect.provide([Wikimedia.layer, BunServices.layer])));
