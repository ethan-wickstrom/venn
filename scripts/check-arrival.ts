// With bun run dev running: bun scripts/check-arrival.ts http://localhost:5173
import { execFileSync } from 'node:child_process';
import * as S from 'effect/Schema';

const run = (...args: string[]) => execFileSync('agent-browser', ['--session', `arrival-${process.pid}`, ...args], { encoding: 'utf8' });
const evaluate = <A>(schema: S.Codec<A>, code: string) => S.decodeUnknownSync(S.fromJsonString(schema))(run('eval', code));
// Events are phase names and the last command of each session the stub engine received.
const Sample = S.Struct({
	events: S.Array(S.Union([S.String, S.Null, S.Struct({ _tag: S.String, thing: S.optionalKey(S.String), value: S.optionalKey(S.String) })])),
	errors: S.Array(S.Struct({ source: S.String, name: S.optionalKey(S.String), message: S.optionalKey(S.String), injected: S.optionalKey(S.Boolean) })),
	marks: S.Array(S.Struct({ entered: S.Boolean, hidden: S.Boolean })),
	outcomes: S.Record(S.String, S.String)
});
const failures: string[] = [];
try {
	for (const phase of ['visible', 'Enter', 'Space', 'field', 'restart', 'hidden', 'checked', 'updating', 'animating', 'failure', 'invalid-visible', 'invalid-hidden']) {
		run('open', process.argv[2] ?? 'http://localhost:5173');
		run('wait', '--fn', '!!window.listPage');
		evaluate(S.Literal(true), `import('/src/lib/fixtures/scenes.ts').then(async ({scenes, sceneView}) => {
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
			// Return the next question immediately, even if the answer animation is still running.
			(await import('/src/lib/fixtures/control.ts')).control(commands => {
				events.push(commands.at(-1));
				return sceneView(scenes.small);
			});
			const cards = new Set();
			new MutationObserver(() => {
				const card = document.querySelector('.ask h2');
				if (card && !cards.has(card)) { cards.add(card); events.push('rendered'); }
			}).observe(document.body, {subtree:true, childList:true});
			document.startViewTransition = update => {
				events.push('start');
				const apply = async () => {
					if (phase === 'field' || phase === 'restart') {
						window.target = document.querySelector(phase === 'field' ? '.field input' : '.restart');
						target.focus();
						if (document.activeElement !== target) throw Error('Focus did not move during transition');
					}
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
		if (['hidden', 'checked', 'updating', 'animating', 'invalid-hidden'].includes(phase)) {
			run('tab', 'new', 'about:blank');
			run('wait', '400');
			run('tab', 't1');
		}
		run('wait', '--fn', `!document.activeViewTransition && document.querySelector('.ask:not(.waiting) h2')?.textContent.includes('Gladiator')`);
		const no = '.answers:not([inert]) button:nth-child(2)';
		if (['field', 'restart'].includes(phase) && !evaluate(S.Boolean, 'document.activeElement === target')) {
			failures.push(`${phase}: question stole focus`);
		}
		if (['visible', 'Enter', 'Space'].includes(phase) && !evaluate(S.Boolean, `document.activeElement.matches('.question')`)) {
			failures.push(`${phase}: first question did not receive focus`);
		}
		if (phase === 'Enter' || phase === 'Space') {
			run('focus', no);
			run('press', phase);
		} else run('click', no);
		run('wait', '--fn', `!!document.querySelector('.ask:not(.waiting) .answers.closing:not([inert])')`);
		if (!evaluate(S.Boolean, `document.activeElement.matches('.question')`)) failures.push(`${phase}: lost focus after No`);
		// Attaching rejection handlers before sampling unhandledrejection would change the result.
		const { events, errors, marks, outcomes } = evaluate(Sample, `(async () => {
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
		const count = (key: string) => events.filter((e) => e === key).length;
		const answers = events.filter((e) => typeof e !== 'string');
		if (count('rendered') !== 2 || count('update') !== (phase === 'hidden' ? 0 : 1) ||
			answers.length !== 1 || answers[0]?.thing !== 'Q128518' || answers[0].value !== 'no') failures.push(`${phase}: update or answer`);
		if (phase.startsWith('invalid-')) {
			if (count(hidden ? 'throw-hidden' : 'throw-visible') !== 1 || outcomes.ready !== 'injected' ||
				outcomes.updateCallbackDone !== 'injected' || outcomes.finished !== 'injected' || outcomes.afterCatch !== 'injected' ||
				!errors.some((e) => e.source === 'afterCatch') || errors.some((e) => !e.injected))
				failures.push(`${phase}: callback failure`);
		} else if (phase === 'failure' ? !errors.some((e) => e.message === 'injected update failure') : errors.length) {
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
