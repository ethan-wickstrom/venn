import * as Match from 'effect/Match';
import { namedIn } from '../commands.ts';
import type { Command, ItemId, PropertyId } from '../contract.ts';
import type { Evidence } from './belief.ts';

export interface Folded { named: ItemId[]; cellsOf: Map<ItemId, string[]>; evidence: Evidence; columns: PropertyId[] }

export function fold(commands: readonly Command[]): Folded {
	const cellsOf: Folded['cellsOf'] = new Map();
	const answers: Evidence['answers'] = new Map();
	const rules: Evidence['rules'] = new Map();
	const columns: PropertyId[] = [];
	let picked: Evidence['picked'] = null;
	for (const c of commands) {
		Match.value(c).pipe(
			Match.tag('name', c => {
				if (c.cells?.length) cellsOf.set(c.id, c.cells);
			}),
			Match.tag('unname', c => {
				cellsOf.delete(c.id);
			}),
			Match.tag('answer', c => {
				answers.set(c.thing, { value: c.value, how: 'answer' });
			}),
			Match.tag('missing', c => {
				answers.set(c.id, { value: 'yes', how: 'missing' });
			}),
			Match.tag('drop', c => {
				answers.set(c.id, { value: 'no', how: 'drop' });
			}),
			Match.tag('rule', c => {
				rules.set(c.list, c.value);
				if (picked === c.list && c.value !== 'yes') picked = null;
			}),
			Match.tag('pick', c => {
				picked = c.list;
			}),
			Match.tag('column', c => {
				if (!columns.includes(c.property)) columns.push(c.property);
			}),
			Match.tag('uncolumn', c => {
				if (columns.includes(c.property)) columns.splice(columns.indexOf(c.property), 1);
			}),
			Match.exhaustive
		);
	}
	const named = namedIn(commands);
	for (const id of named) answers.delete(id);
	return { named, cellsOf, evidence: { answers, rules, picked }, columns };
}
