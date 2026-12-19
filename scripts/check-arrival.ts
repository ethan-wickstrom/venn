// With bun run dev running: node scripts/check-arrival.ts http://localhost:5173
import { execFileSync } from 'node:child_process';

const run = (...args: string[]) => execFileSync('agent-browser', ['--session', `arrival-${process.pid}`, ...args], { encoding: 'utf8' });
const evaluate = (code: string) => JSON.parse(run('eval', code));
const failures: string[] = [];
try {
	for (const phase of ['visible', 'hidden', 'checked', 'updating', 'animating', 'failure', 'invalid-visible', 'invalid-hidden']) {
		run('open', process.argv[2] ?? 'http://localhost:5173');
		run('wait', '--fn', '!!window.listPage');
		evaluate(`import('/src/lib/fixtures/scenes.ts').then(async ({scenes, sceneView}) => {
			const phase = '${phase}', start = document.startViewTransition.bind(document);
			window.events = [];
			window.errors = [];
			performance.clearMarks('question-entry');
			window.injected = new DOMException('unrelated callback error', 'InvalidStateError');
			window.promises = {};
			addEventListener('unhandledrejection', e => {
				const source = Object.keys(promises).find(key => promises[key] === e.promise) ?? 'other';
				errors.push({source, name:e.reason.name, message:e.reason.message, injected:e.reason === injected});
			});
			addEventListener('error', e => errors.push({source:'window', message:e.message}));
			document.addEventListener('visibilitychange', () => events.push(document.visibilityState));
			// Stop at the outbound answer, before any live work starts.
			(await import('/src/lib/browser.ts')).engine.connect = () => ({ session: commands => events.push(commands.at(-1)), cancel() {}, close() {} });
			const cards = new Set();
			new MutationObserver(() => {
				const card = document.querySelector('.ask h2');
				if (card && !cards.has(card)) { cards.add(card); events.push('rendered'); }
			}).observe(document.body, {subtree:true, childList:true});
			document.startViewTransition = update => {
				events.push('start');
				const apply = async () => {
					if (phase === 'updating' || phase === 'invalid-hidden') {
						events.push('waiting');
						await new Promise(resolve => document.addEventListener('visibilitychange', resolve, {once:true}));
					}
					events.push('update');
					await update();
					if (phase.startsWith('invalid-')) {
						events.push('throw-' + document.visibilityState);
						throw injected;
					}
					if (phase === 'failure') throw new Error('injected update failure');
				};
				const begin = () => {
					const transition = start(apply);
					for (const key of ['ready','updateCallbackDone','finished']) promises[key] = transition[key];
					// Identify the app's derived promise without installing our own rejection handler.
					if (phase.startsWith('invalid-')) transition.ready.catch = handler => {
						promises.afterCatch = Promise.prototype.catch.call(transition.ready, handler);
						return promises.afterCatch;
					};
					if (phase !== 'failure' && !phase.startsWith('invalid-')) transition.finished.then(() => events.push('finished'));
					return transition;
				};
				// Widen the otherwise synchronous gap after the app's visibility check.
				if (phase === 'checked') {
					const hidden = new Promise(resolve => document.addEventListener('visibilitychange', resolve, {once:true}));
					const started = hidden.then(begin);
					return { ready: started.then(t => t.ready), updateCallbackDone: started.then(t => t.updateCallbackDone) };
				}
				const transition = begin();
				if (phase === 'animating') transition.ready.then(() => {
					for (const animation of document.getAnimations()) animation.pause();
					events.push('ready');
				});
				return transition;
			};
			const arrive = () => {
				const scene = scenes.asking;
				listPage.start({_tag:'scene', commands:scene.commands, labels:{}, view:sceneView(scene)});
			};
			if (phase === 'hidden') document.addEventListener('visibilitychange', arrive, {once:true});
			else arrive();
			return true;
		})`);
		if (phase === 'checked') run('wait', '--fn', `events.includes('start')`);
		if (phase === 'updating' || phase === 'invalid-hidden') run('wait', '--fn', `events.includes('waiting')`);
		if (phase === 'animating') run('wait', '--fn', `events.includes('ready') && !events.includes('finished')`);
		if (phase !== 'visible' && phase !== 'failure' && phase !== 'invalid-visible') {
			run('tab', 'new', 'about:blank');
			run('wait', '400');
			run('tab', 't1');
		}
		run('wait', '--fn', `!document.activeViewTransition && document.querySelector('.ask:not(.waiting) h2')?.textContent.includes('Gladiator')`);
		run('click', '.answers button:nth-child(2)');
		run('wait', '150');
		// Attaching rejection handlers before sampling unhandledrejection would change the result.
		const { events, errors, marks, outcomes } = evaluate(`(async () => {
			const outcomes = {};
			for (const [key, promise] of Object.entries(promises)) {
				try { await promise; outcomes[key] = 'fulfilled'; }
				catch (error) { outcomes[key] = error === injected ? 'injected' : error.name; }
			}
			return { events, errors, marks:performance.getEntriesByName('question-entry').map(m => m.detail), outcomes };
		})()`);
		console.log(phase, JSON.stringify({events,errors,marks,outcomes}));
		const hidden = ['hidden','checked','updating','invalid-hidden'].includes(phase);
		if (marks.length !== 1 || !marks[0].entered || marks[0].hidden !== hidden) failures.push(`${phase}: application`);
		const count = (key: string) => events.filter((e: unknown) => e === key).length;
		const answers = events.filter((e: unknown) => typeof e === 'object');
		if (count('rendered') !== 1 || count('update') !== (phase === 'hidden' ? 0 : 1) ||
			answers.length !== 1 || answers[0].thing !== 'Q128518' || answers[0].value !== 'no') failures.push(`${phase}: update or answer`);
		if (phase.startsWith('invalid-')) {
			if (count(hidden ? 'throw-hidden' : 'throw-visible') !== 1 || outcomes.ready !== 'injected' ||
				outcomes.updateCallbackDone !== 'injected' || outcomes.finished !== 'injected' || outcomes.afterCatch !== 'injected' ||
				!errors.some((e: { source: string }) => e.source === 'afterCatch') || errors.some((e: { injected: boolean }) => !e.injected))
				failures.push(`${phase}: callback failure`);
		} else if (phase === 'failure' ? !errors.some((e: Error) => e.message === 'injected update failure') : errors.length) {
			failures.push(`${phase}: rejection`);
		}
		if (phase === 'checked' && (outcomes.ready !== 'InvalidStateError' || outcomes.updateCallbackDone !== 'fulfilled' ||
			outcomes.finished !== 'fulfilled')) failures.push(`${phase}: skipped animation`);
		if (phase === 'checked' || phase === 'updating' || phase === 'animating') {
			const boundary = { checked: 'start', updating: 'waiting', animating: 'ready' }[phase];
			if (events.indexOf('hidden') <= events.indexOf(boundary) || events.indexOf('finished') <= events.indexOf('hidden'))
				failures.push(`${phase}: not interrupted`);
		}
	}
} finally {
	run('close');
}
if (failures.length) throw new Error(failures.join(', '));
