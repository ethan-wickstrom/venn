import type { Page } from './lib/page.svelte.ts';

declare global {
	namespace App {}
	interface ImportMetaEnv {
		readonly VITE_FIXTURES?: string;
	}
	interface Window {
		listPage?: Page;
	}
}
