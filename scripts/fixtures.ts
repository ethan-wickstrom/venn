import { readFile, writeFile } from 'node:fs/promises';
import * as S from 'effect/Schema';
import { keys } from 'effect/Struct';
import { SITE_AGENT as AGENT, SPARQL } from '../src/lib/engine/wdqs.ts';

interface Kind {
	noun: string;
	who: string;
	classes: string[];
}

const term = S.Struct({ value: S.String });
const label = S.optionalKey(term);
const statement = S.Struct({ item: term, property: term, statement: term, label });
const member = S.Struct({ item: S.optionalKey(term), label, description: S.optionalKey(term) });
const decodeCategory = S.decodeUnknownSync(S.Struct({
	query: S.optionalKey(S.Struct({ pages: S.Array(S.Struct({
		pageprops: S.optionalKey(S.Struct({ wikibase_item: S.optionalKey(S.String) }))
	})) })),
	continue: S.optionalKey(S.Unknown), error: S.optionalKey(S.Unknown)
}));

type Anchors = Record<string, Record<string, string>>;

interface Member {
	id: string;
	label: string;
	description: string;
}

interface Thing {
	id: string;
	label: string;
	description: string;
	fame: number;
	cells: string[];
	has: string[];
	statements?: Anchors;
}
interface List {
	key: string;
	title: string;
	size: number;
	whole: boolean;
	chance: number;
	facts: string[];
	source?: { label: string; url: string; size: number };
	members?: string[];
}
interface State {
	lists: List[];
	other: number;
	ask: string | null;
	note: string;
	more: number;
	facts: string[];
	rows: { id: string; zone: string; chance: number; in: number[] }[];
}
interface Example {
	name: string;
	classes: string[];
	start: string[];
	columns: { label: string; property?: string; from: 'offered' | 'typed'; source: string; record?: string }[];
	offered: { label: string; property: string }[];
	extras: Record<string, Member[]>;
	shared: Record<string, string>;
	things: Thing[];
	states: Record<string, State>;
}

const SOURCE = new URL('../../sketches/data.json', import.meta.url);
const TARGET = new URL('../src/lib/fixtures/recorded.json', import.meta.url);
const OFFLINE = process.argv.includes('--offline');

