import * as Arr from 'effect/Array';
import * as Function from 'effect/Function';
import * as Match from 'effect/Match';
import * as Rec from 'effect/Record';
import * as Str from 'effect/String';
import { confirmed, detailed, naming, revised, subjectOf, undropped } from '../commands.ts';
import type { Machine } from '../machine.ts';
import type { Answer, Command, ItemId, Thing } from '../contract.ts';

type Labels = Readonly<Record<string, string>>;

export interface State {
	readonly commands: ReadonlyArray<Command>;
	/** What the page has called the things and lists the commands are about. */
	readonly labels: Labels;
	/** What is known of the things a person named, to show them before the engine answers. */
	readonly things: ReadonlyMap<ItemId, Thing>;
	/** The session that Start over cleared, until the next change. */
	readonly restarted: { readonly commands: ReadonlyArray<Command>; readonly labels: Labels } | null;
	/** The session could not be read from where it was kept. */
	readonly unread: boolean;
}

export interface Named {
	readonly thing: Thing;
	readonly cells: ReadonlyArray<string>;
}

export type Event =
	| { readonly _tag: 'opened'; readonly commands: ReadonlyArray<Command>; readonly labels: Labels }
	| { readonly _tag: 'unreadable' }
	| ({ readonly _tag: 'named' } & Named)
	| { readonly _tag: 'began'; readonly things: ReadonlyArray<Named> }
	| { readonly _tag: 'did'; readonly command: Command; readonly label?: string | undefined }
	| { readonly _tag: 'confirmed'; readonly id: ItemId; readonly label: string }
	| { readonly _tag: 'detailed'; readonly id: ItemId; readonly text: string }
	| { readonly _tag: 'undropped'; readonly id: ItemId }
	| { readonly _tag: 'revised'; readonly at: number; readonly value: Answer | null }
	| { readonly _tag: 'restarted' }
	| { readonly _tag: 'restored' }
	| { readonly _tag: 'learned'; readonly labels: Labels; readonly things: ReadonlyArray<Thing> };

/** `labels` holds only the labels the commands still use. */
export interface Effect {
	readonly _tag: 'changed';
	readonly commands: ReadonlyArray<Command>;
	readonly labels: Labels;
}

const labelled = (labels: Labels, key: string, label: string): Labels => (labels[key] === label ? labels : { ...labels, [key]: label });

const knowing = (things: State['things'], more: ReadonlyArray<Thing>): State['things'] =>
	more.length === 0 ? things : new Map([...things, ...Function.pipe(more, Arr.map((thing): [ItemId, Thing] => [thing.id, thing]))]);

/** A suggestion's Wikipedia title can carry its disambiguation, e.g. "Io (moon)". */
const DISAMBIGUATION = /\s*\([^)]*\)$/u;

const withoutDisambiguation = (thing: Thing): Thing => {
	const label = Str.replace(thing.label, DISAMBIGUATION, '');
	return { ...thing, label: label === '' ? thing.label : label };
};

function used(commands: ReadonlyArray<Command>, labels: Labels): Labels {
	const subjects = new Set<string | null>(Function.pipe(commands, Arr.map((command) => subjectOf(command))));
	return Function.pipe(labels, Rec.filter((_, key) => subjects.has(key)));
}

function change(state: State, commands: ReadonlyArray<Command>, labels: Labels = state.labels): readonly [State, ReadonlyArray<Effect>] {
	return [{ ...state, commands, labels, restarted: null }, [{ _tag: 'changed', commands, labels: used(commands, labels) }]];
}

const same = (state: State): readonly [State, ReadonlyArray<Effect>] => [state, []];

function step(state: State, event: Event): readonly [State, ReadonlyArray<Effect>] {
	return Match.value(event).pipe(
		Match.withReturnType<readonly [State, ReadonlyArray<Effect>]>(),
		Match.tag('opened', (opened) => same({ ...state, commands: opened.commands, labels: opened.labels })),
		Match.tag('unreadable', () => same({ ...state, unread: true })),
		Match.tag('named', (named) => {
			const thing = withoutDisambiguation(named.thing);
			return change(
				{ ...state, things: knowing(state.things, [thing]) },
				[...state.commands, naming(thing.id, named.cells)],
				labelled(state.labels, thing.id, thing.label)
			);
		}),
		Match.tag('began', (began) => {
			let labels = state.labels;
			for (const { thing } of began.things) labels = labelled(labels, thing.id, thing.label);
			return change(
				{ ...state, things: knowing(state.things, Function.pipe(began.things, Arr.map(({ thing }) => thing))) },
				Function.pipe(began.things, Arr.map(({ thing, cells }) => naming(thing.id, cells))),
				labels
			);
		}),
		Match.tag('did', (did) => {
			const subject = subjectOf(did.command);
			const labels = subject !== null && did.label !== undefined ? labelled(state.labels, subject, did.label) : state.labels;
			return change(state, [...state.commands, did.command], labels);
		}),
		Match.tag('confirmed', (confirm) => change(state, confirmed(state.commands, confirm.id), labelled(state.labels, confirm.id, confirm.label))),
		Match.tag('detailed', (detail) => {
			const text = Str.trim(detail.text);
			return text === '' ? same(state) : change(state, detailed(state.commands, detail.id, text));
		}),
		Match.tag('undropped', (undrop) => change(state, undropped(state.commands, undrop.id))),
		Match.tag('revised', (revise) => {
			const commands = revised(state.commands, revise.at, revise.value);
			return commands === null ? same(state) : change(state, commands);
		}),
		Match.tag('restarted', () => {
			const [cleared, effects] = change({ ...state, unread: false }, [], {});
			return [{ ...cleared, restarted: { commands: state.commands, labels: state.labels } }, effects];
		}),
		Match.tag('restored', () => (state.restarted === null ? same(state) : change(state, state.restarted.commands, state.restarted.labels))),
		Match.tag('learned', (learned) => {
			const fresh = Function.pipe(learned.labels, Rec.filter((_, key) => state.labels[key] === undefined));
			const labels = Rec.isEmptyReadonlyRecord(fresh) ? state.labels : { ...fresh, ...state.labels };
			return same({ ...state, labels, things: knowing(state.things, Function.pipe(learned.things, Arr.filter((thing) => thing.label !== thing.id))) });
		}),
		Match.exhaustive
	);
}

export const session: Machine<State, Event, Effect> = {
	initial: { commands: [], labels: {}, things: new Map(), restarted: null, unread: false },
	step
};
