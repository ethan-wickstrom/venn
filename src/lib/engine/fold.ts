import * as Arr from 'effect/Array';
import * as Function from 'effect/Function';
import * as Match from 'effect/Match';
import { namedIn } from '../commands.ts';
import type { Answer, Command, ItemId, PropertyId } from '../contract.ts';
import type { Evidence, Said } from './belief.ts';

export interface Folded {
	readonly named: ReadonlyArray<ItemId>;
	readonly cellsOf: ReadonlyMap<ItemId, ReadonlyArray<string>>;
	readonly evidence: Evidence;
	readonly columns: ReadonlyArray<PropertyId>;
}

export function fold(commands: ReadonlyArray<Command>): Folded {
	const cellsOf = new Map<ItemId, ReadonlyArray<string>>();
	const answers = new Map<ItemId, Said>();
	const rules = new Map<string, Answer>();
	let columns: ReadonlyArray<PropertyId> = [];
	const record = Match.type<Command>().pipe(
		Match.tag('name', (command) => {
			if (command.cells !== undefined && command.cells.length > 0) cellsOf.set(command.id, command.cells);
		}),
		Match.tag('unname', (command) => {
			cellsOf.delete(command.id);
		}),
		Match.tag('answer', (command) => {
			answers.set(command.thing, { value: command.value, how: 'answer' });
		}),
		Match.tag('missing', (command) => {
			answers.set(command.id, { value: 'yes', how: 'missing' });
		}),
		Match.tag('drop', (command) => {
			answers.set(command.id, { value: 'no', how: 'drop' });
		}),
		Match.tag('rule', (command) => {
			rules.set(command.list, command.value);
		}),
		Match.tag('pick', Function.constVoid),
		Match.tag('column', (command) => {
			if (!Arr.contains(columns, command.property)) columns = Arr.append(columns, command.property);
		}),
		Match.tag('uncolumn', (command) => {
			columns = Function.pipe(columns, Arr.filter((property: PropertyId) => property !== command.property));
		}),
		Match.exhaustive
	);
	for (const command of commands) record(command);
	// The list the person picked, until they answer that it is not their list.
	const none: Evidence['picked'] = null;
	const picked = Arr.reduce(commands, none, (current: Evidence['picked'], command) => Match.value(command).pipe(
		Match.tag('pick', (pick) => pick.list),
		Match.tag('rule', (rule) => (current === rule.list && rule.value !== 'yes' ? null : current)),
		Match.orElse(() => current)
	));
	const named = namedIn(commands);
	for (const id of named) answers.delete(id);
	return { named, cellsOf, evidence: { answers, rules, picked }, columns };
}
