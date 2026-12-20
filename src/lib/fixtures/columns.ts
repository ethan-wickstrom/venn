import * as Arr from 'effect/Array';
import * as Fn from 'effect/Function';
import * as Str from 'effect/String';
import type { Cell, Column, PropertyId } from '../contract.ts';
import { things, type Example, type RecordedColumn, type RecordedThing } from './examples.ts';
import type { Folded } from './fold.ts';

const NAME_COLUMN: Readonly<Record<string, string>> = {
	film: 'Film',
	human: 'Person',
	'moon of Jupiter': 'Moon',
	'sovereign state': 'Sovereign state'
};

/** The values one recorded cell holds, as the person would type them. */
const valuesOf = (text: string): ReadonlyArray<string> => Str.split(Str.toLowerCase(text), ', ');

/** A link to the statement that holds `value`, or to the property when the recording has no anchor for it. */
const statementUrl = (thing: RecordedThing, property: string, value: string): string => {
	const anchors = thing.statements?.[property];
	const anchor = anchors?.[Str.split(value, ', ')[0]] ?? anchors?.[''];
	return `https://www.wikidata.org/wiki/${thing.id}#${anchor ?? property}`;
};

/** Whether the person typed one of this column's values beside a thing they named. */
const typedIn = (example: Example, folded: Folded, column: RecordedColumn): boolean => {
	const at = example.columns.indexOf(column);
	return Fn.pipe(folded.named, Arr.some((named) => {
		const held = valuesOf(things.get(named.id)?.thing.cells[at] ?? '');
		return Fn.pipe(named.cells, Arr.some((cell) => held.includes(Str.toLowerCase(Str.trim(cell)))));
	}));
};

const asColumn = (column: Readonly<{ label: string; property?: PropertyId }>, from: Column['from']): Column => {
	const named = from === 'typed' && column.label === 'publication date' ? { label: 'Release year', note: column.label } : { label: column.label };
	return column.property === undefined ? { key: column.label, ...named, from } : { key: column.property, ...named, property: column.property, from };
};

/** A recorded cell, cut to the value the person typed when they typed one. */
const keptCell = (example: Example, folded: Folded, thing: RecordedThing, column: RecordedColumn): Cell => {
	const every = thing.cells[example.columns.indexOf(column)] ?? '';
	const text = typedIn(example, folded, column) ? Str.split(every, ', ')[0] : every;
	const url = column.record ?? (column.property === undefined ? undefined : statementUrl(thing, column.property, text));
	return url !== undefined && url !== '' && text !== '' ? { text, url, source: column.source } : { text, source: column.source };
};

/** A cell for a column the person added, from the facts the recording holds for it. */
const addedCell = (thing: RecordedThing, column: Readonly<{ label: string; property: PropertyId }>): Cell => {
	const prefix = `${column.label}: `;
	const text = Fn.pipe(
		thing.has,
		Arr.filter((fact) => Str.startsWith(fact, prefix)),
		Arr.map((fact) => Str.slice(fact, prefix.length)),
		Arr.join(', ')
	);
	return text === '' ? { text, source: 'Wikidata' } : { text, url: statementUrl(thing, column.property, text), source: 'Wikidata' };
};

export interface Columns {
	readonly columns: ReadonlyArray<Column>;
	readonly cells: (thing: RecordedThing) => ReadonlyArray<Cell>;
	readonly offered: ReadonlyArray<Column>;
}

/** The table's columns for these commands, how to fill a thing's row, and the columns still on offer. */
export const columnsOf: {
	(folded: Folded): (example: Example) => Columns;
	(example: Example, folded: Folded): Columns;
} = Fn.dual(2, (example: Example, folded: Folded): Columns => {
	const kept = Fn.pipe(example.columns, Arr.filter((column) =>
		column.property === undefined
		|| (!folded.removed.includes(column.property) && (typedIn(example, folded, column) || folded.columns.includes(column.property)))));
	const added = Fn.pipe(example.offered, Arr.filter((column) => folded.columns.includes(column.property)));
	const offered = [
		...Fn.pipe(example.columns, Arr.filter((column) => !kept.includes(column))),
		...Fn.pipe(example.offered, Arr.filter((column) => !folded.columns.includes(column.property)))
	];
	return {
		columns: [
			{ key: 'name', label: NAME_COLUMN[example.classes[0] ?? ''] ?? 'Name', from: 'name' },
			...Fn.pipe(kept, Arr.map((column) => asColumn(column, typedIn(example, folded, column) ? 'typed' : 'offered'))),
			...Fn.pipe(added, Arr.map((column) => asColumn(column, 'offered')))
		],
		cells: (thing) => [
			...Fn.pipe(kept, Arr.map((column) => keptCell(example, folded, thing, column))),
			...Fn.pipe(added, Arr.map((column) => addedCell(thing, column)))
		],
		offered: Fn.pipe(offered, Arr.map((column) => asColumn(column, 'offered')))
	};
});
