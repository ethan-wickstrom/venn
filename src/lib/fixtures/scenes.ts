import type * as Arr from 'effect/Array';
import type { Command, View } from '../contract.ts';
import { emptyView } from '../view.ts';
import { readingView, viewOf } from './session.ts';

export interface Scene {
	readonly commands: ReadonlyArray<Command>;
	readonly labels?: Readonly<Record<string, string>>;
	readonly view?: View;
}

const films: Arr.NonEmptyReadonlyArray<Command> = [
	{ _tag: 'name', id: 'Q103569', cells: ['Ridley Scott', '1979'] },
	{ _tag: 'name', id: 'Q184843', cells: ['Ridley Scott', '1982'] }
];
const physicists: Arr.NonEmptyReadonlyArray<Command> = [
	{ _tag: 'name', id: 'Q7186' },
	{ _tag: 'name', id: 'Q937' },
	{ _tag: 'name', id: 'Q7085' }
];
const moons: Arr.NonEmptyReadonlyArray<Command> = [
	{ _tag: 'name', id: 'Q3123' },
	{ _tag: 'name', id: 'Q3143' }
];
const countries: Arr.NonEmptyReadonlyArray<Command> = [
	{ _tag: 'name', id: 'Q148' },
	{ _tag: 'name', id: 'Q668' }
];
const yes = (thing: `Q${number}`): Command => ({ _tag: 'answer', thing, value: 'yes' });
const no = (thing: `Q${number}`): Command => ({ _tag: 'answer', thing, value: 'no' });
const FILMS = 'director: Ridley Scott|film';
const REGISTRY = 'director: Ridley Scott|part of: National Film Registry';

const reading = readingView(films, 0.6);

export const scenes: Readonly<Record<string, Scene>> = {
	empty: { commands: [] },
	naming: { commands: films.slice(0, 1) },
	reading: { commands: films, view: reading },
	slow: {
		commands: films,
		view: { ...reading, status: { ...reading.status, slow: 'Wikidata’s query service isn’t answering, so I’m trying another copy of Wikidata.' } }
	},
	error: {
		commands: films,
		view: {
			...emptyView,
			named: reading.named,
			status: {
				phase: 'error',
				note: 'Wikidata isn’t answering right now. Your examples are saved in this page’s address, so you can try again in a minute.'
			}
		}
	},
	nothing: { commands: [films[0], countries[0]] },
	asking: { commands: films },
	answered: { commands: [...films, yes('Q128518')] },
	rule: { commands: [...films, { _tag: 'answer', thing: 'Q128518', value: 'unsure' }] },
	guessed: { commands: [...films, yes('Q128518'), yes('Q18547944')] },
	picked: { commands: [...films, yes('Q128518'), yes('Q18547944'), { _tag: 'pick', list: FILMS }] },
	small: { commands: [...films, no('Q128518')], labels: { Q128518: 'Gladiator' } },
	switched: { commands: [...films, { _tag: 'rule', list: REGISTRY, value: 'yes' }] },
	columns: {
		commands: [...films, { _tag: 'column', property: 'P495' }, { _tag: 'column', property: 'P136' }]
	},
	exceptions: {
		commands: [...films, no('Q128518'), { _tag: 'missing', id: 'Q128518' }, { _tag: 'drop', id: 'Q658041' }],
		labels: { Q128518: 'Gladiator', Q658041: 'Thelma & Louise' }
	},
	confirmed: { commands: [...films, yes('Q192686'), { _tag: 'drop', id: 'Q18547944' }], labels: { Q18547944: 'The Martian' } },
	bare: {
		commands: [
			{ _tag: 'name', id: 'Q103569' },
			{ _tag: 'name', id: 'Q184843' }
		]
	},
	stray: {
		commands: [
			{ _tag: 'name', id: 'Q103569', cells: ['1979', 'Sigourney Weaver'] },
			{ _tag: 'name', id: 'Q184843', cells: ['1982'] }
		]
	},
	physicists: { commands: physicists },
	moons: { commands: moons },
	countries: { commands: countries },
	tied: { commands: [...countries, no('Q43')], labels: { Q43: 'Turkey' } }
};

export const sceneView = (scene: Scene): View => scene.view ?? viewOf(scene.commands);
