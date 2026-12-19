import type { Table } from './contract.ts';
import { kept } from './view.ts';
import { groupLabel, sentenceCase } from './words.ts';

const NEEDS_QUOTES = /[",\r\n]/;
// Cells a spreadsheet would run as a formula (OWASP, CSV injection). A leading quote makes them plain text.
const FORMULA_START = /^[=+\-@\t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/;

function csvCell(value: string): string {
	const safe = FORMULA_START.test(value) ? `'${value}` : value;
	return NEEDS_QUOTES.test(safe) || safe !== value ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** RFC 4180 text: CRLF between records, quotes doubled inside quoted fields. */
export function toCsv(header: string[], rows: string[][]): string {
	return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
}

export function tableText(table: Table, links = false): { header: string[]; rows: string[][] } {
	const data = table.columns.slice(1);
	const header = [
		sentenceCase(table.columns[0]?.label ?? 'Name'),
		...data.flatMap((column) => (links ? [sentenceCase(column.label), `${sentenceCase(column.label)} source`] : [sentenceCase(column.label)])),
		'Group',
		'Wikidata item'
	];
	const rows = kept(table.rows).map((row) => [
		row.label,
		...data.flatMap((_, index) => {
			const cell = row.cells[index];
			return links ? [cell?.text ?? '', cell?.url ?? ''] : [cell?.text ?? ''];
		}),
		groupLabel(row.zone),
		`https://www.wikidata.org/wiki/${row.id}`
	]);
	return { header, rows };
}

export function toTsv(header: string[], rows: string[][]): string {
	const clean = (value: string) => value.replace(/[\t\r\n]+/g, ' ');
	return [header, ...rows].map((row) => row.map(clean).join('\t')).join('\n');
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
