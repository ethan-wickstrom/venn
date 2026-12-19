declare global {
	namespace App {}
	interface Window {
		listPage?: import('./lib/page.svelte.ts').Page;
	}
}

export {};
