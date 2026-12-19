import * as Match from 'effect/Match';
import { confirmed, detailed, naming, revised, subjectOf, undropped } from '../commands.ts';
import type { Machine } from '../machine.ts';
import type { Answer, Command, ItemId, Thing } from '../contract.ts';

type Labels = Readonly<Record<string, string>>;

export interface State {
	commands: Command[];
	/** What the page has called the things and lists the commands are about. */
	labels: Labels;
	/** What is known of the things a person named, to show them before the engine answers. */
	things: ReadonlyMap<ItemId, Thing>;
	/** The session that Start over cleared, until the next change. */
	restarted: { commands: Command[]; labels: Labels } | null;
	/** The session could not be read from where it was kept. */
	unread: boolean;
}

export interface Named {
	thing: Thing;
	cells: string[];
}

export type Event =
	| { _tag: 'opened'; commands: Command[]; labels: Labels }
	| { _tag: 'unreadable' }
	| ({ _tag: 'named' } & Named)
	| { _tag: 'began'; things: readonly Named[] }
	| { _tag: 'did'; command: Command; label?: string }
	| { _tag: 'confirmed'; id: ItemId; label: string }
	| { _tag: 'detailed'; id: ItemId; text: string }
	| { _tag: 'undropped'; id: ItemId }
	| { _tag: 'revised'; at: number; value: Answer | null }
	| { _tag: 'restarted' }
	| { _tag: 'restored' }
	| { _tag: 'learned'; labels: Labels; things: readonly Thing[] };

/** `labels` holds only the labels the commands still use. */
export type Effect = { _tag: 'changed'; commands: Command[]; labels: Labels };

const labelled = (labels: Labels, key: string, label: string): Labels => (labels[key] === label ? labels : { ...labels, [key]: label });

const knowing = (things: State['things'], more: readonly Thing[]): State['things'] =>
	more.length === 0 ? things : new Map([...things, ...more.map((thing): [ItemId, Thing] => [thing.id, thing])]);

// A suggestion's Wikipedia title can carry its disambiguation, e.g. "Io (moon)".
const withoutDisambiguation = (thing: Thing): Thing => ({ ...thing, label: thing.label.replace(/\s*\([^)]*\)$/, '') || thing.label });

function used(commands: readonly Command[], labels: Labels): Labels {
	const subjects = new Set<string | null>(commands.map((command) => subjectOf(command)));
	return Object.fromEntries(Object.entries(labels).filter(([key]) => subjects.has(key)));
}

function change(state: State, commands: Command[], labels: Labels = state.labels): [State, Effect[]] {
	return [{ ...state, commands, labels, restarted: null }, [{ _tag: 'changed', commands, labels: used(commands, labels) }]];
}

const same = (state: State): [State, Effect[]] => [state, []];

function step(state: State, event: Event): [State, Effect[]] {
	return Match.value(event).pipe(
		Match.withReturnType<[State, Effect[]]>(),
		Match.tag('opened', (event) => same({ ...state, commands: event.commands, labels: event.labels })),
		Match.tag('unreadable', () => same({ ...state, unread: true })),
		Match.tag('named', (event) => {
			const thing = withoutDisambiguation(event.thing);
			return change(
				{ ...state, things: knowing(state.things, [thing]) },
				[...state.commands, naming(thing.id, event.cells)],
				labelled(state.labels, thing.id, thing.label)
			);
		}),
		Match.tag('began', (event) => {
			return change(
				{ ...state, things: knowing(state.things, event.things.map(({ thing }) => thing)) },
				event.things.map(({ thing, cells }) => naming(thing.id, cells)),
				event.things.reduce((labels, { thing }) => labelled(labels, thing.id, thing.label), state.labels)
			);
		}),
		Match.tag('did', (event) => {
			const subject = subjectOf(event.command);
			const labels = subject !== null && event.label !== undefined ? labelled(state.labels, subject, event.label) : state.labels;
			return change(state, [...state.commands, event.command], labels);
		}),
		Match.tag('confirmed', (event) => change(state, confirmed(state.commands, event.id), labelled(state.labels, event.id, event.label))),
		Match.tag('detailed', (event) => {
			const text = event.text.trim();
			return text === '' ? same(state) : change(state, detailed(state.commands, event.id, text));
		}),
		Match.tag('undropped', (event) => change(state, undropped(state.commands, event.id))),
		Match.tag('revised', (event) => {
			const commands = revised(state.commands, event.at, event.value);
			return commands ? change(state, commands) : same(state);
		}),
		Match.tag('restarted', () => {
			const [cleared, effects] = change({ ...state, unread: false }, [], {});
			return [{ ...cleared, restarted: { commands: state.commands, labels: state.labels } }, effects];
		}),
		Match.tag('restored', () => state.restarted ? change(state, state.restarted.commands, state.restarted.labels) : same(state)),
		Match.tag('learned', (event) => {
			const fresh = Object.entries(event.labels).filter(([key]) => state.labels[key] === undefined);
			const labels = fresh.length > 0 ? { ...Object.fromEntries(fresh), ...state.labels } : state.labels;
			return same({ ...state, labels, things: knowing(state.things, event.things.filter((thing) => thing.label !== thing.id)) });
		}),
		Match.exhaustive
	);
}

export const session: Machine<State, Event, Effect> = {
	initial: { commands: [], labels: {}, things: new Map(), restarted: null, unread: false },
	step
};
