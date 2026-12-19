import type { Handle } from '@sveltejs/kit/hooks';

const FIRST_FONT = 'node_modules/@fontsource-variable/host-grotesk/files/host-grotesk-latin-wght-normal.woff2';

export const handle: Handle = ({ event, resolve }) =>
	resolve(event, {
		preload: (asset) => (asset.type === 'font' ? asset.filename === FIRST_FONT : true)
	});
