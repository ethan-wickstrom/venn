import { goto } from '$app/navigation';
import { page } from '$app/state';
import type * as Layer from 'effect/Layer';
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

export const address: Address = {
	read: () => location.hash.slice(1),
	write(fragment) {
		const url = new URL(location.href);
		url.hash = fragment;
		if (url.href !== location.href) void goto(url, { shallow: true, replace: true, state: page.state });
	},
	href: () => location.href
};

// `async` turns a browser with no clipboard into a rejection, like any other refusal.
export const copyText = async (text: string): Promise<void> => navigator.clipboard.writeText(text);

export function saveCsv(filename: string, csv: string): void {
	const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }); // the mark lets Excel read UTF-8
	const url = URL.createObjectURL(blob);
	const link = Object.assign(document.createElement('a'), { href: url, download: filename });
	document.body.append(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(url), 0);
}
