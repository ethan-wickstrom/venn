// On a fresh dev page: await (await import('/src/lib/fixtures/check-question.ts')).checkQuestion(listPage)
import { scenes, sceneView } from './scenes.ts';
import type { FromWorker, ToWorker } from '../contract.ts';
import type { Page } from '../page.svelte.ts';
import { initial } from '../view.ts';

export async function checkQuestion(page: Page, verifyExports?: (partial: boolean) => Promise<void>) {
	const requests: ToWorker[] = [];
	const post = Worker.prototype.postMessage;
	let worker: Worker;
	Worker.prototype.postMessage = function (this: Worker, message: ToWorker) {
		worker = this;
		requests.push(message);
		performance.mark(`${message.type} ${message.id}`);
	};
	const reply = (data: FromWorker) => {
		performance.mark(`${data.type} ${data.id}`);
		worker.dispatchEvent(new MessageEvent('message', { data }));
	};
	const request = () => requests.findLast((m) => m.type === 'session')!.id;
	const until = async (condition: () => boolean, description: string) => {
		const start = performance.now();
		while (!condition()) {
			if (performance.now() - start > 3000) throw new Error(description);
			await new Promise(requestAnimationFrame);
		}
		performance.mark(description);
	};
	const visible = (selector: string) => document.querySelector(selector)?.checkVisibility({ visibilityProperty: true });
	const expectWaiting = () => {
		if (visible('.asked') || visible('.answers button') || !page.pending) throw new Error('An unfinished question is visible');
		const old = document.querySelector<HTMLButtonElement>('.answers button')!;
		old.dispatchEvent(new PointerEvent('pointerenter'));
		old.click();
		if (page.aim !== null) throw new Error('Previewed a stale answer');
	};
	try {
		page.start({ _tag: 'session', commands: scenes.asking.commands, labels: {} });
		const view = sceneView(scenes.asking);
		reply({ type: 'view', id: request(), view, done: true });
		await until(() => !!visible('.ask .answers button'), 'First question ready');
		const yes = document.querySelector<HTMLButtonElement>('.ask .answers button')!;
		yes.focus();
		yes.click();
		const held = request();
		await until(() => !!document.querySelector('.working')?.textContent, 'Answer pending');
		expectWaiting();
		document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
		if (page.asked !== 1 || request() !== held) throw new Error('Accepted a second answer');
		page.start({ _tag: 'session', commands: page.commands, labels: page.labels });
		if (!requests.some((m) => m.type === 'cancel' && m.id === held)) throw new Error('No cancellation');
		reply({ type: 'view', id: held, view, done: true });
		await new Promise(requestAnimationFrame);
		expectWaiting();
		const interrupted = request();
		reply({ type: 'error', id: interrupted, message: 'Interrupted' });
		await until(() => request() !== interrupted, 'Retried automatically');
		expectWaiting();
		const next = sceneView(scenes.answered);
		if (next.question?.kind !== 'thing') throw new Error('Expected a second subject');
		const subject = next.question.thing;
		reply({ type: 'view', id: request(), view: next, done: true });
		await until(() => !!visible('.asked') && document.querySelector('.asked h2')!.textContent!.includes(subject.label)
			&& document.querySelector('.asked .about')?.textContent === subject.description && !!visible('.answers button'), 'Second question ready');
		if (document.querySelector('.asked .initial')?.textContent !== initial(subject.label)) throw new Error('Wrong question initial');
		const no = document.querySelectorAll<HTMLButtonElement>('.ask .answers button')[1];
		no.dispatchEvent(new PointerEvent('pointerenter'));
		no.click();
		await until(() => !!document.querySelector('.working')?.textContent, 'No pending');
		expectWaiting();
		const last = page.commands.at(-1);
		if (last?.t !== 'answer' || last.thing !== subject.id || last.value !== 'no') throw new Error('Wrong answer recorded');
		const closing = sceneView(scenes.guessed);
		closing.status = { ...closing.status, partial: 'list' };
		const closingId = request();
		reply({ type: 'view', id: closingId, view: closing, done: true });
		await until(() => !!visible('.answers.closing') && !visible('.asked img'), 'Closing question ready');
		reply({ type: 'view', id: closingId, view: next, done: true });
		page.answer(next.question, 'yes');
		if (page.pending || page.view.question?.kind !== 'closing') throw new Error('Reopened an obsolete question');
		if (!visible('.warning') || document.querySelector('.guess .sure, .change, .ring[aria-label*="in 10"]')
			|| /in 10|\bSure\b/.test(document.querySelector('table')!.innerText)) throw new Error('Unqualified partial result');
		document.querySelector<HTMLButtonElement>('.answers.closing button')!.click();
		const picked = sceneView(scenes.picked);
		reply({ type: 'view', id: request(), view: { ...picked, status: { ...picked.status, partial: 'list' } }, done: true });
		await until(() => !!visible('.guess.done') && !!visible('.warning'), 'Partial confirmation');
		page.restart();
		page.start({ _tag: 'session', commands: scenes.picked.commands, labels: {} });
		const original = request();
		reply({ type: 'view', id: original, view: { ...picked, status: { ...picked.status, partial: 'list' } }, done: true });
		await until(() => request() !== original, 'Automatic repair');
		const retry = requests.at(-1);
		if (retry?.type !== 'session' || !retry.retry) throw new Error('Did not request fresh data');
		reply({ type: 'view', id: retry.id, view: picked, done: true });
		await until(() => !!visible('.guess.done') && !visible('.warning') && page.recovered, 'Result updated after retry');
		if (verifyExports) {
			await verifyExports(false);
			page.restart();
			page.start({ _tag: 'session', commands: scenes.picked.commands, labels: {} });
			const pending = request();
			const partial = { ...picked, status: { ...picked.status, partial: 'list' as const, gaps: ['categories'] as const } };
			reply({ type: 'view', id: pending, view: partial, done: true });
			await until(() => request() !== pending, 'Retry partial export');
			reply({ type: 'view', id: request(), view: partial, done: true });
			await new Promise(requestAnimationFrame);
			if (!visible('.warning') || page.recovered) throw new Error('Lost the warning after an exhausted retry');
			await verifyExports(true);
		}
		page.restart();
		page.start({ _tag: 'session', commands: scenes.asking.commands, labels: {} });
		const shown = request();
		reply({ type: 'view', id: shown, view: { ...view, status: { ...view.status, partial: 'list' } }, done: true });
		await until(() => request() !== shown, 'Repair while answering');
		const card = page.view.question;
		reply({ type: 'view', id: request(), view: next, done: true });
		await new Promise(requestAnimationFrame);
		if (page.view.question !== card || !visible('.warning')) throw new Error('Repair changed a live question');
		page.answer(card, 'yes');
		reply({ type: 'view', id: request(), view: next, done: true });
		await until(() => page.recovered && !visible('.warning'), 'New evidence after answer');
		if (page.view.change || visible('.change')) throw new Error('Compared an answer to a hidden result');
		page.restart();
		page.start({ _tag: 'session', commands: scenes.guessed.commands, labels: {} });
		const proposal = request();
		reply({ type: 'view', id: proposal, view: closing, done: true });
		await until(() => request() !== proposal, 'Repair during confirmation');
		const offered = page.view.question;
		if (offered?.kind !== 'closing') throw new Error('Expected a closing question');
		reply({ type: 'view', id: request(), view: { ...next, status: { ...next.status, partial: 'list' } }, done: true });
		await new Promise(requestAnimationFrame);
		if (page.view.question !== offered || !visible('.warning')) throw new Error('Partial repair replaced the proposal');
		document.querySelector<HTMLButtonElement>('.answers.closing button')!.click();
		const pick = page.commands.at(-1);
		if (pick?.t !== 'pick' || pick.list !== offered.list) throw new Error('Confirmed the wrong proposal');
		reply({ type: 'view', id: request(), view: { ...next, status: { ...next.status, partial: 'list' } }, done: true });
		await until(() => !!visible('.asked') && !!visible('.warning') && !visible('.exports'), 'Replacement requires a new answer');
		page.restart();
		page.start({ _tag: 'session', commands: scenes.asking.commands, labels: {} });
		const empty = request();
		const nothing = sceneView(scenes.nothing);
		const inconclusive = { ...nothing, named: view.named, status: { ...nothing.status, partial: 'list' as const } };
		for (const done of [false, true]) reply({ type: 'view', id: empty, view: inconclusive, done });
		await until(() => request() !== empty, 'Retry inconclusive search');
		const waiting = page.pending && visible('.work') && page.status.phase === 'reading';
		for (const done of [false, true]) reply({ type: 'view', id: request(), view: { ...view, status: { ...view.status, partial: 'list' } }, done });
		await new Promise(requestAnimationFrame);
		if (!waiting || page.view.question !== view.question) throw new Error(`Retry: waiting=${waiting}, final phase=${page.view.status.phase}`);
		await until(() => !!visible('.asked') && !!visible('.warning') && !page.recovered, 'Useful partial result after no match');
		page.restart();
		page.start({ _tag: 'session', commands: scenes.asking.commands, labels: {} });
		const refused = request();
		reply({ type: 'view', id: refused, view: inconclusive, done: true });
		await until(() => request() !== refused, 'Retry before exhaustion');
		reply({ type: 'view', id: request(), view: inconclusive, done: true });
		await until(() => !!visible('[role=alert]') && !page.pending && !visible('.exports') && !visible('.asked'), 'No usable result after retry');
	} finally {
		Worker.prototype.postMessage = post;
	}
}
