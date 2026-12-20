import * as Arr from 'effect/Array';
import * as Fn from 'effect/Function';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Result from 'effect/Result';
import * as Str from 'effect/String';
import type { Command, List, Row, View, Zone } from '../contract.ts';
import { WDQS } from '../engine/wdqs.ts';
import { emptyView } from '../view.ts';
import { series } from '../words.ts';
import { columnsOf, type Columns } from './columns.ts';
import { asThing, plural, things, type Example, type RecordedState, type RecordedThing } from './examples.ts';
import { fold, type Folded } from './fold.ts';
import { questionOf } from './question.ts';
import { sharedFacts } from './shared.ts';
import { standingOf, type Standing } from './standing.ts';

const ZONE_ORDER: Readonly<Record<Zone, number>> = { yours: 0, sure: 1, doubt: 2, out: 3 };
const byZoneThenChance = Order.combine(
	Order.mapInput(Order.Number, (row: Row) => ZONE_ORDER[row.zone]),
	Order.flip(Order.mapInput(Order.Number, (row: Row) => row.chance))
);

const listsOf = (standing: Standing): Array<List> => Fn.pipe(
	standing.ordered,
	Arr.map((list): List => ({
		key: list.key,
		title: list.title,
		size: list.size,
		loaded: standing.loadedOf(list),
		chance: standing.chanceOf(list),
		inside: Fn.pipe(
			standing.ordered,
			Arr.filter((other) => other !== list && Fn.pipe(other.facts, Arr.every((fact) => list.facts.includes(fact)))),
			Arr.map((other) => other.key)
		),
		...(list.source === undefined ? {} : { source: list.source })
	}))
);

/** A recorded row as the table shows it after the person's answers, picks and exceptions. */
const rowOf = (standing: Standing, cells: Columns['cells'], row: RecordedState['rows'][number], thing: RecordedThing): Row => {
	const { folded, moved, top, walked } = standing;
	if (folded.dropped.includes(row.id)) return { ...asThing(thing), chance: 0, zone: 'out', exception: 'dropped', cells: cells(thing) };
	const named = Fn.pipe(folded.named, Arr.some((entry) => entry.id === row.id));
	const zone: Zone = named ? 'yours' : moved || row.zone === 'yours' || walked.confirmed.includes(row.id) ? 'sure' : row.zone;
	const members = top.members;
	const only: Pick<Row, 'only'> = members !== undefined && !members.includes(row.id) ? { only: 'wikidata' } : {};
	return { ...asThing(thing), chance: zone === 'doubt' ? row.chance : 1, zone, ...only, cells: cells(thing) };
};

const rowsOf = (standing: Standing, { columns, cells }: Columns): Array<Row> => {
	const { example, folded, moved, top, walked, indexOf, chanceOf } = standing;
	const recorded = Fn.pipe(
		walked.state.rows,
		Arr.filter((row) => (!moved || row.in.includes(indexOf(top))) && !walked.denied.includes(row.id)),
		Arr.flatMap((row) => Option.match(Option.fromNullishOr(things.get(row.id)), {
			onNone: () => [],
			onSome: (known) => [rowOf(standing, cells, row, known.thing)]
		}))
	);
	const settled = folded.picked !== null || moved || walked.state.ask === null;
	const extras = Fn.pipe(
		example.extras[top.key] ?? [],
		Arr.filter((extra) => !folded.dropped.includes(extra.id)),
		Arr.map((extra): Row => ({
			...asThing(extra),
			chance: settled ? 1 : chanceOf(top),
			zone: settled ? 'sure' : 'doubt',
			only: 'wikipedia',
			cells: Fn.pipe(columns, Arr.drop(1), Arr.map(() => ({ text: '', source: 'Wikipedia' })))
		}))
	);
	const added = Arr.reduce(folded.missing, [...recorded, ...extras], (rows: ReadonlyArray<Row>, id): ReadonlyArray<Row> => {
		const known = things.get(id);
		if (known === undefined || Fn.pipe(rows, Arr.some((row) => row.id === id))) return rows;
		return [...rows, { ...asThing(known.thing), chance: 1, zone: 'sure', exception: 'added', cells: cells(known.thing) }];
	});
	return Arr.sort(added, byZoneThenChance);
};

