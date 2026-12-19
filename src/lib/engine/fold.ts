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
		switch (c.t) {
			case 'name':
				if (c.cells?.length) cellsOf.set(c.id, c.cells);
				break;
			case 'unname':
				cellsOf.delete(c.id);
				break;
			case 'answer':
				answers.set(c.thing, { value: c.value, how: 'answer' });
				break;
			case 'missing':
				answers.set(c.id, { value: 'yes', how: 'missing' });
				break;
			case 'drop':
				answers.set(c.id, { value: 'no', how: 'drop' });
				break;
			case 'rule':
				rules.set(c.list, c.value);
				if (picked === c.list && c.value !== 'yes') picked = null;
				break;
			case 'pick':
				picked = c.list;
				break;
			case 'column':
				if (!columns.includes(c.property)) columns.push(c.property);
				break;
			case 'uncolumn':
				if (columns.includes(c.property)) columns.splice(columns.indexOf(c.property), 1);
				break;
			default:
				c satisfies never;
		}
	}
	const named = namedIn(commands);
	for (const id of named) answers.delete(id);
	return { named, cellsOf, evidence: { answers, rules, picked }, columns };
}
