import * as Arr from 'effect/Array';
import * as Function from 'effect/Function';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import type { Answer, ItemId, Phase } from '../contract.ts';
import { choose, type Choice } from './ask.ts';
import { believe, classesOf, valueAt, type Belief, type Evidence, type Extra, type ListClass } from './belief.ts';
import type { Space } from './space.ts';

export interface Marks { readonly marks: Readonly<Uint8Array>; readonly outside: ReadonlySet<ItemId> }

export interface Ahead { readonly guess: string | null; readonly guessIndex: number; readonly chance: number; readonly rowsIn: number; readonly rowsOut: number; readonly done: boolean }

interface Decided {
	readonly belief: Belief;
	readonly classes: ReadonlyArray<ListClass>;
	readonly guess: number;
	readonly guessMass: number;
	readonly evidence: Evidence;
	readonly extra: Extra;
}
export interface LightDecision extends Decided { readonly _tag: 'light'; readonly question: null; readonly phase: null }
export interface FullDecision extends Decided {
	readonly _tag: 'full';
	readonly question: Choice | null;
	readonly outcomes: Readonly<Record<Answer, Ahead>> | null;
	readonly phase: Extract<Phase, 'asking' | 'guessed' | 'nothing'>;
	readonly table: Marks;
}
export type Decision = LightDecision | FullDecision;

// a row at least this likely is shown as sure
export const SURE = 0.9;
// a row at least this likely is shown in doubt; below it the row leaves the table
export const DOUBT = 0.1;

/**
 * The table as a mark per loaded thing (1 when it is in the table) and the set of the person's own things that are not
 * loaded. In the table: the person's own rows, and every row at least DOUBT likely that was not ruled out.
 */
export const tableOf: {
	(folded: { readonly evidence: Evidence }, belief: Belief): (space: Space) => Marks;
	(space: Space, folded: { readonly evidence: Evidence }, belief: Belief): Marks;
} = Function.dual(3, (space: Space, folded: { readonly evidence: Evidence }, belief: Belief): Marks => {
	const { answers } = folded.evidence;
	const marks = new Uint8Array(space.index.length);
	for (let i = 0; i < marks.length; i++) if (valueAt(belief.chance, i) >= DOUBT) marks[i] = 1;
	const outside = new Set<ItemId>();
	const own = (id: ItemId) => {
		const i = space.at.get(id);
		if (i === undefined) outside.add(id);
		else marks[i] = 1;
	};
	for (const id of space.named) own(id);
	for (const [id, a] of answers) {
		if (a.value === 'yes') own(id);
		else if (a.value === 'no') {
			const i = space.at.get(id);
			if (i !== undefined) marks[i] = 0;
		}
	}
	return { marks, outside };
});

export const difference: {
	(was: Marks, now: Marks): (space: Space) => { readonly joined: ReadonlyArray<ItemId>; readonly left: ReadonlyArray<ItemId> };
	(space: Space, was: Marks, now: Marks): { readonly joined: ReadonlyArray<ItemId>; readonly left: ReadonlyArray<ItemId> };
} = Function.dual(3, (space: Space, was: Marks, now: Marks) => {
	const joined: Array<ItemId> = [];
	const left: Array<ItemId> = [];
	for (let i = 0; i < now.marks.length; i++) {
		const id = space.index[i];
		const mark = now.marks[i];
		if (id !== undefined && mark !== was.marks[i]) (mark === 1 ? joined : left).push(id);
	}
	for (const id of now.outside) if (!was.outside.has(id)) joined.push(id);
	for (const id of was.outside) if (!now.outside.has(id)) left.push(id);
	return { joined, left };
});

