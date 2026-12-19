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
			switch (effect.t) {
				case 'say':
					outside().say(effect.message);
					return;
				case 'copy':
					void outside()
						.copy(effect.text)
						.then(
							() => send({ t: 'told', message: effect.done }),
							() => send({ t: 'refused' })
						);
					return;
				case 'stay':
					setTimeout(() => send({ t: 'stayed', turn: effect.turn }), effect.ms);
					return;
				default:
					effect satisfies never;
			}
		});
	}

	get text(): string {
		return this.#live.state.text;
	}
	tell(message: string): void {
		this.#live.send({ t: 'told', message });
	}
	copy(text: string, done: string): void {
		this.#live.send({ t: 'copying', text, done });
	}
}
