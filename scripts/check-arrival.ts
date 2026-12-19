// With npm run dev running: node scripts/check-arrival.ts http://localhost:5173
import { execFileSync } from 'node:child_process';

const run = (...args: string[]) => execFileSync('agent-browser', ['--session', `arrival-${process.pid}`, ...args], { encoding: 'utf8' });
const evaluate = (code: string) => JSON.parse(run('eval', code));
const failures: string[] = [];
try {
	for (const phase of ['visible', 'hidden', 'checked', 'updating', 'animating', 'failure']) {
		run('open', process.argv[2] ?? 'http://localhost:5173');
		run('wait', '--fn', '!!window.listPage');
		evaluate(`import('/src/lib/fixtures/scenes.ts').then(({scenes, sceneView}) => {
			const phase = '${phase}', start = document.startViewTransition.bind(document);
			window.events = [];
			window.errors = [];
			addEventListener('unhandledrejection', e => errors.push(e.reason.message));
			addEventListener('error', e => errors.push(e.message));
			document.addEventListener('visibilitychange', () => events.push(document.visibilityState));
			// Stop at the outbound answer, before any live work starts.
			Worker.prototype.postMessage = message => {
				if (message.type === 'session') events.push(message.commands.at(-1));
			};
			const cards = new Set();
			new MutationObserver(() => {
				const card = document.querySelector('.ask h2');
				if (card && !cards.has(card)) { cards.add(card); events.push('rendered'); }
			}).observe(document.body, {subtree:true, childList:true});
			document.startViewTransition = update => {
				events.push('start');
				const apply = async () => {
					if (phase === 'updating') {
						events.push('waiting');
						await new Promise(resolve => document.addEventListener('visibilitychange', resolve, {once:true}));
					}
					events.push('update');
					await update();
					if (phase === 'failure') throw new Error('injected update failure');
				};
				// Widen the otherwise synchronous gap after the app's visibility check.
				if (phase === 'checked') {
					const hidden = new Promise(resolve => document.addEventListener('visibilitychange', resolve, {once:true}));
					return { ready: hidden.then(() => {
						const transition = start(apply);
						transition.finished.then(() => events.push('finished'));
						return transition.ready;
					}) };
				}
				const transition = start(apply);
				if (phase === 'animating') transition.ready.then(() => {
					for (const animation of document.getAnimations()) animation.pause();
					events.push('ready');
				});
				if (phase !== 'failure') transition.finished.then(() => events.push('finished'));
				return transition;
			};
			const arrive = () => {
				const scene = scenes.asking;
				listPage.start({t:'scene', commands:scene.commands, labels:{}, view:sceneView(scene)});
			};
			if (phase === 'hidden') document.addEventListener('visibilitychange', arrive, {once:true});
			else arrive();
			return true;
		})`);
		if (phase === 'checked') run('wait', '--fn', `events.includes('start')`);
		if (phase === 'updating') run('wait', '--fn', `events.includes('waiting')`);
		if (phase === 'animating') run('wait', '--fn', `events.includes('ready') && !events.includes('finished')`);
		if (phase !== 'visible' && phase !== 'failure') {
			run('tab', 'new', 'about:blank');
			run('wait', '400');
			run('tab', 't1');
		}
		run('wait', '--fn', `!document.activeViewTransition && document.querySelector('.ask:not(.waiting) h2')?.textContent.includes('Gladiator')`);
		run('click', '.answers button:nth-child(2)');
		run('wait', '150');
		const { events, errors } = evaluate('({events,errors})');
		console.log(phase, JSON.stringify({events,errors}));
		const count = (key: string) => events.filter((e: unknown) => e === key).length;
		const answers = events.filter((e: unknown) => typeof e === 'object');
		if (count('rendered') !== 1 || count('update') !== (phase === 'hidden' ? 0 : 1) ||
			answers.length !== 1 || answers[0].thing !== 'Q128518' || answers[0].value !== 'no') failures.push(`${phase}: update or answer`);
		if (phase === 'failure' ? !errors.includes('injected update failure') : errors.length) failures.push(`${phase}: rejection`);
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
