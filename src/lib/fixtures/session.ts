import * as Match from 'effect/Match';
import { WDQS } from '../engine/wdqs.ts';
import type {
	Answer,
	Cell,
	Column,
	Command,
	ItemId,
	List,
	ListKey,
	Outcome,
	PropertyId,
	Question,
	Row,
	Suggestion,
	Thing,
	View,
	Zone
} from '../contract.ts';
import type { Session } from '../serve.ts';
import { emptyView } from '../view.ts';
import { inTen, phrase, series } from '../words.ts';
import recorded from './recorded.json' with { type: 'json' };

interface RecordedThing extends Thing {
	fame: number;
	cells: string[];
	has: string[];
	statements?: Record<string, Record<string, string>>;
}
interface RecordedList {
	key: ListKey;
	title: string;
	size: number;
	whole: boolean;
	chance: number;
	facts: string[];
	source?: { label: string; url: string; size?: number };
	members?: ItemId[];
}
interface RecordedState {
	lists: RecordedList[];
	other: number;
	ask: ItemId | null;
	note: string;
	more: number;
	facts: string[];
	rows: { id: ItemId; zone: Zone; chance: number; in: number[] }[];
}
interface RecordedColumn {
	label: string;
	property?: PropertyId;
	from: 'typed' | 'offered';
	source: string;
	record?: string;
}
interface Example {
	name: string;
	classes: string[];
	start: ItemId[];
	columns: RecordedColumn[];
	offered: { label: string; property: PropertyId }[];
	shared: Record<string, string>;
	extras: Record<ListKey, Thing[]>;
	things: RecordedThing[];
	states: Record<string, RecordedState>;
}

const examples = (recorded as unknown as { examples: Example[] }).examples;
const things = new Map<ItemId, { example: Example; thing: RecordedThing }>();
for (const example of examples)
	for (const thing of example.things) if (!things.has(thing.id)) things.set(thing.id, { example, thing });

const NAME_COLUMN: Record<string, string> = {
	film: 'Film',
	human: 'Person',
	'moon of Jupiter': 'Moon',
	'sovereign state': 'Sovereign state'
};
const CODE: Record<Answer, string> = { yes: 'y', no: 'n', unsure: '' };
const WORD: Record<Answer, string> = { yes: 'Yes', no: 'No', unsure: 'Not sure' };
const ZONE_ORDER: Record<Zone, number> = { yours: 0, sure: 1, doubt: 2, out: 3 };

const asThing = ({ id, label, description }: Thing): Thing => ({ id, label, description });

const statementUrl = (thing: RecordedThing, property: string, value: string): string => {
	const anchors = thing.statements?.[property];
	const anchor = anchors?.[value.split(', ')[0] ?? ''] ?? anchors?.[''];
	return `https://www.wikidata.org/wiki/${thing.id}#${anchor ?? property}`;
};

const plural = (count: number, one: string, many: string) => `${count.toLocaleString('en')} ${count === 1 ? one : many}`;


interface Folded {
	named: { id: ItemId; cells: string[] }[];
	answers: { thing: ItemId; value: Answer }[];
	forced: ListKey | null;
	excluded: Set<ListKey>;
	picked: ListKey | null;
	missing: ItemId[];
	dropped: Set<ItemId>;
	columns: Set<PropertyId>;
	removed: Set<PropertyId>;
}

