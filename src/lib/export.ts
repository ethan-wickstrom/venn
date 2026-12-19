import * as Match from 'effect/Match';
import type { View } from './contract.ts';
import { kept } from './view.ts';
import { groupLabel, sentenceCase, uncertainty } from './words.ts';

const NEEDS_QUOTES = /[",\r\n]/;
// Cells a spreadsheet would run as a formula (OWASP, CSV injection). A leading quote makes them plain text.
const FORMULA_START = /^[=+\-@\t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/;

function csvCell(value: string): string {
	const safe = FORMULA_START.test(value) ? `'${value}` : value;
	return NEEDS_QUOTES.test(safe) || safe !== value ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** RFC 4180 text: CRLF between records, quotes doubled inside quoted fields. */
export function toCsv(header: string[], rows: string[][]): string {
	return [header, ...rows].map((row) => row.map((cell) => csvCell(cell)).join(',')).join('\r\n');
}

export function tableText({ table, status }: View, links = false): { header: string[]; rows: string[][] } {
	const { limit } = status;
	const notes = [
		table.more > 0 && `Omitted: ${table.more} rows`,
		limit && Match.value(limit).pipe(
			Match.discriminator('kind')('sample', ({ loaded, total }) => `Sample: ${loaded}/${total}`),
			Match.discriminator('kind')('unmatched', ({ articles }) => `Unmatched: ${articles}`),
			Match.exhaustive
		),
		uncertainty(status)
	].filter((value) => Boolean(value)).join('; ');
	const data = table.columns.slice(1);
	const header = [
		sentenceCase(table.columns[0]?.label ?? 'Name'),
		...data.flatMap((column) => (links ? [sentenceCase(column.label), `${sentenceCase(column.label)} Wikidata link`] : [sentenceCase(column.label)])),
		'Group',
		...(notes ? ['List status'] : []),
		'Wikidata item'
	];
	const rows = kept(table.rows).map((row) => [
		row.label,
		...data.flatMap((_, index) => {
			const cell = row.cells[index];
			return links ? [cell?.text ?? '', cell?.url ?? ''] : [cell?.text ?? ''];
		}),
		groupLabel(row.zone, status.partial),
		...(notes ? [notes] : []),
		`https://www.wikidata.org/wiki/${row.id}`
	]);
	return { header, rows };
}

export function toTsv(header: string[], rows: string[][]): string {
	const clean = (value: string) => (FORMULA_START.test(value) ? "'" : '') + value.replace(/[\t\r\n]+/g, ' ');
	return [header, ...rows].map((row) => row.map((cell) => clean(cell)).join('\t')).join('\n');
}

export function fileName(title: string): string {
	const slug = title
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 60);
	return `${slug || 'list'}.csv`;
}
