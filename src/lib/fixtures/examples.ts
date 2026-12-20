import * as Fn from 'effect/Function';
import * as Result from 'effect/Result';
import * as S from 'effect/Schema';
import type { ItemId, Thing } from '../contract.ts';
import recorded from './recorded.json' with { type: 'json' };

const item = S.TemplateLiteral(['Q', S.Finite]);
const property = S.TemplateLiteral(['P', S.Finite]);
const thingFields = { id: item, label: S.String, description: S.String };
const strings = S.Array(S.String);
const labels = S.Record(S.String, S.String);
const recordedThing = S.Struct({
	...thingFields, fame: S.Finite, cells: strings, has: strings,
	statements: S.optionalKey(S.Record(S.String, labels))
});
const recordedList = S.Struct({
	key: S.String, title: S.String, size: S.Finite, whole: S.Boolean, chance: S.Finite, facts: strings,
	source: S.optionalKey(S.Struct({ label: S.String, url: S.String, size: S.optionalKey(S.Finite) })),
	members: item.pipe(S.Array, S.optionalKey)
});
const recordedState = S.Struct({
	lists: S.Array(recordedList), other: S.Finite, ask: S.NullOr(item), note: S.String, more: S.Finite, facts: strings,
	rows: S.Array(S.Struct({ id: item, zone: S.Literals(['yours', 'sure', 'doubt', 'out']), chance: S.Finite, in: S.Array(S.Finite) }))
});
const recordedColumn = S.Struct({
	label: S.String, property: S.optionalKey(property), from: S.Literals(['typed', 'offered']),
	source: S.String, record: S.optionalKey(S.String)
});
const example = S.Struct({
	name: S.String, classes: strings, start: S.Array(item), columns: S.Array(recordedColumn),
	offered: S.Array(S.Struct({ label: S.String, property })), shared: labels,
	extras: S.Record(S.String, S.Array(S.Struct(thingFields))),
	things: S.Array(recordedThing),
	// Every example starts from the state before any answer, keyed by the empty path.
	states: S.StructWithRest(S.Struct({ '': recordedState }), [S.Record(S.String, recordedState)])
});

export type RecordedThing = typeof recordedThing.Type;
export type RecordedList = typeof recordedList.Type;
export type RecordedState = typeof recordedState.Type;
export type RecordedColumn = typeof recordedColumn.Type;
export type Example = typeof example.Type;
export interface Known {
	readonly example: Example;
	readonly thing: RecordedThing;
}

// The recording ships with the module, so a recording that does not decode stops the module from loading.
const examples = Result.getOrThrowWith(
	S.decodeUnknownResult(S.Array(example))(recorded.examples),
	(issue) => new Error(`Invalid recorded fixtures: ${issue.message}`)
);

const known = new Map<ItemId, Known>();
for (const entry of examples)
	for (const thing of entry.things) if (!known.has(thing.id)) known.set(thing.id, { example: entry, thing });

/** Every recorded thing by id, with the example that first recorded it. */
export const things: ReadonlyMap<ItemId, Known> = known;

export const asThing = ({ id, label, description }: Readonly<Thing>): Thing => ({ id, label, description });

/** A count in words with the noun that fits it, such as "1 fact" or "2,400 facts". */
export const plural: {
	(one: string, many: string): (count: number) => string;
	(count: number, one: string, many: string): string;
} = Fn.dual(3, (count: number, one: string, many: string): string => `${count.toLocaleString('en')} ${count === 1 ? one : many}`);