function fold(commands: Command[]): Folded {
	const folded: Folded = {
		named: [],
		answers: [],
		forced: null,
		excluded: new Set(),
		picked: null,
		missing: [],
		dropped: new Set(),
		columns: new Set(),
		removed: new Set()
	};
	for (const command of commands) {
		Match.value(command).pipe(
			Match.discriminator('t')('name', (command) => {
				if (!folded.named.some((named) => named.id === command.id))
					folded.named.push({ id: command.id, cells: command.cells ?? [] });
			}),
			Match.discriminator('t')('unname', (command) => {
				folded.named = folded.named.filter((named) => named.id !== command.id);
			}),
			Match.discriminator('t')('answer', (command) => {
				folded.answers = folded.answers.filter((answer) => answer.thing !== command.thing);
				folded.answers.push({ thing: command.thing, value: command.value });
			}),
			Match.discriminator('t')('rule', (command) => {
				if (command.value === 'yes') folded.forced = command.list;
				else if (command.value === 'no') {
					folded.excluded.add(command.list);
					if (folded.forced === command.list) folded.forced = null;
					if (folded.picked === command.list) folded.picked = null;
				}
			}),
			Match.discriminator('t')('pick', (command) => {
				folded.picked = command.list;
				folded.excluded.delete(command.list);
			}),
			Match.discriminator('t')('missing', (command) => {
				if (!folded.missing.includes(command.id)) folded.missing.push(command.id);
				folded.dropped.delete(command.id);
			}),
			Match.discriminator('t')('drop', (command) => {
				folded.dropped.add(command.id);
				folded.missing = folded.missing.filter((id) => id !== command.id);
			}),
			Match.discriminator('t')('column', (command) => {
				folded.columns.add(command.property);
				folded.removed.delete(command.property);
			}),
			Match.discriminator('t')('uncolumn', (command) => {
				folded.columns.delete(command.property);
				folded.removed.add(command.property);
			}),
			Match.exhaustive
		);
	}
	return folded;
}

function sharedFacts(example: Example, named: RecordedThing[], state: RecordedState | null) {
	const defining = new Set(state ? state.lists.flatMap((list) => list.facts) : []);
	const counts = new Map<string, number>();
	for (const thing of named) for (const fact of thing.has) counts.set(fact, (counts.get(fact) ?? 0) + 1);
	return [...counts]
		.filter(([, count]) => named.length === 1 || count >= 2)
		.sort(
			([a, countA], [b, countB]) =>
				countB - countA || Number(defining.has(b)) - Number(defining.has(a)) || Number(a.includes(': ')) - Number(b.includes(': '))
		)
		.map(([fact, count]) => ({ label: example.shared[fact] ?? fact, count }));
}

function typedIn(example: Example, folded: Folded, column: RecordedColumn): boolean {
	const at = example.columns.indexOf(column);
	return folded.named.some((named) => {
		const held = (things.get(named.id)?.thing.cells[at] ?? '').toLowerCase().split(', ');
		return named.cells.some((cell) => held.includes(cell.trim().toLowerCase()));
	});
}

function columnsOf(example: Example, folded: Folded) {
	const kept = example.columns.filter(
		(column) =>
			!column.property ||
			(!folded.removed.has(column.property) && (typedIn(example, folded, column) || folded.columns.has(column.property)))
	);
	const added = example.offered.filter((column) => folded.columns.has(column.property));
	const offered = [
		...example.columns.filter((column) => !kept.includes(column)),
		...example.offered.filter((column) => !folded.columns.has(column.property))
	];
	const asColumn = (column: { label: string; property?: PropertyId }, from: Column['from']): Column => {
		const named = from === 'typed' && column.label === 'publication date' ? { label: 'Release year', note: column.label } : { label: column.label };
		return column.property ? { key: column.property, ...named, property: column.property, from } : { key: column.label, ...named, from };
	};
	const columns: Column[] = [
		{ key: 'name', label: NAME_COLUMN[example.classes[0] ?? ''] ?? 'Name', from: 'name' },
		...kept.map((column) => asColumn(column, typedIn(example, folded, column) ? 'typed' : 'offered')),
		...added.map((column) => asColumn(column, 'offered'))
	];
	const cells = (thing: RecordedThing): Cell[] => [
		...kept.map((column): Cell => {
			const every = thing.cells[example.columns.indexOf(column)] ?? '';
			const text = typedIn(example, folded, column) ? (every.split(', ')[0] ?? '') : every;
			const url = column.record ?? (column.property ? statementUrl(thing, column.property, text) : undefined);
			return url && text ? { text, url, source: column.source } : { text, source: column.source };
		}),
		...added.map((column): Cell => {
			const text = thing.has
				.filter((fact) => fact.startsWith(`${column.label}: `))
				.map((fact) => fact.slice(column.label.length + 2))
				.join(', ');
			return text
				? { text, url: statementUrl(thing, column.property, text), source: 'Wikidata' }
				: { text, source: 'Wikidata' };
		})
	];
	return { columns, cells, offered: offered.map((column) => asColumn(column, 'offered')) };
}