/** A cell the person typed that no recorded column holds, or else how much of the list the table shows. */
const noteOf = (standing: Standing, rows: ReadonlyArray<Row>, settled: boolean): string => {
	const stray = Fn.pipe(standing.folded.named, Arr.flatMap((entry) => {
		const thing = things.get(entry.id)?.thing;
		if (thing === undefined) return [];
		const held = Fn.pipe(thing.cells, Arr.flatMap((cell) => Str.split(Str.toLowerCase(cell), ', ')));
		return Fn.pipe(
			entry.cells,
			Arr.filter((cell) => !held.includes(Str.toLowerCase(Str.trim(cell)))),
			Arr.map((cell) => ({ cell, label: thing.label }))
		);
	}));
	const loaded = standing.loadedOf(standing.top);
	const shown = Fn.pipe(rows, Arr.filter((row) => row.zone !== 'doubt')).length;
	return Option.match(Arr.head(stray), {
		onSome: (first) => `I found no column that holds “${first.cell}” for ${first.label}.`,
		onNone: () => {
			if (standing.top.size > loaded) return `This list has ${plural(standing.top.size, 'member', 'members')}. I show the ${loaded.toLocaleString('en')} best known.`;
			return standing.top.size > shown && settled ? `Wikidata counts ${plural(standing.top.size, 'member', 'members')}. I hold ${shown.toLocaleString('en')} of them.` : '';
		}
	});
};

const viewAt = (standing: Standing): View => {
	const { example, folded, named, lead, moved, kept, top, walked } = standing;
	const columns = columnsOf(example, folded);
	const rows = rowsOf(standing, columns);
	const ids = Arr.dedupe(Fn.pipe(rows, Arr.filter((row) => row.zone !== 'out'), Arr.map((row) => row.id)));
	const question = questionOf(standing, { rows, ids });
	const settled = question === null || question._tag === 'closing';
	const values = Fn.pipe(ids, Arr.map((id) => `wd:${id}`), Arr.join(' '));
	const sparql = `SELECT ?item ?itemLabel WHERE {\n  VALUES ?item { ${values} }\n  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }\n}`;
	const other = moved ? walked.state.other / (kept + walked.state.other) : walked.state.other;
	return {
		status: { phase: settled ? 'guessed' : 'asking', note: noteOf(standing, rows, settled) },
		named: Fn.pipe(named, Arr.map((thing) => asThing(thing))),
		shared: sharedFacts(example, named, walked.state),
		lists: listsOf(standing),
		other: Option.isSome(lead) ? 0 : other,
		guess: top.key,
		question,
		table: { columns: columns.columns, rows, offered: columns.offered, more: moved ? 0 : walked.state.more },
		change: null,
		query: settled ? { sparql, url: `${WDQS}/#${encodeURIComponent(sparql)}` } : null
	};
};

/** The View for named things that share one example: a candidate list, or why none fits the answers. */
const standingView = (example: Example, folded: Folded, named: Arr.NonEmptyReadonlyArray<RecordedThing>): View =>
	Result.match(standingOf(example, folded, named), {
		onFailure: (walked) => ({
			...emptyView,
			status: { phase: 'nothing', note: 'I can’t find a list that fits your answers. Name one more thing on your list.' },
			named: Fn.pipe(named, Arr.map((thing) => asThing(thing))),
			shared: sharedFacts(example, named, walked.state)
		}),
		onSuccess: (standing) => viewAt(standing)
	});

/** The View the recording holds for these commands, without the sentence that compares it to the one before. */
export const still = (commands: ReadonlyArray<Command>): View => {
	const folded = fold(commands);
	if (folded.named.length === 0) return emptyView;
	const known = Arr.getSomes(Fn.pipe(folded.named, Arr.map((named) => Option.fromNullishOr(things.get(named.id)))));
	const named = Fn.pipe(known, Arr.map((entry) => entry.thing));
	const example = Arr.head(known).pipe(Option.map((entry) => entry.example), Option.getOrUndefined);
	const together = known.length === folded.named.length && Fn.pipe(known, Arr.every((entry) => entry.example === example));
	if (example === undefined || !together || !Arr.isReadonlyArrayNonEmpty(named)) {
		return {
			...emptyView,
			status: {
				phase: 'nothing',
				note: `${series(Fn.pipe(named, Arr.map((thing) => thing.label)))} share only facts too general to make a list. Name one more thing from your list.`
			},
			named: Fn.pipe(named, Arr.map((thing) => asThing(thing)))
		};
	}
	if (named.length === 1) {
		const only = Arr.headNonEmpty(named);
		return {
			...emptyView,
			status: { phase: 'naming', note: `I read ${plural(only.has.length, 'fact', 'facts')} about ${only.label}.` },
			named: [asThing(only)],
			shared: sharedFacts(example, named, null)
		};
	}
	return standingView(example, folded, named);
};
