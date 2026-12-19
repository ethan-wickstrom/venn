import { expect, it } from 'vitest';
import type { Fact } from './facts.ts';
import { membershipOf } from './space.ts';

it('uses known exclusions and explicit members without turning unread conditions into exclusions', async () => {
	const yes: Fact = { kind: 'item', p: 'P31', t: 'P279', v: 'Q11424' };
	const no: Fact = { ...yes, v: 'Q5' };
	const unknown: Fact = { ...yes, p: 'P57', v: 'Q56005' };
	const usable = [yes, no, unknown];
	const lists = [
		{ key: 'films', facts: [yes] }, { key: 'directed films', facts: [yes, unknown] },
		{ key: 'excluded', facts: [unknown, no] }, { key: 'category', facts: [], memberIds: new Set(['Q1']) }
	];
	const bits = new Map(usable.map((fact) => [fact, Uint32Array.of(Number(fact === yes))]));
	const test = async () => ({ bits, failed: new Set([unknown]), span: new Map() });
	expect(await membershipOf({ test }, { usable, lists }, 'Q1')).toEqual(new Map([
		['films', true], ['excluded', false], ['category', true]
	]));
});