function still(commands: Command[]): View {
	const folded = fold(commands);
	if (folded.named.length === 0) return emptyView;

	const known = folded.named.map((named) => things.get(named.id)).filter((entry) => entry !== undefined);
	const named = known.map((entry) => entry.thing);
	const example = known[0]?.example;
	const together = example !== undefined && known.length === folded.named.length && known.every((entry) => entry.example === example);

	if (!example || !together) {
		return {
			...emptyView,
			status: {
				phase: 'nothing',
				note: `${series(named.map((thing) => thing.label))} share only facts too general to make a list. Name one more thing from your list.`
			},
			named: named.map((entry) => asThing(entry))
		};
	}
	if (named.length === 1) {
		const only = named[0]!;
		return {
			...emptyView,
			status: { phase: 'naming', note: `I read ${plural(only.has.length, 'fact', 'facts')} about ${only.label}.` },
			named: [asThing(only)],
			shared: sharedFacts(example, named, null)
		};
	}

	let path = '';
	let unsure = false;
	const confirmed = new Set<ItemId>();
	const denied = new Set<ItemId>();
	for (const answer of folded.answers) {
		const state = example.states[path];
		if (!state || state.ask !== answer.thing) {
			if (answer.value === 'yes') confirmed.add(answer.thing);
			else if (answer.value === 'no') denied.add(answer.thing);
			continue;
		}
		if (answer.value === 'unsure') unsure = true;
		else if (example.states[path + CODE[answer.value]]) {
			path += CODE[answer.value];
			unsure = false;
		}
	}
	const state = example.states[path]!;

	const recordedLists = state.lists.filter((list) => !folded.excluded.has(list.key));
	const lead = folded.picked ?? folded.forced;
	const leadList = lead ? recordedLists.find((list) => list.key === lead) : undefined;
	const ordered = leadList ? [leadList, ...recordedLists.filter((list) => list !== leadList)] : recordedLists;
	const moved = leadList !== undefined || recordedLists.length !== state.lists.length;
	const top = ordered[0];
	if (!top) {
		return {
			...emptyView,
			status: { phase: 'nothing', note: 'I can’t find a list that fits your answers. Name one more thing on your list.' },
			named: named.map((entry) => asThing(entry)),
			shared: sharedFacts(example, named, state)
		};
	}
	const rest = 1 - (leadList ? leadList.chance : 0);
	const leadChance = folded.picked ? 1 : 0.96;
	const kept = recordedLists.reduce((sum, list) => sum + list.chance, 0) || 1;
	const chanceOf = (list: RecordedList): number => {
		if (leadList) return list === leadList ? leadChance : ((1 - leadChance) * list.chance) / (rest || 1);
		return moved ? list.chance / (kept + state.other) : list.chance;
	};
	const index = (list: RecordedList) => state.lists.indexOf(list);
	const loadedOf = (list: RecordedList) =>
		list.whole ? list.size : state.rows.filter((row) => row.in.includes(index(list))).length;
	const lists: List[] = ordered.map((list) => ({
		key: list.key,
		title: list.title,
		size: list.size,
		loaded: loadedOf(list),
		chance: chanceOf(list),
		inside: ordered
			.filter((other) => other !== list && other.facts.every((fact) => list.facts.includes(fact)))
			.map((other) => other.key),
		...(list.source ? { source: list.source } : {})
	}));

	const { columns, cells, offered } = columnsOf(example, folded);
	const isNamed = (id: ItemId) => folded.named.some((entry) => entry.id === id);
	const rows: Row[] = state.rows
		.filter((row) => !moved || row.in.includes(index(top)))
		.filter((row) => !denied.has(row.id))
		.map((row): Row => {
			const thing = things.get(row.id)!.thing;
			if (folded.dropped.has(row.id)) return { ...asThing(thing), chance: 0, zone: 'out', exception: 'dropped', cells: cells(thing) };
			const zone: Zone = isNamed(row.id)
				? 'yours'
				: moved || row.zone === 'yours' || confirmed.has(row.id)
					? 'sure'
					: row.zone;
			const only = top.members && !top.members.includes(row.id) ? { only: 'wikidata' as const } : {};
			return { ...asThing(thing), chance: zone === 'doubt' ? row.chance : 1, zone, ...only, cells: cells(thing) };
		});
	const settledNow = folded.picked !== null || moved || !state.ask;
	for (const extra of example.extras[top.key] ?? []) {
		if (folded.dropped.has(extra.id)) continue;
		rows.push({
			...asThing(extra),
			chance: settledNow ? 1 : chanceOf(top),
			zone: settledNow ? 'sure' : 'doubt',
			only: 'wikipedia',
			cells: columns.slice(1).map(() => ({ text: '', source: 'Wikipedia' }))
		});
	}
	for (const id of folded.missing) {
		const entry = things.get(id);
		if (!entry || rows.some((row) => row.id === id)) continue;
		rows.push({ ...asThing(entry.thing), chance: 1, zone: 'sure', exception: 'added', cells: cells(entry.thing) });
	}
	rows.sort((a, b) => ZONE_ORDER[a.zone] - ZONE_ORDER[b.zone] || b.chance - a.chance);

	const ids = new Set(rows.filter((row) => row.zone !== 'out').map((row) => row.id));
	const outcomeAt = (target: RecordedState | undefined): Outcome => {
		const next = target?.lists[0];
		if (!target || !next)
			return { guess: top.key, guessTitle: top.title, guessSize: top.size, chance: chanceOf(top), rowsIn: 0, rowsOut: 0, done: false };
		const after = new Set(target.rows.map((row) => row.id));
		return {
			guess: next.key,
			guessTitle: next.title,
			guessSize: next.size,
			chance: next.chance,
			rowsIn: [...after].filter((id) => !ids.has(id)).length,
			rowsOut: [...ids].filter((id) => !after.has(id)).length,
			done: target.ask === null
		};
	};
	const memberOutcome = (list: RecordedList | undefined, chance: number): Outcome => {
		if (!list) return { guess: null, guessTitle: '', guessSize: 0, chance: 0, rowsIn: 0, rowsOut: rows.length, done: true };
		const members = new Set(state.rows.filter((row) => row.in.includes(index(list))).map((row) => row.id));
		return {
			guess: list.key,
			guessTitle: list.title,
			guessSize: list.size,
			chance,
			rowsIn: [...members].filter((id) => !ids.has(id)).length,
			rowsOut: [...ids].filter((id) => !members.has(id)).length,
			done: true
		};
	};

	let question: Question | null;
	const asked = state.ask ? things.get(state.ask)?.thing : undefined;
	if (folded.picked) question = null;
	else if (moved || !asked) question = { kind: 'closing', list: top.key, text: 'Is this your whole list?' };
	else if (unsure) {
		question = {
			kind: 'rule',
			list: top.key,
			text: `Is your list “${top.title}”?`,
			outcomes: {
				yes: memberOutcome(top, 0.96),
				no: memberOutcome(ordered[1], 0.8),
				unsure: { ...outcomeAt(undefined), done: false }
			}
		};
	} else {
		const row = state.rows.find((entry) => entry.id === asked.id);
		const holds = ordered.filter((list) => row?.in.includes(index(list)));
		const lacks = ordered.filter((list) => !row?.in.includes(index(list)));
		const why =
			holds[0] && lacks[0]
				? `Your answer tells ${phrase(holds[0].title)} apart from ${phrase(lacks[0].title)}.`
				: 'It is the best known thing I am unsure of.';
		question = {
			kind: 'thing',
			thing: asThing(asked),
			why,
			outcomes: {
				yes: outcomeAt(example.states[path + 'y']),
				no: outcomeAt(example.states[path + 'n']),
				unsure: outcomeAt(undefined)
			}
		};
	}

	const settled = question === null || question.kind === 'closing';
	const shown = rows.filter((row) => row.zone !== 'doubt').length;
	const stray = folded.named.flatMap((entry) => {
		const thing = things.get(entry.id)?.thing;
		const held = (thing?.cells ?? []).flatMap((cell) => cell.toLowerCase().split(', '));
		return entry.cells.filter((cell) => !held.includes(cell.trim().toLowerCase())).map((cell) => ({ cell, label: thing?.label }));
	});
	const note = stray[0]
		? `I found no column that holds “${stray[0].cell}” for ${stray[0].label}.`
		: top.size > loadedOf(top)
			? `This list has ${plural(top.size, 'member', 'members')}. I show the ${loadedOf(top).toLocaleString('en')} best known.`
			: top.size > shown && settled
				? `Wikidata counts ${plural(top.size, 'member', 'members')}. I hold ${shown.toLocaleString('en')} of them.`
				: '';
	const sparql = `SELECT ?item ?itemLabel WHERE {\n  VALUES ?item { ${[...ids].map((id) => `wd:${id}`).join(' ')} }\n  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }\n}`;

	return {
		status: { phase: settled ? 'guessed' : 'asking', note },
		named: named.map((entry) => asThing(entry)),
		shared: sharedFacts(example, named, state),
		lists,
		other: leadList ? 0 : moved ? state.other / (kept + state.other) : state.other,
		guess: top.key,
		question,
		table: { columns, rows, offered, more: moved ? 0 : state.more },
		change: null,
		query: settled ? { sparql, url: `${WDQS}/#${encodeURIComponent(sparql)}` } : null
	};
}

