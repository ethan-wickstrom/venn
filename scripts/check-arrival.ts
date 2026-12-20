// With bun run dev running: bun scripts/check-arrival.ts http://localhost:5173
import { BunRuntime } from '@effect/platform-bun';
import * as Arr from 'effect/Array';
import * as Console from 'effect/Console';
import * as Effect from 'effect/Effect';
import * as Function from 'effect/Function';
import * as Option from 'effect/Option';
import * as Rec from 'effect/Record';
import * as S from 'effect/Schema';
import { AgentBrowser, CheckFailed, decodeBoolean, decodeTrue } from './agent-browser.ts';

// Events are phase names and the last command of each session the stub engine received.
const outcome = S.optionalKey(S.String);
const Sample = S.Struct({
	events: S.Array(S.Union([S.String, S.Null, S.Struct({ _tag: S.String, thing: S.optionalKey(S.String), value: S.optionalKey(S.String) })])),
	errors: S.Array(S.Struct({ source: S.String, name: S.optionalKey(S.String), message: S.optionalKey(S.String), injected: S.optionalKey(S.Boolean) })),
	marks: S.Array(S.Struct({ entered: S.Boolean, hidden: S.Boolean })),
	// The page settles each promise it recorded, under these names.
	outcomes: S.Struct({ ready: outcome, updateCallbackDone: outcome, finished: outcome, afterCatch: outcome })
});
type Observed = typeof Sample.Type;
const decodeSample = S.decodeEffect(S.fromJsonString(Sample));
const encodeSample = S.encodeEffect(S.fromJsonString(Sample));

const PHASES = ['visible', 'Enter', 'Space', 'field', 'restart', 'hidden', 'checked', 'updating', 'animating', 'failure', 'invalid-visible', 'invalid-hidden'] as const;
type Phase = (typeof PHASES)[number];
const BACKGROUNDED: ReadonlyArray<Phase> = ['hidden', 'checked', 'updating', 'animating', 'invalid-hidden'];
const HIDDEN_ON_ARRIVAL: ReadonlyArray<Phase> = ['hidden', 'checked', 'updating', 'invalid-hidden'];
const INVALID: ReadonlyArray<Phase> = ['invalid-visible', 'invalid-hidden'];
// The event each interrupted phase must have reached before its tab was hidden.
const BOUNDARIES: Readonly<Record<string, string>> = { checked: 'start', updating: 'waiting', animating: 'ready' };
const NO = '.answers:not([inert]) button:nth-child(2)';

// Installs the stub engine and the transition probes for one phase, then shows the first question.
const ARRIVE = `(phase) => import('/src/lib/fixtures/scenes.ts').then(async ({scenes, sceneView}) => {
		const start = document.startViewTransition.bind(document);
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
	})`;
// Attaching rejection handlers before sampling unhandledrejection would change the result.
const SAMPLE = `(async () => {
		const outcomes = {};
		for (const [key, promise] of Object.entries(promises)) {
			try { await promise; outcomes[key] = 'fulfilled'; }
			catch (error) { outcomes[key] = error === injected ? 'injected' : error.name; }
		}
		return { events, errors, marks:performance.getEntriesByName('question-entry').map(m => m.detail), outcomes };
	})()`;

/** Opens the page and brings up the first question the way `phase` exercises. */
const arrive = Effect.fn('arrive')(function* (phase: Phase) {
	const { run, evaluate } = yield* AgentBrowser;
	yield* run('open', process.argv[2] ?? 'http://localhost:5173');
	yield* run('wait', '--fn', '!!window.listPage');
	yield* evaluate(decodeTrue, `(${ARRIVE})('${phase}')`);
	if (phase === 'checked') yield* run('wait', '--fn', `events.includes('start')`);
	if (phase === 'updating' || phase === 'invalid-hidden') yield* run('wait', '--fn', `events.includes('waiting')`);
	if (phase === 'animating') yield* run('wait', '--fn', `events.includes('ready') && !events.includes('finished')`);
	if (Arr.contains(BACKGROUNDED, phase)) {
		yield* run('tab', 'new', 'about:blank');
		yield* run('wait', '400');
		yield* run('tab', 't1');
	}
	yield* run('wait', '--fn', `!document.activeViewTransition && document.querySelector('.ask:not(.waiting) h2')?.textContent.includes('Gladiator')`);
});

