import type { Answer, Phase } from '../contract.ts';
import type { ASKING, Choice, choose, chooseLikeFirstEngine } from './ask.ts';
import type { Belief, believe, classesOf, Evidence, ListClass, TUNING } from './belief.ts';
import type { Space } from './space.ts';

export interface Marks { marks: Uint8Array; outside: Set<string> }

export interface Ahead { guess: string | null; guessIndex: number; chance: number; rowsIn: number; rowsOut: number; done: boolean }

export interface DecideTools {
	believe: typeof believe;
	classesOf: typeof classesOf;
	choose: typeof choose;
	chooseLikeFirstEngine: typeof chooseLikeFirstEngine;
	tuning: Partial<typeof TUNING>;
	asking: Partial<typeof ASKING> & { asker?: 'table' | 'first' };
}

interface Decided { belief: Belief; classes: ListClass[]; guess: number; guessMass: number; evidence: Evidence }
export interface LightDecision extends Decided { question: null; phase: null }
export interface FullDecision extends Decided { question: Choice | null; outcomes: Record<Answer, Ahead> | null; phase: Extract<Phase, 'asking' | 'guessed' | 'nothing'>; table: Marks }
export type Decision = LightDecision | FullDecision;

export const SURE = 0.9; // a row at least this likely is shown as sure
export const DOUBT = 0.1; // a row at least this likely is shown in doubt; below it the row leaves the table

/**
 * The table as a mark per loaded thing (1 when it is in the table) and the set of the person's own things that are not
 * loaded. In the table: the person's own rows, and every row at least DOUBT likely that was not ruled out.
 */
export function tableOf(space: Space, folded: { evidence: Evidence }, belief: Belief): Marks {
	const { answers } = folded.evidence;
	const marks = new Uint8Array(space.index.length);
	for (let i = 0; i < marks.length; i++) if (belief.chance[i] >= DOUBT) marks[i] = 1;
	const outside = new Set<string>();
	const own = (id: string) => { const i = space.at.get(id); if (i === undefined) outside.add(id); else marks[i] = 1; };
	for (const id of space.named) own(id);
	for (const [id, a] of answers) { if (a.value === 'yes') own(id); else if (a.value === 'no') { const i = space.at.get(id); if (i !== undefined) marks[i] = 0; } }
	return { marks, outside };
}

export function difference(space: Space, was: Marks, now: Marks) {
	const joined: string[] = [], left: string[] = [];
	for (let i = 0; i < now.marks.length; i++) if (now.marks[i] !== was.marks[i]) (now.marks[i] ? joined : left).push(space.index[i]);
	for (const id of now.outside) if (!was.outside.has(id)) joined.push(id);
	for (const id of was.outside) if (!now.outside.has(id)) left.push(id);
	return { joined, left };
}

export function decide(space: Space, folded: { evidence: Evidence }, extra: Map<string, Map<string, boolean>>, tools: DecideTools, how: { light?: boolean } = {}): Decision {
	const { evidence } = folded;
	const belief = tools.believe(space, evidence, extra, tools.tuning);
	const classes = tools.classesOf(space, belief, tools.tuning.same);
	const picked = evidence.picked ? space.lists.findIndex((l) => l.key === evidence.picked) : -1;
	const guess = picked >= 0 ? picked : classes[0]?.lead ?? -1;
	const guessMass = picked >= 0 ? 1 - belief.other : classes[0]?.mass ?? 0;
	const base = { belief, classes, guess, guessMass, evidence };
	if (how.light) return { ...base, question: null, phase: null };

	const closed = new Set([...space.named, ...evidence.answers.keys()]);
	const ruled = new Set(evidence.rules.keys());
	const ask = (b: Belief, c: ListClass[], shut: Set<string>, rules: Set<string>) => (tools.asking.asker === 'first'
		? tools.chooseLikeFirstEngine(space, b, shut)
		: tools.choose(space, b, c, shut, rules, tools.asking));
	const nothingFits = picked < 0 && belief.other >= 0.5;
	let choice = picked >= 0 || guess < 0 || nothingFits ? null : ask(belief, classes, closed, ruled);

	const before = tableOf(space, folded, belief);
	const outcomeOf = (changed: { evidence: Evidence }): Ahead => {
		const b = tools.believe(space, changed.evidence, extra, tools.tuning);
		const c = tools.classesOf(space, b, tools.tuning.same);
		const g = c[0]?.lead ?? -1;
		const { joined, left } = difference(space, before, tableOf(space, changed, b));
		const rowsIn = joined.length, rowsOut = left.length;
		const shut = new Set([...space.named, ...changed.evidence.answers.keys()]);
		const next = g < 0 ? null : ask(b, c, shut, new Set(changed.evidence.rules.keys()));
		return { guess: g < 0 ? null : space.lists[g].key, guessIndex: g, chance: c[0]?.mass ?? 0, rowsIn, rowsOut, done: !next };
	};
	const withAnswer = (id: string, value: Answer): { evidence: Evidence } => ({ ...folded, evidence: { ...evidence, answers: new Map([...evidence.answers, [id, { value, how: 'answer' }]]) } });
	const withRule = (key: string, value: Answer): { evidence: Evidence } => ({ ...folded, evidence: { ...evidence, rules: new Map([...evidence.rules, [key, value]]) } });
	let outcomes: Record<Answer, Ahead> | null = null;
	if (choice) {
		const make = choice.kind === 'thing' ? (v: Answer) => withAnswer(choice.id, v) : (v: Answer) => withRule(choice.key, v);
		const nextIfUnsure = ask(belief, classes, new Set([...closed, ...(choice.kind === 'thing' ? [choice.id] : [])]), choice.kind === 'rule' ? new Set([...ruled, choice.key]) : ruled);
		outcomes = { yes: outcomeOf(make('yes')), no: outcomeOf(make('no')), unsure: { guess: guess < 0 ? null : space.lists[guess].key, guessIndex: guess, chance: guessMass, rowsIn: 0, rowsOut: 0, done: !nextIfUnsure } };
	}
	const phase = guess < 0 || nothingFits ? 'nothing'
		: picked >= 0 ? 'guessed'
			: choice ? 'asking'
				: belief.other > guessMass ? 'nothing' : 'guessed';
	return { ...base, question: choice, outcomes, phase, table: before };
}
