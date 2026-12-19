// On a fresh dev page: await (await import('/src/lib/fixtures/check-question.ts')).checkQuestion(listPage)
import { scenes, sceneView } from './scenes.ts';
import type { FromWorker, ToWorker } from '../contract.ts';
import type { Page } from '../page.svelte.ts';
import { thumbnail } from '../view.ts';

export async function checkQuestion(page: Page) {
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
		page.start({ t: 'session', commands: scenes.asking.commands, labels: {} });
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
		page.retry();
		if (!requests.some((m) => m.type === 'cancel' && m.id === held)) throw new Error('No cancellation');
		reply({ type: 'view', id: held, view, done: true });
		await new Promise(requestAnimationFrame);
		expectWaiting();
		reply({ type: 'error', id: request(), message: 'Interrupted' });
		await until(() => document.body.innerText.includes('Interrupted') && !visible('.asked'), 'Retry offered');
		document.querySelector<HTMLButtonElement>('.naming p button')!.click();
		const next = sceneView(scenes.answered);
		if (next.question?.kind !== 'thing') throw new Error('Expected a second subject');
		const subject = next.question.thing;
		reply({ type: 'view', id: request(), view: next, done: true });
		await until(() => !!visible('.asked') && document.querySelector('.asked h2')!.textContent!.includes(subject.label)
			&& document.querySelector('.asked .about')?.textContent === subject.description && !!visible('.answers button'), 'Second question ready');
		const photo = document.querySelector<HTMLImageElement>('.asked img');
		if (subject.image && photo?.src !== thumbnail(subject.image, 120)) throw new Error('Wrong question image');
		const no = document.querySelectorAll<HTMLButtonElement>('.ask .answers button')[1];
		no.dispatchEvent(new PointerEvent('pointerenter'));
		no.click();
		await until(() => !!document.querySelector('.working')?.textContent, 'No pending');
		expectWaiting();
		const last = page.commands.at(-1);
		if (last?.t !== 'answer' || last.thing !== subject.id || last.value !== 'no') throw new Error('Wrong answer recorded');
		reply({ type: 'view', id: request(), view: sceneView(scenes.guessed), done: true });
		await until(() => !!visible('.answers.closing') && !visible('.asked img'), 'Closing question ready');
	} finally {
		Worker.prototype.postMessage = post;
	}
}