/** Answers No to the first question and returns where focus went wrong. */
const answerNo = Effect.fn('answerNo')(function* (phase: Phase) {
	const { run, evaluate } = yield* AgentBrowser;
	const failures: Array<string> = [];
	if (phase === 'field' || phase === 'restart') {
		const kept = yield* evaluate(decodeBoolean, 'document.activeElement === target');
		if (!kept) failures.push(`${phase}: question stole focus`);
	}
	if (phase === 'visible' || phase === 'Enter' || phase === 'Space') {
		const focused = yield* evaluate(decodeBoolean, `document.activeElement.matches('.question')`);
		if (!focused) failures.push(`${phase}: first question did not receive focus`);
	}
	if (phase === 'Enter' || phase === 'Space') {
		yield* run('focus', NO);
		yield* run('press', phase);
	} else yield* run('click', NO);
	yield* run('wait', '--fn', `!!document.querySelector('.ask:not(.waiting) .answers.closing:not([inert])')`);
	const kept = yield* evaluate(decodeBoolean, `document.activeElement.matches('.question')`);
	if (!kept) failures.push(`${phase}: lost focus after No`);
	return failures;
});

/** What the sampled events, errors, marks and promise outcomes say went wrong in `phase`. */
const judge = (phase: Phase, { events, errors, marks, outcomes }: Observed): ReadonlyArray<string> => {
	const failures: Array<string> = [];
	const hidden = Arr.contains(HIDDEN_ON_ARRIVAL, phase);
	const [mark] = marks;
	if (marks.length !== 1 || mark === undefined || !mark.entered || mark.hidden !== hidden) failures.push(`${phase}: application`);
	const count = (key: string) => Arr.countBy(events, (event) => event === key);
	const position = (key: string) => Option.getOrElse(Arr.findFirstIndex(events, (event) => event === key), () => -1);
	const answers = Function.pipe(events, Arr.filter((event) => typeof event !== 'string'));
	const [answer] = answers;
	if (count('rendered') !== 2 || count('update') !== (phase === 'hidden' ? 0 : 1) ||
		answers.length !== 1 || answer?.thing !== 'Q128518' || answer.value !== 'no') failures.push(`${phase}: update or answer`);
	const someError = (predicate: (error: Observed['errors'][number]) => boolean) => Function.pipe(errors, Arr.some((error) => predicate(error)));
	if (Arr.contains(INVALID, phase)) {
		if (count(hidden ? 'throw-hidden' : 'throw-visible') !== 1 || outcomes.ready !== 'injected' ||
			outcomes.updateCallbackDone !== 'injected' || outcomes.finished !== 'injected' || outcomes.afterCatch !== 'injected' ||
			!someError((error) => error.source === 'afterCatch') || someError((error) => error.injected !== true))
			failures.push(`${phase}: callback failure`);
	} else if (phase === 'failure' ? !someError((error) => error.message === 'injected update failure') : errors.length > 0) {
		failures.push(`${phase}: rejection`);
	}
	if (phase === 'checked' && (outcomes.ready !== 'InvalidStateError' || outcomes.updateCallbackDone !== 'fulfilled' ||
		outcomes.finished !== 'fulfilled')) failures.push(`${phase}: skipped animation`);
	const boundary = Rec.get(BOUNDARIES, phase);
	if (Option.isSome(boundary) && (position('hidden') <= position(boundary.value) || position('finished') <= position('hidden')))
		failures.push(`${phase}: not interrupted`);
	return failures;
};

/** Runs one phase and returns its failures. */
const check = Effect.fn('check')(function* (phase: Phase) {
	const { evaluate } = yield* AgentBrowser;
	yield* arrive(phase);
	const focus = yield* answerNo(phase);
	const sample = yield* evaluate(decodeSample, SAMPLE);
	const line = yield* encodeSample(sample);
	yield* Console.log(phase, line);
	return [...focus, ...judge(phase, sample)];
});

const main = Effect.forEach(PHASES, (phase) => check(phase), { concurrency: 1 }).pipe(
	Effect.map((failures) => Arr.flatten(failures)),
	Effect.filterOrFail((failures) => failures.length === 0, (failures) => CheckFailed.make({ message: Arr.join(failures, ', ') }))
);

BunRuntime.runMain(main.pipe(Effect.provide(AgentBrowser.layer('arrival'))));
