import type { Page } from './lib/page.svelte.ts';

declare global {
	namespace App {}
	interface Window {
		listPage?: Page;
	}
}
