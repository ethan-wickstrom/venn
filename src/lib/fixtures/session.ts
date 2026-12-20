import * as Arr from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Fn from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Order from 'effect/Order';
import * as Str from 'effect/String';
import type { Answer, Command, ItemId, Suggestion, View } from '../contract.ts';
import { Session, type EngineSession } from '../engine/tag.ts';
import { emptyView } from '../view.ts';
import { inTen, phrase, series } from '../words.ts';
import { asThing, plural, things } from './examples.ts';
import { fold } from './fold.ts';
import { still } from './still.ts';

const WORD: Readonly<Record<Answer, string>> = { yes: 'Yes', no: 'No', unsure: 'Not sure' };

interface RankedSuggestion {
	readonly suggestion: Suggestion;
	readonly rank: number;
}

const byRank = Order.mapInput(Order.Number, (entry: RankedSuggestion) => entry.rank);

const activeIds = (view: View): ReadonlyArray<ItemId> => Fn.pipe(
	view.table.rows,
	Arr.filter((row) => row.zone !== 'out'),
	Arr.map((row) => row.id)
);

const labelOf = (id: ItemId): string => things.get(id)?.thing.label ?? id;

const guessSentence = (guess: View['lists'][number] | undefined, guessBefore: View['lists'][number] | undefined): ReadonlyArray<string> => {
	if (guess === undefined || guessBefore === undefined) return [];
	if (guess.key === guessBefore.key) {
		const from = Math.round(guessBefore.chance * 10);
		const to = Math.round(guess.chance * 10);
		if (to === from) return [`my guess stayed at ${inTen(guess.chance)}`];
		return [`my guess ${to > from ? 'rose' : 'fell'} to ${inTen(guess.chance)}`];
	}
	return [`my guess changed to ${phrase(guess.title)}`];
};

const changeSentence = (guess: View['lists'][number] | undefined, guessBefore: View['lists'][number] | undefined, left: ReadonlyArray<ItemId>, joined: ReadonlyArray<ItemId>, sure: number): string => {
	const parts = [
		...guessSentence(guess, guessBefore),
		...(left.length > 0 ? [`${plural(left.length, 'row', 'rows')} left the table`] : []),
		...(joined.length > 0 ? [`${plural(joined.length, 'row', 'rows')} joined it`] : []),
		...(sure > 0 ? [`I became sure of ${plural(sure, 'row', 'rows')}`] : [])
	];
	if (parts.length === 0) return '';
	const body = `${Str.replace(Arr.join(parts, ', '), /, ([^,]*)$/u, ' and $1')}.`;
	return `${Str.toUpperCase(Str.slice(body, 0, 1))}${Str.slice(body, 1)}`;
};

const changeOf = (commands: ReadonlyArray<Command>, view: View): View['change'] => {
	const last = Arr.last(commands);
	if (Option.isNone(last) || view.lists.length === 0) return null;
	const before = still(Arr.dropRight(commands, 1));
	if (before.lists.length === 0) return null;
	const was = activeIds(before);
	const now = activeIds(view);
	const joined = Arr.dedupe(Fn.pipe(now, Arr.filter((id) => !was.includes(id))));
	const left = Arr.dedupe(Fn.pipe(was, Arr.filter((id) => !now.includes(id))));
	const lead = Match.value(last.value).pipe(
		Match.tag('answer', (command) => `${WORD[command.value]} to ${labelOf(command.thing)}.`),
		Match.tag('rule', (command) => `${WORD[command.value]} to the rule.`),
		Match.tag('pick', () => ({ text: 'You said this is your list. The rows I was unsure of are settled.', joined, left })),
		Match.tag('missing', (command) => `You added ${labelOf(command.id)}.`),
		Match.tag('drop', (command) => `You removed ${labelOf(command.id)}.`),
		Match.tag('name', (command) => `You named ${labelOf(command.id)}.`),
		Match.tag('unname', (command) => `You took back ${labelOf(command.id)}.`),
		Match.tag('column', () => ({ text: 'You added a column.', joined: [], left: [] })),
		Match.tag('uncolumn', () => ({ text: 'You removed a column.', joined: [], left: [] })),
		Match.exhaustive
	);
	if (typeof lead !== 'string') return lead;
	const guess = Option.getOrUndefined(Fn.pipe(view.lists, Arr.findFirst((list) => list.key === view.guess)));
	const guessBefore = Option.getOrUndefined(Fn.pipe(before.lists, Arr.findFirst((list) => list.key === before.guess)));
	const sureBefore = Fn.pipe(before.table.rows, Arr.filter((row) => row.zone !== 'doubt'), Arr.map((row) => row.id));
	const sure = Fn.pipe(view.table.rows, Arr.filter((row) => row.zone !== 'doubt' && was.includes(row.id) && !sureBefore.includes(row.id))).length;
	const sentence = changeSentence(guess, guessBefore, left, joined, sure);
	return { text: sentence === '' ? lead : `${lead} ${sentence}`, joined, left };
};

