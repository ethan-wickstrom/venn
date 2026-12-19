import { engine } from '../browser.ts';
import type { FromWorker, ToWorker } from '../contract.ts';
import type { Page } from '../page.svelte.ts';
import { download, until } from './check-draft.ts';

const list = 'P361/P279*=Q3203';

// One fresh dev page per run. See engine/README.md for permissions and the recovery contract.
export function beginRecovery(page: Page, outcome: 'partial' | 'recovered') {
	const requests: Extract<ToWorker, { type: 'session' }>[] = [];
	const replies: Extract<FromWorker, { type: 'view' }>[] = [];
	const errors: string[] = [];
	const pending: boolean[] = [];
	const spawn = engine.spawn;
	const worker = new Worker(new URL('./recovery.worker.ts', import.meta.url), { type: 'module', name: outcome });
	engine.spawn = (receive) => {
		worker.onerror = (event) => errors.push(event.message);
		worker.onmessage = ({ data }: MessageEvent<FromWorker | { type: 'miss'; key: string }>) => {
			if (data.type === 'miss') return errors.push(`Unrecorded: ${data.key}`);
			if (data.type === 'error') errors.push(data.message);
			receive(data);
			if (data.type !== 'view' || data.view.status.phase === 'reading') return;
			replies.push(data);
			if (data.view.status.phase === 'nothing') pending.push(page.pending && !page.view.question && !page.view.guess && page.view.status.phase !== 'nothing');
		};
		return {
			post(message) {
				if (message.type === 'session') requests.push(message);
				worker.postMessage(message);
			},
			stop: () => worker.terminate()
		};
	};
	try {
		page.start({ _tag: 'session', commands: [{ t: 'name', id: 'Q3123' }, { t: 'name', id: 'Q3143' }], labels: {} });
	} finally {
		engine.spawn = spawn;
	}
	return { requests, replies, pending, errors, worker };
}

export async function checkRecovery(page: Page, outcome: 'partial' | 'recovered') {
	const partial = outcome === 'partial';
	const gap = partial ? 'list' : undefined;
	const { requests, replies, pending, errors, worker } = beginRecovery(page, outcome);
	const trace = () => replies.map(({ id, done, view }) => [id, view.status.phase, done, view.status.partial, view.guess, view.question?.kind]);
	function check(condition: boolean, message: string) {
		if (!condition || errors.length) throw new Error(JSON.stringify({ message, errors, requests, pending, replies: trace(), shown: page.status.phase }));
	}
	async function ready(count: number, selector: string) {
		await until(() => errors.length > 0 || replies.length >= count, `Waiting for reply ${count}`);
		const last = replies.at(-1);
		check(replies.length === count && !!last?.done && last.id === requests.at(-1)?.id && !page.pending && page.view.guess === list && page.view.status.partial === gap,
			`Wrong result after reply ${count}`);
		await until(() => !!document.querySelector(selector)?.checkVisibility(), selector);
		check(!!document.querySelector('.warning')?.checkVisibility() === partial, `Wrong warning at ${selector}`);
	}
	try {
		await ready(4, '.ask:not(.waiting) .answers:not([inert]) button');
		check(pending.length === 2 && pending.every(Boolean), 'Committed an inconclusive result');
		const [initial, retry] = requests;
		check(!!initial && !!retry && !initial.retry && retry.retry === true && retry.id !== initial.id &&
			JSON.stringify(initial.commands) === JSON.stringify(retry.commands) && replies.every(({ id, done, view }, i) => {
				if (done !== (i % 2 === 1)) return false;
				if (i < 2) return id === initial.id && view.status.phase === 'nothing' && view.status.partial === 'list' && !view.question && !view.guess;
				return id === retry.id && view.status.phase === 'asking' && view.status.partial === gap && view.guess === list &&
					view.question?.kind === 'thing' && view.question.thing.id === 'Q16841';
			}), 'Expected intermediate and final no-match, then Himalia on one automatic retry');
		check(!!document.querySelector('.ask h2')?.textContent?.includes('Himalia'), 'Wrong question on screen');
		document.querySelector<HTMLButtonElement>('.ask .answers button:nth-child(2)')!.click();
		await ready(5, '.closing:not([inert]) button');
		const answer = requests[2]?.commands[2];
		const closing = page.view.question;
		check(answer?.t === 'answer' && answer.thing === 'Q16841' && answer.value === 'no' && closing?.kind === 'closing' && closing.list === list,
			'Answer or closing question changed identity');
		document.querySelector<HTMLButtonElement>('.closing button')!.click();
		await ready(6, '.ask.done .exports button');
		const pick = requests[3]?.commands[3];
		check(requests.length === 4 && pick?.t === 'pick' && pick.list === list && !page.view.question, 'Wrong confirmed list');
		document.querySelector<HTMLButtonElement>('.exports button')!.click();
		await until(() => !!document.querySelector('.ask.done .will')?.textContent?.includes('Copied the table'), 'Table copied');
		const tsv = await navigator.clipboard.readText();
		const csv = await download();
		const rows = [['Regular moon', 'Group', ...(partial ? ['List status'] : []), 'Wikidata item']];
		const moons = { Io: 'Q3123', Europa: 'Q3143', Ganymede: 'Q3169', Callisto: 'Q3134' };
		for (const [i, [label, id]] of Object.entries(moons).entries()) {
			rows.push([label, i < 2 ? 'On your list' : partial ? 'Likely matches' : 'Sure', ...(partial ? ['I couldn’t check Wikipedia list criteria. Some entries may be missing.'] : []), `https://www.wikidata.org/wiki/${id}`]);
		}
		check(tsv === rows.map((row) => row.join('\t')).join('\n'), `Wrong clipboard: ${tsv}`);
		check(csv === rows.map((row) => row.join(',')).join('\r\n'), `Wrong CSV: ${csv}`);
		return { outcome, requests, pending, replies: trace(), tsv, csv };
	} finally {
		worker.terminate();
	}
}
