import * as Effect from 'effect/Effect';
import * as Match from 'effect/Match';
import { Live } from '#lib/machine.svelte.ts';
import { notice } from './notice.ts';

export interface Outside {
	readonly say: (message: string) => void;
	readonly copy: (text: string) => Promise<void>;
	readonly save: (filename: string, csv: string) => void;
}

/** The message beside the control that copied or saved something. */
export class Notice {
	readonly #live;

	constructor(outside: () => Outside) {
		this.#live = new Live(notice, (effect, send) => {
			Match.valueTags(effect, {
				say: ({ message }) => {
					outside().say(message);
				},
				copy: ({ text, done }) => {
					void outside()
						.copy(text)
						.then(
							() => {
								send({ _tag: 'told', message: done });
								return null;
							},
							() => {
								send({ _tag: 'refused' });
							}
						);
				},
				stay: ({ ms, turn }) => {
					Effect.sleep(ms).pipe(
						Effect.andThen(Effect.sync(() => {
							send({ _tag: 'stayed', turn });
						})),
						Effect.runFork
					);
				}
			});
		});
	}

	get text(): string {
		return this.#live.state.text;
	}
	tell(message: string): void {
		this.#live.send({ _tag: 'told', message });
	}
	copy(text: string, done: string): void {
		this.#live.send({ _tag: 'copying', text, done });
	}
}
