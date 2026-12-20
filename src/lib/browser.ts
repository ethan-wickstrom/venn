import { goto } from '$app/navigation';
import { page } from '$app/state';
import * as Effect from 'effect/Effect';
import type * as Layer from 'effect/Layer';
import * as Str from 'effect/String';
import type { Connection } from './application.ts';
import { AddressWriteError, root, startPageHost, type HostPlatform, type RunningPageHost } from './start.ts';

declare global {
	interface Window {
		/** In development, a browser check puts its own root here before the page first connects. */
		listEngine?: Layer.Layer<Connection>;
	}
}

const writeBrowserAddress = Effect.fnUntraced(function*(fragment: string): Effect.fn.Return<void, AddressWriteError> {
	const url = yield* Effect.try({
		try: () => {
			const next = new URL(location.href);
			next.hash = fragment;
			return next;
		},
		catch: (cause) => AddressWriteError.make({ cause })
	});
	if (url.href === location.href) return;
	yield* Effect.tryPromise({
		try: () => goto(url, { shallow: true, replace: true, state: page.state }),
		catch: (cause) => AddressWriteError.make({ cause })
	});
});

const downloadBrowserCsv = (filename: string, csv: string): string => {
	// The byte-order mark lets Excel read UTF-8.
	const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' });
	const url = URL.createObjectURL(blob);
	const link = Object.assign(document.createElement('a'), { href: url, download: filename });
	document.body.append(link);
	try {
		link.click();
	} catch (error) {
		URL.revokeObjectURL(url);
		throw error;
	} finally {
		link.remove();
	}
	return url;
};

const browserPlatform: HostPlatform = {
	readAddress: () => Str.slice(location.hash, 1),
	hrefAddress: () => location.href,
	writeAddress: writeBrowserAddress,
	downloadCsv: downloadBrowserCsv,
	revokeUrl: (url) => { URL.revokeObjectURL(url); },
	resolveApp: () => (import.meta.env.DEV ? window.listEngine ?? root : root)
};

/** Starts the page's single host runtime on browser APIs. Call only inside browser mount. */
export const startBrowserHost = (): RunningPageHost => startPageHost(browserPlatform);
