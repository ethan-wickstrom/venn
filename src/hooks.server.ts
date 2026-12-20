import type { Handle } from '@sveltejs/kit/hooks';

const FIRST_FONT = 'node_modules/@fontsource-variable/host-grotesk/files/host-grotesk-latin-wght-normal.woff2';

/** A file SvelteKit offers to preload: its kind and path, and for a font the name it was built from. */
type Asset = Readonly<{ type: 'css' | 'js' | 'asset'; path: string } | { type: 'font'; path: string; filename: string }>;

export const handle: Handle = ({ event, resolve }) =>
	resolve(event, {
		preload: (asset: Asset) => (asset.type === 'font' ? asset.filename === FIRST_FONT : true)
	});
