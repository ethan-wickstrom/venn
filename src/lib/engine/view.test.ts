import { describe, expect, it } from 'vitest';
import type { ItemId } from '../contract.ts';
import type { Known } from './facts.ts';
import { present } from './view.ts';

describe('suggestions while a name is typed', () => {
	const thing = (id: string, items: Record<string, string[]>): Known => ({ id, items: new Map(Object.entries(items).map(([p, values]) => [p, new Set(values)])), years: new Map() });
	const hit = (id: ItemId, label: string) => ({ id, label, description: '' });
	const names: Record<string, string> = { P31: 'instance of', Q11424: 'film', P57: 'director', Q56005: 'Ridley Scott', P495: 'country of origin', Q30: 'United States', P136: 'genre', Q471839: 'science fiction film' };
	const looks = { get: (id: string) => (names[id] ? { label: names[id], description: '' } : undefined) };

	const alien = thing('Q103569', { P31: ['Q11424'], P57: ['Q56005'], P495: ['Q30', 'Q145'], P136: ['Q471839'] });
	const bladeRunner = thing('Q184843', { P31: ['Q11424'], P57: ['Q56005'], P495: ['Q30'], P136: ['Q471839'] });
	const common = present.commonFacts([alien, bladeRunner]);

	it('finds the facts that every named thing has, and no fact that only some have', () => {
		expect(common.map((fact) => `${fact.p} ${fact.v}`).sort()).toEqual(['P136 Q471839', 'P31 Q11424', 'P495 Q30', 'P57 Q56005']);
		expect(present.commonFacts([])).toEqual([]);
	});

	it('puts a thing that shares any fact first, keeps the order they were found in otherwise, and says at most three facts, the kind last', () => {
		const found = [hit('Q1', 'Alien (franchise)'), hit('Q2', 'Aliens'), hit('Q3', 'Alienation'), hit('Q4', 'Gladiator')];
		const things = new Map([
			['Q2', thing('Q2', { P31: ['Q11424'], P495: ['Q30'] })],
			['Q3', thing('Q3', { P31: ['Q7725634'] })],
			['Q4', thing('Q4', { P31: ['Q11424'], P57: ['Q56005'], P495: ['Q30'], P136: ['Q471839'] })]
		]);
		const ranked = present.suggestions(found, things, common, looks);
		expect(ranked.map((suggestion) => suggestion.label)).toEqual(['Aliens', 'Gladiator', 'Alien (franchise)', 'Alienation']);
		expect(ranked[0]!.shared.at(-1)).toBe('a film');
		expect(ranked[1]!.shared).toHaveLength(3);
		expect(ranked[1]!.shared).not.toContain('a film');
		expect(ranked[2]!.shared).toEqual([]);
	});

	it('leaves the suggestions as they were found when nothing is named', () => {
		const found = [hit('Q1', 'Io'), hit('Q2', 'iOS')];
		expect(present.suggestions(found, new Map(), [], looks)).toEqual(found.map((suggestion) => ({ ...suggestion, shared: [] })));
	});
});