export const viewOf = (commands: ReadonlyArray<Command>): View => {
	const view = still(commands);
	return { ...view, change: changeOf(commands, view) };
};

export const readingView: {
	(part: number): (commands: ReadonlyArray<Command>) => View;
	(commands: ReadonlyArray<Command>, part: number): View;
} = Fn.dual(2, (commands: ReadonlyArray<Command>, part: number): View => {
	const folded = fold(commands);
	const named = Arr.getSomes(Fn.pipe(folded.named, Arr.map((entry) => Option.fromNullishOr(things.get(entry.id)?.thing))));
	const total = Arr.dedupe(Fn.pipe(named, Arr.flatMap((thing) => thing.has))).length + named.length * 60;
	const read = Math.max(1, Math.round(total * part));
	const final = still(commands);
	const about = series(Fn.pipe(named, Arr.map((thing) => thing.label)));
	return {
		...emptyView,
		status: {
			phase: 'reading',
			note: named.length > 1
				? `Reading what ${about} have in common. ${plural(read, 'fact', 'facts')} so far.`
				: `Reading about ${about}. ${plural(read, 'fact', 'facts')} so far.`,
			read: {
				stage: part > 0.5 ? 'testing' : 'shared',
				facts: final.shared.length,
				things: part > 0.5 ? final.table.rows.length + final.table.more : 0,
				lists: 0
			}
		},
		named: Fn.pipe(named, Arr.map((entry) => asThing(entry))),
		shared: Arr.take(final.shared, Math.round(final.shared.length * part))
	};
});

const suggest = (text: string, namedIds: ReadonlyArray<ItemId>): Array<Suggestion> => {
	const needle = Str.toLowerCase(Str.trim(text));
	if (needle === '') return [];
	const named = Arr.getSomes(Fn.pipe(namedIds, Arr.map((id) => Option.fromNullishOr(things.get(id)))));
	const found: Array<RankedSuggestion> = [];
	for (const { example, thing } of things.values()) {
		if (namedIds.includes(thing.id)) continue;
		const label = Str.toLowerCase(thing.label);
		const match = label === needle
			? 0
			: Str.startsWith(label, needle)
				? 1
				: Fn.pipe(Str.split(label, /\s+/u), Arr.some((word) => Str.startsWith(word, needle)))
					? 2
					: -1;
		if (match < 0) continue;
		const facts = named.length > 0 && Fn.pipe(named, Arr.every((entry) => entry.example === example))
			? Fn.pipe(thing.has, Arr.filter((fact) => Str.includes(fact, ': ') && Fn.pipe(named, Arr.every((entry) => entry.thing.has.includes(fact)))))
			: [];
		const shared = Fn.pipe(facts, Arr.take(2), Arr.map((fact) => example.shared[fact] ?? fact));
		found.push({
			suggestion: { ...asThing(thing), shared },
			rank: (shared.length > 0 ? 0 : 1e7) + match * 1e6 + label.length * 1e3 - Math.min(thing.fame, 999)
		});
	}
	return Fn.pipe(found, Arr.sort(byRank), Arr.take(7), Arr.map((entry) => entry.suggestion));
};

const makeSession = (options: { readonly pace?: number } = {}): EngineSession => {
	const pace = options.pace ?? 240;
	return {
		run: (commands, _retry, onProgress) => Effect.gen(function*() {
			const last = Arr.last(commands);
			const final = viewOf(commands);
			if (Option.exists(last, (command) => command._tag === 'name') && final.status.phase !== 'nothing') {
				for (const part of [0.2, 0.6, 1]) {
					if (onProgress !== undefined) yield* onProgress(readingView(commands, part));
					yield* Effect.sleep(pace);
				}
			} else if (pace > 0) yield* Effect.sleep(Math.min(pace, 30));
			return final;
		}),
		search: (text, named) => Effect.gen(function*() {
			if (pace > 0) yield* Effect.sleep(Math.min(pace, 40));
			return suggest(text, named);
		})
	};
};

export const layer = (options: { readonly pace?: number } = {}): Layer.Layer<Session> => Layer.succeed(Session, makeSession(options));