export const decide: {
	(folded: { readonly evidence: Evidence }, extra: Extra): (space: Space) => FullDecision;
	(folded: { readonly evidence: Evidence }, extra: Extra, how: { readonly light?: boolean }): (space: Space) => Decision;
	(space: Space, folded: { readonly evidence: Evidence }, extra: Extra): FullDecision;
	(space: Space, folded: { readonly evidence: Evidence }, extra: Extra, how: { readonly light?: boolean }): Decision;
} = Function.dual(
	(args) => Predicate.hasProperty(args[0], 'lists'),
	(space: Space, folded: { readonly evidence: Evidence }, extra: Extra, how: { readonly light?: boolean } = {}): Decision => {
		const { evidence } = folded;
		const belief = believe(space, evidence, extra);
		const classes = classesOf(space, belief);
		const picked = evidence.picked === null ? -1 : Option.getOrElse(Arr.findFirstIndex(space.lists, (l) => l.key === evidence.picked), () => -1);
		const firstClass = classes[0];
		const guess = picked >= 0 ? picked : firstClass?.lead ?? -1;
		const guessMass = picked >= 0 ? 1 - belief.other : firstClass?.mass ?? 0;
		const base = { belief, classes, guess, guessMass, evidence, extra };
		if (how.light === true) return { _tag: 'light', ...base, question: null, phase: null };

		const closed = new Set<ItemId>([...space.named, ...evidence.answers.keys()]);
		const ruled = new Set(evidence.rules.keys());
		const ask = (b: Belief, c: ReadonlyArray<ListClass>, shut: ReadonlySet<ItemId>, rules: ReadonlySet<string>) => choose(space, b, c, shut, rules);
		const nothingFits = picked < 0 && belief.other >= 0.5;
		const choice = picked >= 0 || guess < 0 || nothingFits ? null : ask(belief, classes, closed, ruled);

		const before = tableOf(space, folded, belief);
		const keyAt = (index: number) => index < 0 ? null : space.lists[index]?.key ?? null;
		const outcomeOf = (changed: { readonly evidence: Evidence }): Ahead => {
			const b = believe(space, changed.evidence, extra);
			const c = classesOf(space, b);
			const leadClass = c[0];
			const g = leadClass?.lead ?? -1;
			const { joined, left } = difference(space, before, tableOf(space, changed, b));
			const shut = new Set<ItemId>([...space.named, ...changed.evidence.answers.keys()]);
			const next = g < 0 ? null : ask(b, c, shut, new Set(changed.evidence.rules.keys()));
			return { guess: keyAt(g), guessIndex: g, chance: leadClass?.mass ?? 0, rowsIn: joined.length, rowsOut: left.length, done: next === null };
		};
		const withAnswer = (id: ItemId, value: Answer): { readonly evidence: Evidence } => ({ ...folded, evidence: { ...evidence, answers: new Map([...evidence.answers, [id, { value, how: 'answer' }]]) } });
		const withRule = (key: string, value: Answer): { readonly evidence: Evidence } => ({ ...folded, evidence: { ...evidence, rules: new Map([...evidence.rules, [key, value]]) } });
		const outcomes: Readonly<Record<Answer, Ahead>> | null = choice === null ? null : Match.value(choice).pipe(
			Match.tagsExhaustive({
				thing: ({ id }) => {
					const nextIfUnsure = ask(belief, classes, new Set([...closed, id]), ruled);
					return {
						yes: outcomeOf(withAnswer(id, 'yes')),
						no: outcomeOf(withAnswer(id, 'no')),
						unsure: { guess: keyAt(guess), guessIndex: guess, chance: guessMass, rowsIn: 0, rowsOut: 0, done: nextIfUnsure === null }
					};
				},
				rule: ({ key }) => {
					const nextIfUnsure = ask(belief, classes, closed, new Set([...ruled, key]));
					return {
						yes: outcomeOf(withRule(key, 'yes')),
						no: outcomeOf(withRule(key, 'no')),
						unsure: { guess: keyAt(guess), guessIndex: guess, chance: guessMass, rowsIn: 0, rowsOut: 0, done: nextIfUnsure === null }
					};
				}
			})
		);
		const phase = guess < 0 || nothingFits ? 'nothing'
			: picked >= 0 ? 'guessed'
				: choice === null ? (belief.other > guessMass ? 'nothing' : 'guessed') : 'asking';
		return { _tag: 'full', ...base, question: choice, outcomes, phase, table: before };
	}
);