const PROPERTY: Record<string, string> = {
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

const CLAUSE: Record<string, (who: string) => string> = {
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

const SHARED: Record<string, string> = {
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

const KIND = {
	'Two films': { noun: 'Films', who: 'that', classes: ['film'] },
	'Three physicists': { noun: 'People', who: 'who', classes: ['human', 'part of group of humans'] },
	'Six moons': { noun: 'Moons', who: 'that', classes: ['moon of Jupiter', 'part of planetary system'] },
	'Two countries': { noun: 'Sovereign states', who: 'that', classes: ['sovereign state'] }
} satisfies Record<string, Kind>;

const text = S.optionalKey(S.String);
const decodeRecording = S.decodeUnknownSync(S.fromJsonString(S.Struct({
	made: S.String,
	examples: S.Array(S.Struct({
		name: S.Literals(keys(KIND)),
		columns: S.Array(S.Struct({ header: S.String, property: text, offered: S.optionalKey(S.Boolean), source: S.String, record: text })),
		states: S.Record(S.String, S.Struct({
			lists: S.Array(S.Struct({ facts: S.mutable(S.Array(S.String)), count: S.Number, loaded: S.Boolean, share: S.Number })),
			things: S.Array(S.Struct({
				id: S.String, name: S.String, about: text, fame: S.optionalKey(S.Number), cells: S.Array(S.Array(S.String)),
				has: S.Array(S.Number), mark: S.String, chance: S.Number, in: S.mutable(S.Array(S.Number))
			})),
			facts: S.Array(S.Struct({ text: S.String })), elsewhere: S.Number, ask: S.NullOr(S.String),
			notes: S.Array(S.String), counts: S.Struct({ unsure: S.Number })
		}))
	}))
})));

const CATEGORIES: Record<string, string> = {
	'director: Ridley Scott|film': 'Films directed by Ridley Scott',
	'moon of Jupiter': 'Moons of Jupiter'
};

let blocked = false;
async function request(url: URL | string, init?: RequestInit) {
	if (blocked) throw new Error('Fixture refresh paused');
	await new Promise((resolve) => setTimeout(resolve, 1000));
	const response = await fetch(url, { ...init, signal: AbortSignal.timeout(25000), headers: { 'User-Agent': AGENT, ...init?.headers } });
	if (response.status === 429 || response.status === 503) blocked = true;
	return response;
}

const TITLES: Record<string, string> = {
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

const split = (fact: string) => {
	const at = fact.indexOf(': ');
	return at < 0 ? null : { property: fact.slice(0, at), value: fact.slice(at + 2) };
};

const article = (value: string) => value.replace(/^the the /i, 'the ');

function title(facts: string[], kind: Kind) {
	const clauses: string[] = [];
	let noun = kind.noun;
	for (const fact of facts) {
		const parts = split(fact);
		if (!parts) {
			if (fact === 'moon of Jupiter') noun = 'Moons of Jupiter';
			else if (fact === 'part of planetary system') clauses.push('that are part of a planetary system');
			continue;
		}
		const clause = CLAUSE[parts.property];
		clauses.push(
			article(
				clause
					? clause(kind.who).replace('$', parts.value)
					: `with ${parts.property} ${parts.value}`
			)
		);
	}
	const joined = clauses.map((clause, index) =>
		index > 0 && !/^(that|who|where|with) /.test(clause) ? `${kind.who} are ${clause}` : clause
	);
	return [noun, ...joined].join(' ').replace(/ (that|who) are (that|who) /g, ' $1 ');
}

function shared(fact: string) {
	const parts = split(fact);
	if (!parts) return fact === 'human' ? 'people' : fact.replace(/^part of /, 'part of a ') + (/^(film|sovereign state)$/.test(fact) ? 's' : '');
	const template = SHARED[parts.property];
	return article(template ? template.replace('$', parts.value) : `${parts.property} ${parts.value}`);
}

async function sparql<B extends S.ConstraintDecoder<unknown>>(binding: B, query: string) {
	const response = await request(SPARQL, {
		method: 'POST',
		headers: { accept: 'application/sparql-results+json', 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({ query, timeout: '20s' })
	});
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
	const decode = S.decodeUnknownSync(S.Struct({ results: S.Struct({ bindings: S.Array(binding) }) }));
	return decode(await response.json()).results.bindings;
}

const values = (ids: string[]) => ids.map((id) => `wd:${id}`).join(' ');
const tail = (iri: string) => iri.slice(iri.lastIndexOf('/') + 1);

async function statements(ids: string[], properties: string[]) {
	const found = new Map<string, Anchors>();
	if (OFFLINE || ids.length === 0 || properties.length === 0) return found;
	const pairs = properties.map((property) => `(p:${property} ps:${property} "${property}")`).join(' ');
	try {
		const bindings = await sparql(statement,
			`SELECT ?item ?property ?statement ?label WHERE { VALUES ?item { ${values(ids)} } VALUES (?p ?ps ?property) { ${pairs} } ?item ?p ?statement . ?statement ?ps ?value . OPTIONAL { ?value rdfs:label ?label . FILTER(LANG(?label) = "en") } }`
		);
		for (const binding of bindings) {
			const id = tail(binding.item.value);
			const anchor = tail(binding.statement.value).replace('-', '$');
			const byProperty: Anchors = found.get(id) ?? {};
			const byValue = (byProperty[binding.property.value] ??= {});
			byValue[''] ??= anchor;
			if (binding.label) byValue[binding.label.value] ??= anchor;
			found.set(id, byProperty);
		}
	} catch (error) {
		console.error(`No statement IDs for this example: ${error instanceof Error ? error.message : String(error)}`);
	}
	return found;
}

async function category(name: string) {
	if (OFFLINE) return null;
	try {
		const params = new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', maxlag: '5', generator: 'categorymembers', gcmtitle: `Category:${name}`, gcmnamespace: '0', gcmlimit: 'max', prop: 'pageprops', ppprop: 'wikibase_item' });
		const response = await request(`https://en.wikipedia.org/w/api.php?${params}`);
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		const page = decodeCategory(await response.json());
		// These two small fixture categories must fit in one page. Never publish a prefix as a whole category.
		if (page.error || page.continue || !page.query) throw new Error('Incomplete category');
		const ids = page.query.pages.map(p => p.pageprops?.wikibase_item).filter((id): id is string => !!id && /^Q\d+$/.test(id));
		if (!ids.length) return null;
		const bindings = await sparql(member,
			`SELECT ?item ?label ?description WHERE { VALUES ?item { ${values(ids)} } OPTIONAL { ?item rdfs:label ?label . FILTER(LANG(?label) = "en") } OPTIONAL { ?item schema:description ?description . FILTER(LANG(?description) = "en") } }`
		);
		const members = new Map<string, Member>();
		for (const binding of bindings) {
			if (!binding.item) continue;
			const id = tail(binding.item.value);
			members.set(id, { id, label: binding.label?.value ?? id, description: binding.description?.value ?? '' });
		}
		return members;
	} catch (error) {
		console.error(`No category members for ${name}: ${error instanceof Error ? error.message : String(error)}`);
		return null;
	}
}

const data = decodeRecording(await readFile(SOURCE, 'utf8'));
const examples: Example[] = [];
const categories: Record<string, Map<string, Member> | null> = {};

for (const example of data.examples) {
	const kind = KIND[example.name];
	const things = new Map<string, Thing>();
	const states: Record<string, State> = {};

	for (const [path, state] of Object.entries(example.states)) {
		const lists = state.lists.map((list) => {
			const key = [...list.facts].sort().join('|');
			return {
				key,
				title: TITLES[key] ?? title(list.facts, kind),
				size: list.count,
				whole: list.loaded,
				chance: list.share,
				facts: list.facts,
			};
		});
		for (const thing of state.things) {
			if (!things.has(thing.id)) {
				things.set(thing.id, {
					id: thing.id,
					label: thing.name,
					description: thing.about ?? '',
					fame: thing.fame ?? 0,
					cells: thing.cells.map((values) => values.join(', ')),
					has: thing.has.map((index) => state.facts[index].text)
				});
			}
		}
		states[path] = {
			lists,
			other: state.elsewhere,
			ask: state.ask,
			note: state.notes[0] ?? '',
			more: Math.max(0, state.counts.unsure - state.things.filter((thing) => thing.mark === 'unsure').length),
			facts: state.facts.map((fact) => fact.text),
			rows: state.things.map((thing) => ({
				id: thing.id,
				zone: thing.mark === 'unsure' ? 'doubt' : thing.mark === 'kept' ? 'sure' : thing.mark,
				chance: thing.chance,
				in: thing.in
			}))
		};
	}

	const offered = [...new Set(example.states[''].facts.map((fact) => split(fact.text)?.property))]
		.filter((property) => property !== undefined)
		.filter((property) => property && PROPERTY[property] && property !== 'diplomatic relation')
		.filter((property) => !example.columns.some((column) => column.header === property))
		.map((property) => ({ label: property, property: PROPERTY[property] }));
	const properties = [
		...example.columns.map((column) => column.property ?? PROPERTY[column.header]).filter(Boolean),
		...offered.map((column) => column.property)
	];

	const anchors = await statements([...things.keys()], properties);
	for (const thing of things.values()) {
		const own = anchors.get(thing.id);
		if (own) {
			const shown = new Set(['', ...thing.cells.flatMap((cell) => cell.split(', ')), ...thing.has.map((fact) => split(fact)?.value)]);
			thing.statements = Object.fromEntries(
				Object.entries(own).map(([property, byValue]) => [
					property,
					Object.fromEntries(Object.entries(byValue).filter(([value]) => shown.has(value)))
				])
			);
		}
	}

	const extras: Record<string, Member[]> = {};
	for (const state of Object.values(states)) {
		for (const list of state.lists) {
			const name = CATEGORIES[list.key];
			if (!name) continue;
			const members = (categories[name] ??= await category(name));
			if (!members) continue;
			list.source = {
				label: `The Wikipedia category ${name}`,
				url: `https://en.wikipedia.org/wiki/Category:${name.replaceAll(' ', '_')}`,
				size: members.size
			};
			list.members = [...members.keys()];
			extras[list.key] = [...members.values()].filter((member) => !things.has(member.id));
		}
	}

	const start = example.states[''];
	examples.push({
		name: example.name,
		classes: kind.classes,
		start: start.things.filter((thing) => thing.mark === 'yours').map((thing) => thing.id),
		columns: example.columns.map((column) => ({
			label: column.header,
			property: column.property ?? PROPERTY[column.header],
			from: column.offered ? 'offered' : 'typed',
			source: column.source,
			record: column.record
		})),
		offered,
		extras,
		shared: Object.fromEntries(
			[...new Set(Object.values(example.states).flatMap((state) => state.facts.map((fact) => fact.text)))].map(
				(fact) => [fact, shared(fact)]
			)
		),
		things: [...things.values()],
		states
	});
}

if (blocked) throw new Error('Wikimedia is busy. Keeping the previous fixtures.');
await writeFile(TARGET, JSON.stringify({ recorded: data.made, examples }));
console.log(
	examples
		.map((example) => `${example.name}: ${example.things.length} things`)
		.join('\n')
);
