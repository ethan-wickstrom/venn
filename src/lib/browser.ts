import type { Transport } from './bridge.ts';
import type { FromWorker } from './contract.ts';
import type { Address } from './page.svelte.ts';

export const engine: Transport = {
	spawn(receive, failed) {
		const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
		worker.onmessage = (event: MessageEvent<FromWorker>) => receive(event.data);
		worker.onerror = failed;
		return { post: (message) => worker.postMessage(message), stop: () => worker.terminate() };
	},
	async local() {
		const [{ serve }, { createSession }] = await Promise.all([import('./serve.ts'), import('./source.ts')]);
		return serve(await createSession());
	}
};

export const address: Address = {
	read: () => location.hash.slice(1),
	write(fragment) {
		const url = new URL(location.href);
		url.hash = fragment;
		history.replaceState(history.state, '', url);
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
