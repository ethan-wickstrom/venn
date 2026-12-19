// A normal build runs the real engine with the page's list titles. A build made with VITE_FIXTURES=1 replays the
// recorded sessions in ./fixtures instead, for checks that need the same answers every time and no network.
// Vite replaces the flag at build time, so a normal build carries no recorded data.

import { fragmentParam, openingOf, type Opening } from './address.ts';
import type { Platform } from './engine/index.ts';
import type { Session } from './serve.ts';
import { queryPacer } from './engine/wdqs.ts';

const platform: Platform = {
	beforeQuery: queryPacer(),
	fetch: (...request) => fetch(...request),
	wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
};

export async function opening(fragment: string): Promise<Opening> {
	if (import.meta.env.VITE_FIXTURES === '1') {
		const name = fragmentParam(fragment, 'fixture');
		const scene = name === null ? undefined : (await import('./fixtures/scenes.ts')).scenes[name];
		if (scene) {
			const session = { commands: scene.commands, labels: scene.labels ?? {} };
			return scene.view ? { _tag: 'scene', view: scene.view, ...session } : { _tag: 'session', ...session };
		}
	}
	return openingOf(fragment);
}

export async function createSession(): Promise<Session> {
	if (import.meta.env.VITE_FIXTURES === '1') return (await import('./fixtures/session.ts')).createSession();
	const [{ createSession: engine }, { titleOf, theData }] = await Promise.all([import('./engine/index.ts'), import('./data/titles.ts')]);
	return engine(platform, { titleOf, theData });
}
