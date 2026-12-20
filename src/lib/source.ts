// A normal build runs the real engine with the page's list titles. A build made with VITE_FIXTURES=1 replays the
// recorded sessions in ./fixtures instead, for checks that need the same answers every time and no network.
// Vite replaces the flag at build time, so a normal build carries no recorded data.

import * as Option from 'effect/Option';
import { fragmentParam, openingOf, type Opening } from './address.ts';

export function opening(fragment: string): Promise<Opening> {
	if (import.meta.env.VITE_FIXTURES === '1') {
		const name = fragmentParam(fragment, 'fixture');
		if (Option.isSome(name)) {
			return import('./fixtures/scenes.ts').then(({ scenes }) => {
				const scene = scenes[name.value];
				if (scene !== undefined) {
					const session = { commands: scene.commands, labels: scene.labels ?? {} };
					return scene.view === undefined ? { _tag: 'session', ...session } : { _tag: 'scene', view: scene.view, ...session };
				}
				return openingOf(fragment);
			});
		}
	}
	return Promise.resolve(openingOf(fragment));
}
