import { goto } from '$app/navigation';
import { page } from '$app/state';
import * as Effect from 'effect/Effect';
import * as Fn from 'effect/Function';
import type * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import * as Str from 'effect/String';
import type { Connection, PageConnection } from './application.ts';
import type { Address } from './page.svelte.ts';
import { root, start } from './start.ts';

declare global {
	interface Window {
		/** In development, a browser check puts its own root here before the page first connects. */
		listEngine?: Layer.Layer<Connection>;
	}
}

/** Starts the page's program on its root, or in development on the root a browser check chose. */
export const connectPage = (): PageConnection => start(import.meta.env.DEV ? window.listEngine ?? root : root);

class AddressWriteError extends Schema.TaggedError<AddressWriteError, { readonly brand: unique symbol }>()('AddressWriteError', {
	cause: Schema.Defect()
}) {}

export const address: Address = {
	read: () => Str.slice(location.hash, 1),
	write(fragment) {
		const url = new URL(location.href);
		url.hash = fragment;
		if (url.href !== location.href) {
			Effect.tryPromise({
				try: () => goto(url, { shallow: true, replace: true, state: page.state }),
				catch: (cause) => AddressWriteError.make({ cause })
			}).pipe(Effect.ignore, Effect.runFork);
		}
	},
	href: () => location.href
};

/** Turns a browser with no clipboard into a rejection, like any other refusal. */
export const copyText = (text: string): Promise<void> => {
	try {
		return navigator.clipboard.writeText(text);
	} catch (error) {
		return Promise.reject(error instanceof Error ? error : new Error(String(error)));
	}
};

const saveCsvImpl = (filename: string, csv: string): void => {
	// The byte-order mark lets Excel read UTF-8.
	const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' });
	const url = URL.createObjectURL(blob);
	const link = Object.assign(document.createElement('a'), { href: url, download: filename });
	document.body.append(link);
	link.click();
	link.remove();
	Effect.yieldNow.pipe(
		Effect.andThen(Effect.sync(() => {
			URL.revokeObjectURL(url);
		})),
		Effect.runFork
	);
};

export const saveCsv: {
	(csv: string): (filename: string) => void;
	(filename: string, csv: string): void;
} = Fn.dual(2, saveCsvImpl);
