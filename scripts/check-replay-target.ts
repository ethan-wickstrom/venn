// bun scripts/check-replay-target.ts http://localhost:5173
import { BunRuntime } from '@effect/platform-bun';
import * as Arr from 'effect/Array';
import * as Console from 'effect/Console';
import * as Effect from 'effect/Effect';
import * as S from 'effect/Schema';
import { AgentBrowser, CheckFailed, decodeTrue } from './agent-browser.ts';

// With no samples, Math.min and Math.max give infinities, which JSON writes as null.
const Stats = S.Struct({ frames: S.Finite, min: S.NullOr(S.Finite), max: S.NullOr(S.Finite), misses: S.Finite, focused: S.Boolean, empty: S.Boolean });
const Input = S.Struct({ type: S.String, button: S.Boolean, x: S.Finite, y: S.Finite, diagram: S.Boolean });
const Trace = S.Struct({ stats: Stats, events: S.Array(Input) });
type Traced = typeof Trace.Type;
const decodeStats = S.decodeEffect(S.fromJsonString(Stats));
const decodeInputs = S.decodeEffect(S.fromJsonString(S.Array(Input)));
const decodePoint = S.decodeEffect(S.fromJsonString(S.Tuple([S.Finite, S.Finite])));
const encodeTrace = S.encodeEffect(S.fromJsonString(Trace));
const VIEWPORTS = [[320, 909], [400, 700], [669, 996], [1440, 900]] as const;

// The navigation test covers Tab order. Here start with a fully visible button.
const TRACE = `document.fonts.ready.then(() => {
	const button = document.querySelector('.again');
	button.scrollIntoView({block:'center', behavior:'instant'});
	button.focus();
	window.trace?.abort();
	window.trace = new AbortController();
	const {signal} = trace;
	window.samples = [];
	window.inputs = [];
	window.center = () => {
		const r = button.getBoundingClientRect();
		return [r.x + r.width/2, r.y + r.height/2];
	};
	const [x,y] = center();
	const sample = () => {
		if (signal.aborted) return;
		samples.push({y:center()[1], hit:document.elementFromPoint(x,y) === button,
			focus:document.activeElement === button, diagram:!!document.querySelector('.diagram')});
		requestAnimationFrame(sample);
	};
	requestAnimationFrame(sample);
	for (const type of ['pointerdown','pointerup','click']) document.addEventListener(type, e => {
		inputs.push({type, button:e.target === button, x:e.clientX, y:e.clientY, diagram:!!document.querySelector('.diagram')});
	}, {signal, capture:true});
	return true;
})`;
const STATS = `(() => {
	const ys = samples.map(s => s.y);
	return { frames:samples.length, min:Math.min(...ys), max:Math.max(...ys), misses:samples.filter(s=>!s.hit).length,
		focused:samples.every(s=>s.focus), empty:samples.some(s=>!s.diagram) };
})()`;

/** What the frames sampled during one replay and the inputs of the next say went wrong at `width`. */
const judge = (width: number, { stats, events }: Traced): ReadonlyArray<string> => {
	const failures: Array<string> = [];
	const [, , down, up, click] = events;
	if (down === undefined || !down.button || down.diagram || up === undefined || !up.diagram || down.x !== up.x || down.y !== up.y)
		failures.push(`${width}: press did not span opening`);
	if (up?.button !== true || click?.button !== true || events.length !== 5) failures.push(`${width}: lost activation`);
	if (!stats.empty || !stats.focused || stats.misses !== 0 || stats.max === null || stats.min === null || stats.max - stats.min > 1) failures.push(`${width}: unstable`);
	return failures;
};

/** Replays once while sampling the button, then presses it during the next replay's opening. */
const replay = Effect.fn('replay')(function* (width: number, height: number) {
	const { run, evaluate } = yield* AgentBrowser;
	yield* run('set', 'viewport', String(width), String(height));
	yield* run('wait', '.diagram');
	yield* evaluate(decodeTrue, TRACE);
	yield* run('press', 'Enter');
	yield* run('wait', '--fn', `document.querySelector('.line').textContent.includes('fill in')`);
	const stats = yield* evaluate(decodeStats, STATS);
	// Start a second replay. Press at the *current* center while the circles are absent,
	// then release without retargeting after they appear.
	yield* run('press', 'Enter');
	const [x, y] = yield* evaluate(decodePoint, 'center()');
	yield* run('mouse', 'move', String(x), String(y));
	yield* run('mouse', 'down');
	yield* run('wait', '.diagram');
	yield* run('mouse', 'up');
	const events = yield* evaluate(decodeInputs, 'inputs');
	const line = yield* encodeTrace({ stats, events });
	yield* Console.log(`${width}x${height}`, line);
	return judge(width, { stats, events });
});

const main = Effect.gen(function* () {
	const { run } = yield* AgentBrowser;
	yield* run('open', process.argv[2] ?? 'http://localhost:5173');
	yield* run('wait', '.again');
	const failures = yield* Effect.forEach(VIEWPORTS, ([width, height]) => replay(width, height), { concurrency: 1 });
	return Arr.flatten(failures);
}).pipe(Effect.filterOrFail((failures) => failures.length === 0, (failures) => CheckFailed.make({ message: Arr.join(failures, ', ') })));

BunRuntime.runMain(main.pipe(Effect.provide(AgentBrowser.layer('target'))));
