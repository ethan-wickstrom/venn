// A normal build runs the real engine with the page's list titles. A build made with VITE_FIXTURES=1 replays the
// recorded sessions in ./fixtures instead, for checks that need the same answers every time and no network.
// Vite replaces the flag at build time, so a normal build carries no recorded data.

import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Rec from 'effect/Record';
import * as Schema from 'effect/Schema';
import { fragmentParam, openingOf, type Opening } from './address.ts';

class SceneLoadError extends Schema.TaggedError<SceneLoadError, { readonly brand: unique symbol }>()('SceneLoadError', {
	cause: Schema.Defect()
}) {}

export const opening = (fragment: string): Effect.Effect<Opening> => {
	if (import.meta.env.VITE_FIXTURES === '1') {
		const name = fragmentParam(fragment, 'fixture');
		if (Option.isSome(name)) {
			return Effect.tryPromise({
				try: () => import('./fixtures/scenes.ts'),
				catch: (cause) => SceneLoadError.make({ cause })
			}).pipe(
				Effect.map(({ scenes }) => Option.match(Rec.get(scenes, name.value), {
					onNone: () => openingOf(fragment),
					onSome: (scene): Opening => {
						const session = { commands: scene.commands, labels: scene.labels ?? {} };
						return scene.view === undefined
							? { _tag: 'session', ...session }
							: { _tag: 'scene', view: scene.view, ...session };
					}
				})),
				Effect.catch((error) => Effect.logWarning('Could not load fixture scene', error).pipe(Effect.as(openingOf(fragment))))
			);
		}
	}
	return Effect.succeed(openingOf(fragment));
};
