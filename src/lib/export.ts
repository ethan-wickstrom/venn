import * as Arr from 'effect/Array';
import * as Fn from 'effect/Function';
import * as Match from 'effect/Match';
import * as Str from 'effect/String';
import type { View } from './contract.ts';
import { kept } from './view.ts';
import { groupLabel, sentenceCase, uncertainty } from './words.ts';

const NEEDS_QUOTES = /[",\r\n]/u;
// Cells a spreadsheet would run as a formula (OWASP, CSV injection). A leading quote makes them plain text.
const FORMULA_START = /^[=+\-@\t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/u;

function csvCell(value: string): string {
	const safe = FORMULA_START.test(value) ? `'${value}` : value;
	return NEEDS_QUOTES.test(safe) || safe !== value ? `"${Str.replaceAll(safe, '"', '""')}"` : safe;
}

type Rows = ReadonlyArray<ReadonlyArray<string>>;

/** RFC 4180 text: CRLF between records, quotes doubled inside quoted fields. */
export const toCsv: {
	(rows: Rows): (header: ReadonlyArray<string>) => string;
	(header: ReadonlyArray<string>, rows: Rows): string;
} = Fn.dual(2, (header: ReadonlyArray<string>, rows: Rows): string =>
	Fn.pipe(
		[header, ...rows],
		Arr.map((row) => Fn.pipe(row, Arr.map((cell) => csvCell(cell)), Arr.join(','))),
		Arr.join('\r\n')
	));

interface Text {
	header: Array<string>;
	rows: Array<Array<string>>;
}

function text({ table, status }: View, links: boolean): Text {
	const { limit } = status;
	const notes = Fn.pipe(
		[
			table.more > 0 ? `Omitted: ${table.more} rows` : '',
			limit === undefined ? '' : Match.value(limit).pipe(
				Match.tag('sample', ({ loaded, total }) => `Sample: ${loaded}/${total}`),
				Match.tag('unmatched', ({ articles }) => `Unmatched: ${articles}`),
				Match.exhaustive
			),
			uncertainty(status)
		],
		Arr.filter((note) => note !== ''),
		Arr.join('; ')
	);
	const data = table.columns.slice(1);
	const header = [
		sentenceCase(table.columns[0]?.label ?? 'Name'),
		...Fn.pipe(data, Arr.flatMap((column) => (links ? [sentenceCase(column.label), `${sentenceCase(column.label)} Wikidata link`] : [sentenceCase(column.label)]))),
		'Group',
		...(notes === '' ? [] : ['List status']),
		'Wikidata item'
	];
	const rows = Fn.pipe(kept(table.rows), Arr.map((row) => [
		row.label,
		...Fn.pipe(data, Arr.flatMap((_column, index) => {
			const cell = row.cells[index];
			return links ? [cell?.text ?? '', cell?.url ?? ''] : [cell?.text ?? ''];
		})),
		groupLabel(row.zone, status.partial),
		...(notes === '' ? [] : [notes]),
		`https://www.wikidata.org/wiki/${row.id}`
	]));
	return { header, rows };
}

/** The table as header and rows of plain text, with a link column beside each data column when `links` is set. */
export const tableText: {
	(links?: boolean): (view: View) => Text;
	(view: View, links?: boolean): Text;
} = Fn.dual(
	(args: { readonly length: number; readonly [index: number]: unknown }) => args.length === 2 || (args.length === 1 && typeof args[0] === 'object'),
	(view: View, links?: boolean): Text => text(view, links ?? false)
);

export const toTsv: {
	(rows: Rows): (header: ReadonlyArray<string>) => string;
	(header: ReadonlyArray<string>, rows: Rows): string;
} = Fn.dual(2, (header: ReadonlyArray<string>, rows: Rows): string => {
	const clean = (value: string) => (FORMULA_START.test(value) ? "'" : '') + Str.replaceAll(value, /[\t\r\n]+/gu, ' ');
	return Fn.pipe(
		[header, ...rows],
		Arr.map((row) => Fn.pipe(row, Arr.map((cell) => clean(cell)), Arr.join('\t'))),
		Arr.join('\n')
	);
});

export function fileName(title: string): string {
	const slug = Fn.pipe(
		Str.toLowerCase(title),
		Str.normalize('NFKD'),
		Str.replaceAll(/[^a-z0-9]+/gu, '-'),
		Str.replaceAll(/^-+|-+$/gu, ''),
		Str.slice(0, 60)
	);
	return `${slug === '' ? 'list' : slug}.csv`;
}
