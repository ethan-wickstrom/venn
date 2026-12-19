import { expect, it } from 'vitest';
import type { Fact } from './facts.ts';
import { assembleSpace, buildSpace, membershipOf, planReads } from './space.ts';
import { createReader } from './wikidata.ts';
import { createClient } from './net.ts';

it('still considers categories and reports their failures when statements have no overlap', async () => {
	const ids = ['Q1', 'Q2'];
	const reader = createReader(createClient({ fetch: async () => Response.json({ results: { bindings: [] } }), wait: async () => {} }, { endpoints: ['https://example.org'] }));
	const members = [...ids, 'Q3', 'Q4'];
	const looks = async () => new Map(ids.map((id) => [id, { title: id, named: true, label: id, description: '', fame: 1 }]));
	const category = { title: 'Category:Test cases', url: '', members };
	const space = await buildSpace({ ...reader, looks, sharedCategories: async () => ({ got: [category], gaps: [] }) }, ids);
	if (space instanceof Error) throw space;
	expect(space.shared).toEqual([]);
	expect(space.lists.map((list) => list.memberIds)).toEqual([new Set(members)]);
	const gaps = [{ what: 'categories' as const, of: ids }];
	const refused = await buildSpace({ ...reader, looks, sharedCategories: async () => ({ got: [], gaps }) }, ids);
	expect(refused).toMatchObject({ lists: [], gaps });
	const unavailable = { ...reader, looks, things: async () => new Error('No statements') };
	const partial = await buildSpace({ ...unavailable, sharedCategories: async () => ({ got: [category], gaps: [] }) }, ids);
	if (partial instanceof Error) throw partial;
	expect(partial.lists.map((list) => list.memberIds)).toEqual([new Set(members)]);
	expect(partial.gaps).toEqual([{ what: 'facts', of: ids }]);
	expect(await buildSpace({ ...unavailable, sharedCategories: async () => ({ got: [], gaps: [] }) }, ids)).toBeInstanceOf(Error);
});

it.each([3, 9])('keeps all ten category members when only %i have the examples’ shared class', (count) => {
	const kind: Fact = { kind: 'item', p: 'P31', t: 'P279', v: 'Q200250' };
	const index = Array.from({ length: 10 }, (_, i) => `Q${i + 1}`);
	const named = index.slice(0, 2);
	const facts = { shared: [kind], single: new Map([[kind, count]]), outright: () => true };
	const space = assembleSpace({
		...facts, named, index, at: new Map(index.map((id, i) => [id, i])), fame: new Map(), gaps: [], anc: new Map(), rules: [],
		known: new Map(named.map((id) => [id, { id, items: new Map([[kind.p, new Set([kind.v])]]), years: new Map() }])),
		tested: { bits: new Map([[kind, Uint32Array.of((1 << count) - 1)]]), span: new Map(), failed: new Set() },
		shelves: [{ title: 'Category:Capitals', url: '', members: index }]
	}, planReads(facts));
	const category = space.lists.find((list) => list.memberIds);
	expect(category?.memberIds).toEqual(new Set(index));
	expect(category?.size).toBe(index.length);
	expect(space.lists.find((list) => list.size === count)?.kept).toBeNull();
});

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
