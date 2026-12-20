import { describe, expect, it } from 'vitest';
import * as Arr from 'effect/Array';
import * as Function from 'effect/Function';
import * as Rec from 'effect/Record';
import * as Str from 'effect/String';
import type { ItemId } from '../contract.ts';
import type { Fact, ItemFact, Known } from './facts.ts';
import { present, type Need } from './view.ts';
import { membershipText } from '../words.ts';
import type { Common } from './wikidata.ts';

describe('candidate membership', () => {
	const rule = { key: 'rule', title: 'Films directed by Ridley Scott', size: 33, loaded: 33, chance: 0.38, inside: [] };
	const category = { ...rule, key: 'category', size: 34, loaded: 34, source: { label: rule.title, url: 'https://en.wikipedia.org/wiki/Category:Films_directed_by_Ridley_Scott' } };
	const androids = { ...rule, key: 'androids', title: 'Films about androids' };

	it('names both Scott lists and the one that excludes the film', () => {
		expect(membershipText('Gladiator', [rule, category, androids], ['rule', 'category'], false)).toBe(
			'Gladiator is on the 33-item Wikidata list and the 34-item Wikipedia list, but not on “Films about androids”.'
		);
	});

	it('distinguishes same-sized lists and qualifies missing evidence', () => {
		expect(membershipText('Example', [rule, { ...category, size: 33 }], ['category'], true)).toBe(
			'Example is on the 33-item Wikipedia list, but not found on the 33-item Wikidata list.'
		);
	});

	it('does not invent an alternative when all or none of the visible lists match', () => {
		expect(membershipText('Gladiator', [rule], ['rule'], false)).toBe('Gladiator is on “Films directed by Ridley Scott”.');
		expect(membershipText('Gladiator', [androids], [], false)).toBe('Gladiator is not on “Films about androids”.');
	});
});

describe('suggestions while a name is typed', () => {
	const thing = (id: string, items: Rec.ReadonlyRecord<string, ReadonlyArray<string>>): Known => ({ id, items: new Map(Arr.map(Rec.toEntries(items), ([p, values]) => [p, new Set(values)])), years: new Map() });
	const hit = (id: ItemId, label: string) => ({ id, label, description: '' });
	const names: Record<string, string> = { P31: 'instance of', Q11424: 'film', P57: 'director', Q56005: 'Ridley Scott', P495: 'country of origin', Q30: 'United States', P136: 'genre', Q471839: 'science fiction film' };
	const looks = {
		get: (id: string) => {
			const label = names[id];
			return label === undefined ? undefined : { label, description: '' };
		}
	};

	const alien = thing('Q103569', { P31: ['Q11424'], P57: ['Q56005'], P495: ['Q30', 'Q145'], P136: ['Q471839'] });
	const bladeRunner = thing('Q184843', { P31: ['Q11424'], P57: ['Q56005'], P495: ['Q30'], P136: ['Q471839'] });
	const common = present.commonFacts([alien, bladeRunner]);

	it('finds the facts that every named thing has, and no fact that only some have', () => {
		expect(Function.pipe(common, Arr.map((fact) => `${fact.p} ${fact.v}`), Arr.sort(Str.Order))).toEqual(['P136 Q471839', 'P31 Q11424', 'P495 Q30', 'P57 Q56005']);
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
		expect(Function.pipe(ranked, Arr.map((suggestion) => suggestion.label))).toEqual(['Aliens', 'Gladiator', 'Alien (franchise)', 'Alienation']);
		expect(ranked[0]?.shared.at(-1)).toBe('a film');
		expect(ranked[1]?.shared).toHaveLength(3);
		expect(ranked[1]?.shared).not.toContain('a film');
		expect(ranked[2]?.shared).toEqual([]);
	});

	it('leaves the suggestions as they were found when nothing is named', () => {
		const found = [hit('Q1', 'Io'), hit('Q2', 'iOS')];
		expect(present.suggestions(found, new Map(), [], looks)).toEqual(Function.pipe(found, Arr.map((suggestion) => ({ ...suggestion, shared: [] }))));
	});
});

describe('the columns a list is offered', () => {
	it('offers what more of the things have first, then a thing, a date and an amount in turn, each time the one Wikidata made first', () => {
		const counted = (p: string, n: number, kind: Common['kind']): Common => ({ p, n, kind });
		// Of five films. Three of them must have a property, and the director defines the list.
		const need: Extract<Need, { _tag: 'offered' }> = { _tag: 'offered', list: 'films', sample: ['Q1', 'Q2', 'Q3', 'Q4', 'Q5'], defining: ['P57'] };
		const common = [
			counted('P2047', 5, 'amount'), counted('P161', 5, 'item'), counted('P577', 5, 'date'), counted('P58', 5, 'item'), counted('P2142', 5, 'amount'),
			counted('P585', 4, 'date'), counted('P166', 4, 'item'), counted('P57', 5, 'item'), counted('P31', 5, 'item'), counted('P1411', 2, 'item')
		];
		expect(Function.pipe(present.offeredFrom(common, need), Arr.map((offered) => offered.p))).toEqual(['P58', 'P577', 'P2047', 'P161', 'P2142', 'P166', 'P585']);
	});
});

describe('the facts a View says the things share', () => {
	// Thirty facts, shown in this order. The first two read the same once their names are read, so a thirteenth fact
	// comes into view only then.
	const facts: Array<ItemFact> = Array.from({ length: 30 }, (_, at) => ({ _tag: 'item', p: `P${90000 + at}`, t: '', v: `Q${90000 + at}` }));
	const inOrder = (fact: Readonly<Fact>) => fact._tag === 'item' ? facts.indexOf(fact) : -1;
	const nameOf = (id: string) => {
		const at = Math.max(1, Number(Str.slice(id, 1)) - 90000);
		return Str.startsWith(id, 'P') ? `material ${at}` : `stone ${at}`;
	};
	const raw = (label: string) => /\b[QP]\d+\b/u.test(label);
	/** The names read so far, and a reader that reads every name the shared facts ask for. */
	const reading = () => {
		const read = new Map<string, string>();
		const looks = {
			get: (id: string) => {
				const label = read.get(id);
				return label === undefined ? undefined : { label, description: '' };
			}
		};
		const readWhatIsAsked = () => {
			for (const id of present.sharedIds(facts, new Map(), looks, inOrder)) read.set(id, nameOf(id));
		};
		return { looks, readWhatIsAsked };
	};

	it('asks for every name in the facts it shows, also for a fact that comes into view when two others read the same', () => {
		const { looks, readWhatIsAsked } = reading();
		readWhatIsAsked();
		expect(Function.pipe(present.sharedFacts(facts, new Map(), looks, inOrder), Arr.filter((fact) => raw(fact.label)))).toHaveLength(1);
		readWhatIsAsked();
		const shown = present.sharedFacts(facts, new Map(), looks, inOrder);
		expect([shown.length, Function.pipe(shown, Arr.filter((fact) => raw(fact.label)))]).toEqual([12, []]);
	});
});