function changeOf(commands: Command[], view: View): View['change'] {
	const last = commands[commands.length - 1];
	if (!last || view.lists.length === 0) return null;
	const before = still(commands.slice(0, -1));
	if (before.lists.length === 0) return null;
	const was = new Set(before.table.rows.filter((row) => row.zone !== 'out').map((row) => row.id));
	const now = new Set(view.table.rows.filter((row) => row.zone !== 'out').map((row) => row.id));
	const joined = [...now].filter((id) => !was.has(id));
	const left = [...was].filter((id) => !now.has(id));
	const label = (id: ItemId) => things.get(id)?.thing.label ?? id;
	const guess = view.lists.find((list) => list.key === view.guess);
	const guessBefore = before.lists.find((list) => list.key === before.guess);

	const lead = Match.value(last).pipe(
		Match.discriminator('t')('answer', (last) => `${WORD[last.value]} to ${label(last.thing)}.`),
		Match.discriminator('t')('rule', (last) => `${WORD[last.value]} to the rule.`),
		Match.discriminator('t')('pick', () => ({ text: 'You said this is your list. The rows I was unsure of are settled.', joined, left })),
		Match.discriminator('t')('missing', (last) => `You added ${label(last.id)}.`),
		Match.discriminator('t')('drop', (last) => `You removed ${label(last.id)}.`),
		Match.discriminator('t')('name', (last) => `You named ${label(last.id)}.`),
		Match.discriminator('t')('unname', (last) => `You took back ${label(last.id)}.`),
		Match.discriminator('t')('column', () => ({ text: 'You added a column.', joined: [], left: [] })),
		Match.discriminator('t')('uncolumn', () => ({ text: 'You removed a column.', joined: [], left: [] })),
		Match.exhaustive
	);
	if (typeof lead !== 'string') return lead;
	const parts: string[] = [];
	if (guess && guessBefore && guess.key !== guessBefore.key) parts.push(`my guess changed to ${phrase(guess.title)}`);
	else if (guess && guessBefore) {
		const from = Math.round(guessBefore.chance * 10);
		const to = Math.round(guess.chance * 10);
		if (to !== from) parts.push(`my guess ${to > from ? 'rose' : 'fell'} to ${inTen(guess.chance)}`);
		else parts.push(`my guess stayed at ${inTen(guess.chance)}`);
	}
	const sureBefore = new Set(before.table.rows.filter((row) => row.zone !== 'doubt').map((row) => row.id));
	const sure = view.table.rows.filter((row) => row.zone !== 'doubt' && was.has(row.id) && !sureBefore.has(row.id)).length;
	if (left.length > 0) parts.push(`${plural(left.length, 'row', 'rows')} left the table`);
	if (joined.length > 0) parts.push(`${plural(joined.length, 'row', 'rows')} joined it`);
	if (sure > 0) parts.push(`I became sure of ${plural(sure, 'row', 'rows')}`);
	const body = parts.length > 0 ? ` ${parts.join(', ').replace(/, ([^,]*)$/, ' and $1')}.` : '';
	const sentence = body.charAt(1).toUpperCase() + body.slice(2);
	return { text: `${lead}${sentence ? ` ${sentence}` : ''}`, joined, left };
}

