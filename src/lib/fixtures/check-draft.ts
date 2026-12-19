// Fresh dev page with clipboard permissions (writes the clipboard and downloads two CSVs):
// await (await import('/src/lib/fixtures/check-draft.ts')).checkDraft(listPage)
import type { FromWorker, ToWorker } from '../contract.ts';
import type { Page } from '../page.svelte.ts';
import { scenes, sceneView } from './scenes.ts';

export async function until(condition: () => boolean, description: string) {
	const start = performance.now();
	while (!condition()) {
		if (performance.now() - start > 3000) throw new Error(description);
		await new Promise(requestAnimationFrame);
	}
	performance.mark(description);
}

const visible = (selector: string) => !!document.querySelector(selector)?.checkVisibility({ visibilityProperty: true });

export async function download() {
	const files: Promise<string>[] = [];
	function capture({ target }: MouseEvent) {
		if (target instanceof HTMLAnchorElement && target.download.endsWith('.csv')) {
			files.push(fetch(target.href).then((response) => response.text()));
		}
	}
	document.addEventListener('click', capture, true);
	try {
		document.querySelector<HTMLButtonElement>('.ask.done .ways button')!.click();
		if (files.length !== 1) throw new Error('Expected one CSV download');
		return await files[0]!;
	} finally {
		document.removeEventListener('click', capture, true);
	}
}

export async function checkExports(page: Page) {
	const picked = sceneView(scenes.picked);
	page.start({ _tag: 'scene', commands: scenes.picked.commands, labels: {}, view: { ...picked, status: { ...picked.status, partial: 'list', gaps: ['categories'] } } });
	await until(() => visible('.warning') && visible('.exports button'), 'Partial picked table');
	await verifyFilmExports(true);
}

export async function verifyFilmExports(partial: boolean) {
	const picked = sceneView(scenes.picked);
	const sources = document.querySelector<HTMLInputElement>('.ask.done .links input')!;
	for (const linked of [false, true]) {
		if (sources.checked !== linked) sources.click();
		if (sources.checked !== linked) throw new Error('Unexpected source toggle state');
		document.querySelector<HTMLButtonElement>('.exports button')!.click();
		await until(() => !!document.querySelector('.ask.done .will')?.textContent?.includes('Copied the table'), 'Table copied');
		const tsv = await navigator.clipboard.readText();
		const csv = await download();
		const header = linked ? 'Film,Director,Director Wikidata link,Release year,Release year Wikidata link' : 'Film,Director,Release year';
		const lines = tsv.split(/\r?\n/).map((line) => line.split('\t'));
		if (lines[0]?.join(',') !== `${header},Group,${partial ? 'List status,' : ''}Wikidata item` || lines.length !== picked.table.rows.length + 1)
			throw new Error(`Wrong export columns or row count: ${lines[0]} (${lines.length})`);
		for (const [index, row] of picked.table.rows.entries()) {
			const values = row.cells.flatMap((cell) => linked ? [cell.text, cell.url ?? ''] : [cell.text]);
			const group = row.zone === 'yours' ? 'On your list' : partial ? 'Likely matches' : 'Sure';
			const expected = [row.label, ...values, group, ...(partial ? ['I couldn’t check Wikipedia categories. Some entries may be missing.'] : []), `https://www.wikidata.org/wiki/${row.id}`];
			if (lines[index + 1]?.join('\t') !== expected.join('\t')) throw new Error(`Wrong clipboard row: ${row.label}`);
		}
		// No cells in this recording require CSV quoting.
		if (csv !== lines.map((line) => line.join(',')).join('\r\n')) throw new Error('CSV differs from copied table');
		performance.mark(`${partial ? 'Partial' : 'Recovered'} CSV and clipboard, sources ${linked ? 'on' : 'off'}`, { detail: { rows: lines.length - 1, header: lines[0] } });
	}
}

export async function checkDraft(page: Page) {
	const requests: ToWorker[] = [];
	const post = Worker.prototype.postMessage;
	let worker: Worker;
	Worker.prototype.postMessage = function (this: Worker, message: ToWorker) {
		worker = this;
		requests.push(message);
	};
	const reply = (data: FromWorker) => worker.dispatchEvent(new MessageEvent('message', { data }));
	const session = () => requests.findLast((message) => message.type === 'session')!;
	const key = (key: string) => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
	try {
		for (const timing of ['before', 'after']) {
			page.start({ _tag: 'session', commands: scenes.asking.commands, labels: {} });
			const first = session().id;
			reply({ type: 'view', id: first, view: sceneView(scenes.reading), done: false });
			await until(() => visible('.work') && !visible('table'), 'Reading two films');
			const input = document.querySelector<HTMLInputElement>('.naming [role=combobox]')!;
			input.focus();
			const draft = 'The Martian, 2015';
			input.value = draft;
			input.dispatchEvent(new InputEvent('input', { bubbles: true }));
			await until(() => requests.some((m) => m.type === 'search' && m.id > first), 'Search for third film');
			const search = requests.findLast((m) => m.type === 'search')!;
			if (search.text !== 'The Martian' || search.named.join() !== 'Q103569,Q184843') throw new Error('Wrong search context');
			reply({ type: 'suggestions', id: search.id, items: [
				{ id: 'Q1', label: 'The Martian', description: 'novel', shared: [] },
				{ id: 'Q18547944', label: 'The Martian', description: '2015 film', shared: [] }
			] });
			await until(() => visible('[role=option]'), 'Suggestions visible');
			key('ArrowDown');
			const highlighted = () => {
				const option = document.querySelector('[role=option][aria-selected=true]');
				return document.activeElement === input && input.value === draft && input.checkVisibility()
					&& !!option?.checkVisibility() && option.id === input.getAttribute('aria-activedescendant') && !!option.textContent?.includes('2015 film');
			};
			await until(highlighted, 'Film highlighted');
			const finish = () => reply({ type: 'view', id: first, view: sceneView(scenes.asking), done: true });
			if (timing === 'after') {
				finish();
				await until(() => visible('.ask .answers button') && visible('table'), 'Two-film result');
				if (!highlighted()) throw new Error('Completion lost focus, draft or highlight');
			}
			key('Enter');
			const next = session();
			const third = next.commands.at(2);
			if (next.id === first || next.commands.length !== 3 || third?.t !== 'name' || third.id !== 'Q18547944' || third.cells?.join() !== '2015')
				throw new Error(`Enter ${timing} completion did not name the highlighted film with its year`);
			if (timing === 'before') finish();
			await until(() => page.pending && visible('.work') && !visible('table') && !visible('.asked')
				&& document.querySelectorAll('.chips li').length === 3 && !input.value, `Pending after Enter ${timing} completion`);
			if (document.querySelector('.diagram .ring') || document.querySelector('main > [role=status]')?.textContent)
				throw new Error('The previous result still labels the new examples');
			reply({ type: 'view', id: next.id, view: sceneView(next), done: true });
			await until(() => !page.pending && !visible('.work') && visible('.asked') && visible('tr.yours[data-id="Q18547944"]')
				&& document.querySelectorAll('tr.yours').length === 3, `Corrected result after Enter ${timing} completion`);
		}
	} finally {
		Worker.prototype.postMessage = post;
	}
	await checkExports(page);
}
