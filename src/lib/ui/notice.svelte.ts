import * as Match from 'effect/Match';
import { Live } from '#lib/machine.svelte.ts';
import { notice } from './notice.ts';

export interface Outside {
	say(message: string): void;
	copy(text: string): Promise<void>;
	save(filename: string, csv: string): void;
}

/** The message beside the control that copied or saved something. */
export class Notice {
	readonly #live;

	constructor(outside: () => Outside) {
		this.#live = new Live(notice, (effect, send) => {
			Match.value(effect).pipe(
				Match.tag('say', (effect) => {
					outside().say(effect.message);
				}),
				Match.tag('copy', (effect) => {
					void outside()
						.copy(effect.text)
						.then(
							() => send({ _tag: 'told', message: effect.done }),
							() => send({ _tag: 'refused' })
						);
				}),
				Match.tag('stay', (effect) => {
					setTimeout(() => send({ _tag: 'stayed', turn: effect.turn }), effect.ms);
				}),
				Match.exhaustive
			);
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