export function viewOf(commands: Command[]): View {
	const view = still(commands);
	return { ...view, change: changeOf(commands, view) };
}

export function readingView(commands: Command[], part: number): View {
	const folded = fold(commands);
	const named = folded.named.map((entry) => things.get(entry.id)?.thing).filter((thing) => thing !== undefined);
	const total = new Set(named.flatMap((thing) => thing.has)).size + named.length * 60;
	const read = Math.max(1, Math.round(total * part));
	const final = still(commands);
	const about = series(named.map((thing) => thing.label));
	return {
		...emptyView,
		status: {
			phase: 'reading',
			note:
				named.length > 1
					? `Reading what ${about} have in common. ${plural(read, 'fact', 'facts')} so far.`
					: `Reading about ${about}. ${plural(read, 'fact', 'facts')} so far.`,
			read: { stage: part > 0.5 ? 'testing' : 'shared', facts: final.shared.length, things: part > 0.5 ? final.table.rows.length + final.table.more : 0, lists: 0 }
		},
		named: named.map((entry) => asThing(entry)),
		shared: final.shared.slice(0, Math.round(final.shared.length * part))
	};
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function suggest(text: string, namedIds: ItemId[]): Suggestion[] {
	const needle = text.trim().toLowerCase();
	if (needle === '') return [];
	const named = namedIds.map((id) => things.get(id)).filter((entry) => entry !== undefined);
	const found: { suggestion: Suggestion; rank: number }[] = [];
	for (const { example, thing } of things.values()) {
		if (namedIds.includes(thing.id)) continue;
		const label = thing.label.toLowerCase();
		const match =
			label === needle ? 0 : label.startsWith(needle) ? 1 : label.split(/\s+/).some((word) => word.startsWith(needle)) ? 2 : -1;
		if (match < 0) continue;
		const facts =
			named.length > 0 && named.every((entry) => entry.example === example)
				? thing.has.filter((fact) => fact.includes(': ') && named.every((entry) => entry.thing.has.includes(fact)))
				: [];
		const shared = facts.slice(0, 2).map((fact) => example.shared[fact] ?? fact);
		found.push({
			suggestion: { ...asThing(thing), shared },
			rank: (shared.length > 0 ? 0 : 1e7) + match * 1e6 + label.length * 1e3 - Math.min(thing.fame, 999)
		});
	}
	return found
		.sort((a, b) => a.rank - b.rank)
		.slice(0, 7)
		.map((entry) => entry.suggestion);
}

export function createSession(options: { pace?: number } = {}): Session {
	const pace = options.pace ?? 240;
	return {
		async *run(commands) {
			const last = commands[commands.length - 1];
			const final = viewOf(commands);
			if (last?.t === 'name' && final.status.phase !== 'nothing') {
				for (const part of [0.2, 0.6, 1]) {
					yield readingView(commands, part);
					await wait(pace);
				}
			} else if (pace > 0) await wait(Math.min(pace, 30));
			yield final;
		},
		async search(text, named) {
			if (pace > 0) await wait(Math.min(pace, 40));
			return suggest(text, named);
		}
	};
}
