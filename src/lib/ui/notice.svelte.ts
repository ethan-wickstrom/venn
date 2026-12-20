import * as Clipboard from '@effect/platform-browser/Clipboard';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Match from 'effect/Match';
import { onMount } from 'svelte';
import { Live } from '#lib/machine.svelte.ts';
import { notice } from './notice.ts';

export interface Outside {
	readonly say: (message: string) => void;
	readonly run: (slot: symbol, effect: Effect.Effect<void, never, Clipboard.Clipboard>) => void;
	readonly cancel: (slot: symbol) => void;
	readonly save: (filename: string, csv: string) => void;
}

/** The message beside the control that copied or saved something. */
export class Notice {
	readonly #slot = Symbol('notice');
	readonly #outside: () => Outside;
	readonly #live;
	#destroyed = false;

	constructor(outside: () => Outside) {
		this.#outside = outside;
		let capturingStay = false;
		let capturedStay: { readonly ms: number; readonly turn: number } | null = null;
		const takeStay = (): { readonly ms: number; readonly turn: number } | null => {
			const next = capturedStay;
			capturedStay = null;
			return next;
		};
		const isDestroyed = (): boolean => this.#destroyed;
		const slot = this.#slot;

		this.#live = new Live(notice, (effect, send) => {
			if (isDestroyed()) return;
			Match.valueTags(effect, {
				say: ({ message }) => {
					outside().say(message);
				},
				copy: ({ text, done }) => {
					outside().run(
						slot,
						Effect.gen(function*() {
							const clipboard = yield* Clipboard.Clipboard;
							const ok = yield* clipboard.writeString(text).pipe(
								Effect.as(true),
								Effect.catchTag('ClipboardError', () => Effect.succeed(false))
							);
							const next = yield* Effect.sync(() => {
								if (isDestroyed()) return null;
								capturingStay = true;
								capturedStay = null;
								try {
									send(ok ? { _tag: 'told', message: done } : { _tag: 'refused' });
									return takeStay();
								} finally {
									capturingStay = false;
									capturedStay = null;
								}
							});
							if (next === null || isDestroyed()) return;
							yield* Effect.sleep(Duration.millis(next.ms));
							yield* Effect.sync(() => {
								if (!isDestroyed()) send({ _tag: 'stayed', turn: next.turn });
							});
						})
					);
				},
				stay: ({ ms, turn }) => {
					if (capturingStay) {
						capturedStay = { ms, turn };
						return;
					}
					outside().run(
						slot,
						Effect.sleep(Duration.millis(ms)).pipe(
							Effect.andThen(Effect.sync(() => {
								if (!isDestroyed()) send({ _tag: 'stayed', turn });
							}))
						)
					);
				}
			});
		});

		onMount(() => () => {
			this.destroy();
		});
	}

	get text(): string {
		return this.#live.state.text;
	}
	tell(message: string): void {
		if (this.#destroyed) return;
		this.#live.send({ _tag: 'told', message });
	}
	copy(text: string, done: string): void {
		if (this.#destroyed) return;
		this.#live.send({ _tag: 'copying', text, done });
	}
	destroy(): void {
		if (this.#destroyed) return;
		this.#destroyed = true;
		this.#outside().cancel(this.#slot);
	}
}
