// With bun run dev running: bun scripts/check-dock.ts http://localhost:5173
import { BunRuntime } from '@effect/platform-bun';
import * as Arr from 'effect/Array';
import * as Console from 'effect/Console';
import * as Effect from 'effect/Effect';
import * as Function from 'effect/Function';
import * as Num from 'effect/Number';
import * as S from 'effect/Schema';
import { AgentBrowser, CheckFailed, decodeBoolean, decodeTrue } from './agent-browser.ts';

const origin = new URL(process.argv[2] ?? 'http://localhost:5173');
const Rect = S.Struct({ x: S.Finite, y: S.Finite, width: S.Finite, height: S.Finite, top: S.Finite, right: S.Finite, bottom: S.Finite, left: S.Finite });
const Measure = S.Struct({
	x: S.Finite, y: S.Finite, bottom: S.Finite, top: S.Finite, height: S.Finite, hit: S.optionalKey(S.String),
	fixed: S.Boolean, focused: S.Boolean, clear: S.Boolean
});
type Measured = typeof Measure.Type;
const Part = S.Struct({ selector: S.String, bottom: S.Finite, top: S.Finite, clear: S.Boolean });
const decodeRect = S.decodeEffect(S.fromJsonString(Rect));
const decodeMeasure = S.decodeEffect(S.fromJsonString(Measure));
const encodeMeasure = S.encodeEffect(S.fromJsonString(Measure));
const decodeParts = S.decodeEffect(S.fromJsonString(S.Array(Part)));
const encodeParts = S.encodeEffect(S.fromJsonString(S.Array(Part)));
const decodeFrames = S.decodeEffect(S.fromJsonString(S.Array(S.Finite)));
const encodeFrames = S.encodeEffect(S.fromJsonString(S.Array(S.Finite)));
const VIEWPORTS = [[669, 996], [400, 909], [360, 640], [820, 720], [669, 639]] as const;
const METHODS = ['pointer', 'keyboard'] as const;

/** Reports a failed check on stderr and counts it: 1 if it failed, 0 if it held. */
const check = (ok: boolean, description: string) => (ok ? Effect.succeed(0) : Console.error(description).pipe(Effect.as(1)));

const measure = Effect.gen(function* () {
	const { evaluate } = yield* AgentBrowser;
	const result = yield* evaluate(decodeMeasure, `(() => {
		const button = document.querySelector('.showmore'), card = document.querySelector('.ask');
		const r = button.getBoundingClientRect(), dock = card.getBoundingClientRect();
		const x = r.x + r.width / 2, y = r.y + r.height / 2;
		const hit = document.elementFromPoint(x, y);
		return { x, y, bottom: r.bottom, top: dock.top, height: dock.height, hit: hit?.classList[0],
			fixed: getComputedStyle(card).position === 'fixed', focused: document.activeElement === button,
			clear: r.top >= 0 && r.bottom <= dock.top && button.contains(hit) };
	})()`);
	const line = yield* encodeMeasure(result);
	yield* Console.log(line);
	return result;
});

const wheelToEnd = Effect.gen(function* () {
	const { run } = yield* AgentBrowser;
	yield* run('mouse', 'move', '8', '80');
	yield* run('mouse', 'wheel', '8000');
	yield* run('wait', '--fn', 'Math.abs(scrollY + innerHeight - document.documentElement.scrollHeight) <= 1');
});

const bottom = Effect.andThen(wheelToEnd, measure);

/** Opens a partial recovery whose confirmation docks over the Callisto row. */
const openRecovery = Effect.gen(function* () {
	const { run, evaluate } = yield* AgentBrowser;
	yield* run('set', 'viewport', '320', '909', '2');
	yield* run('open', origin.href);
	yield* run('wait', '--fn', '!!window.listPage');
	yield* evaluate(decodeTrue, `import('/src/lib/fixtures/check-recovery.ts').then(({beginRecovery}) => {
		window.recovery = beginRecovery(listPage, 'partial');
		return true;
	})`);
	yield* run('wait', '--fn', `!listPage.pending && document.querySelector('.ask h2')?.textContent.includes('Himalia')`);
	yield* evaluate(decodeTrue, `document.querySelector('.answers button:nth-child(2)').click() || true`);
	yield* run('wait', '--fn', `document.querySelector('.closing:not([inert])') && document.querySelectorAll('tr[data-id]').length === 4 && !document.activeViewTransition`);
	yield* wheelToEnd;
});

/** The Callisto row stays visible and reachable by Tab above the docked confirmation. */
const callisto = Effect.gen(function* () {
	const { run, evaluate } = yield* AgentBrowser;
	const row = yield* evaluate(decodeParts, `['th a', '.about', 'button[title="Remove"]'].map(selector => {
		const target = document.querySelector('tr[data-id="Q3134"] ' + selector), r = target.getBoundingClientRect();
		const top = document.querySelector('.ask').getBoundingClientRect().top;
		return {selector, bottom:r.bottom, top, clear:r.top >= 0 && r.bottom <= top && target.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2))};
	})`);
	const line = yield* encodeParts(row);
	yield* Console.log('Callisto', line);
	const obstructed = yield* Function.pipe(row, Effect.forEach((part) => check(part.clear, `Obstructed Callisto ${part.selector}`), { concurrency: 1 }));
	yield* run('focus', 'tr[data-id="Q3169"] button[title="Remove"]');
	const missed = yield* Effect.forEach(['th a', 'button[title="Remove"]'], (selector) => Effect.gen(function* () {
		yield* run('press', 'Tab');
		const reached = yield* evaluate(decodeBoolean, `document.activeElement.matches('tr[data-id="Q3134"] ${selector}') && document.activeElement.getBoundingClientRect().bottom <= document.querySelector('.ask').getBoundingClientRect().top`);
		return yield* check(reached, `Missed Callisto ${selector}`);
	}), { concurrency: 1 });
	return Num.sumAll([...obstructed, ...missed]);
});

/** Hovering the docked Yes keeps it still, and pressing its original center confirms and undocks the list. */
const confirm = Effect.gen(function* () {
	const { run, evaluate } = yield* AgentBrowser;
	const yes = yield* evaluate(decodeRect, `document.querySelector('.closing button').getBoundingClientRect().toJSON()`);
	yield* run('mouse', 'move', String(yes.x + yes.width / 2), String(yes.y + yes.height / 2));
	const frames = yield* evaluate(decodeFrames, `(async () => {
		const button = document.querySelector('.closing button'), frames = [];
		for (let i = 0; i < 30; i++) {
			await new Promise(requestAnimationFrame);
			frames.push(button.getBoundingClientRect().top);
		}
		return frames;
	})()`);
	const line = yield* encodeFrames(frames);
	yield* Console.log('Confirmation', yes.top, line);
	const still = Function.pipe(frames, Arr.every((top) => Math.abs(top - yes.top) < 1));
	const hinted = still && (yield* evaluate(decodeBoolean, `!!document.querySelector('.will .on')`));
	const displaced = yield* check(hinted, 'Hover displaced confirmation');
	yield* run('mouse', 'down');
	yield* run('mouse', 'up');
	yield* run('wait', '500');
	const confirmed = yield* evaluate(decodeBoolean, `!recovery.errors.length && recovery.requests.length === 4 && listPage.commands.at(-1)._tag === 'pick'
		&& listPage.commands.at(-1).list === 'P361/P279*=Q3203' && !!document.querySelector('.ask.done')
		&& !document.querySelector('.closing') && !document.documentElement.style.getPropertyValue('--stuck-bottom')`);
	const undocked = yield* check(confirmed, 'Original center did not confirm and undock the selected list');
	return displaced + undocked;
});

const confirmation = Effect.gen(function* () {
	yield* openRecovery;
	const hidden = yield* callisto;
	const confirmed = yield* confirm;
	return hidden + confirmed;
});

/** Shows the asking scene at one viewport size and checks the dock at the bottom of the page. */
const openScene = Effect.fn('openScene')(function* (width: number, height: number) {
	const { run, evaluate } = yield* AgentBrowser;
	yield* run('set', 'viewport', String(width), String(height), '2');
	yield* run('open', origin.href);
	yield* run('wait', '--fn', '!!window.listPage');
	yield* evaluate(decodeTrue, `import('/src/lib/fixtures/scenes.ts').then(({ scenes, sceneView }) => {
		const scene = scenes.asking, view = sceneView(scene);
		if (${String(height === 640 || width === 820)}) view.question.thing.label = 'The Assassination of Jesse James by the Coward Robert Ford';
		listPage.start({_tag:'scene', commands:scene.commands, labels:{}, view});
		return true;
	})`);
	yield* run('wait', '.showmore');
	yield* run('wait', '650');
	const initial = yield* bottom;
	const mode = yield* check(initial.fixed === height >= 640, 'Wrong docking mode');
	const obstructed = yield* check(initial.fixed ? initial.clear : initial.hit === 'showmore', 'Obstructed at bottom');
	return { initial, failed: mode + obstructed };
});

/** Discloses the reason, then clicks Show more if it is still under the pointer. `clicked` is false when it was not. */
const pointer = Effect.fn('pointer')(function* (initial: Measured) {
	const { run } = yield* AgentBrowser;
	if (initial.fixed) {
		yield* run('click', '.whyline button');
		yield* run('wait', '500');
	}
	const expanded = yield* bottom;
	const failed = yield* check(!initial.fixed || (expanded.clear && expanded.height > initial.height), 'Obstructed or no growth after disclosure');
	if (expanded.hit !== 'showmore') return { failed, clicked: false };
	yield* run('mouse', 'move', String(expanded.x), String(expanded.y));
	yield* run('mouse', 'down');
	yield* run('mouse', 'up');
	return { failed, clicked: true };
});

/** With the dock fixed, hovering an answer neither moves it nor covers the focused Show more. */
const hoverAnswer = Effect.fn('hoverAnswer')(function* (tab: Measured) {
	const { run, evaluate } = yield* AgentBrowser;
	yield* evaluate(decodeTrue, `scrollBy(0, ${tab.bottom - tab.top + 6}) || true`);
	const answer = yield* evaluate(decodeRect, `document.querySelector('.answers button').getBoundingClientRect().toJSON()`);
	yield* run('mouse', 'move', String(answer.x + answer.width / 2), String(answer.y + answer.height / 2));
	yield* run('wait', '300');
	const hint = yield* measure;
	const steady = yield* evaluate(decodeBoolean, `Math.abs(document.querySelector('.answers button').getBoundingClientRect().top - ${answer.top}) < 1 && !!document.querySelector('.will .on')`);
	const displaced = yield* check(steady, 'Hover displaced the answer');
	const covered = yield* check(hint.clear && hint.focused, 'Answer hint covered focus');
	return displaced + covered;
});

/** Tabs to Show more, presses Enter, and checks that focus lands on the first new row. */
const keyboard = Effect.fn('keyboard')(function* (initial: Measured) {
	const { run, evaluate } = yield* AgentBrowser;
	yield* evaluate(decodeTrue, `(() => {
		const button = document.querySelector('.showmore');
		button.closest('tr').previousElementSibling.querySelector('button:last-child').focus();
		if (${String(initial.fixed)}) scrollBy(0, button.getBoundingClientRect().bottom - ${initial.top} + 8);
		return true;
	})()`);
	yield* run('press', 'Tab');
	const tab = yield* measure;
	const hidden = yield* check(tab.focused && (!tab.fixed || tab.clear), 'Tab did not reveal Show more');
	const hovered = tab.fixed ? yield* hoverAnswer(tab) : 0;
	yield* run('press', 'Enter');
	const landed = yield* evaluate(decodeBoolean, `(() => {
		const link = document.querySelectorAll('tr.doubt th a')[8], r = link.getBoundingClientRect();
		return document.activeElement === link && link.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
	})()`);
	const skipped = yield* check(landed, 'Focus skipped or obscured the first new row');
	return { failed: hidden + hovered + skipped, clicked: true };
});

const expandRows = Effect.fn('expandRows')(function* (width: number, height: number, method: (typeof METHODS)[number]) {
	const { evaluate } = yield* AgentBrowser;
	yield* Console.log(width, height, method);
	const { initial, failed } = yield* openScene(width, height);
	const shown = method === 'pointer' ? yield* pointer(initial) : yield* keyboard(initial);
	if (!shown.clicked) return failed + shown.failed;
	const expanded = yield* evaluate(decodeBoolean, `!document.querySelector('.showmore') && document.querySelectorAll('tr.doubt').length === 36`);
	const rows = yield* check(expanded, 'Rows did not expand');
	return failed + shown.failed + rows;
});

const main = Effect.gen(function* () {
	const confirmed = yield* confirmation;
	const docked = yield* Effect.forEach(VIEWPORTS, ([width, height]) => Effect.forEach(METHODS, (method) => expandRows(width, height, method), { concurrency: 1 }), { concurrency: 1 });
	return confirmed + Num.sumAll(Arr.flatten(docked));
}).pipe(Effect.filterOrFail((failures) => failures === 0, (failures) => CheckFailed.make({ message: `${failures} dock checks failed` })));

BunRuntime.runMain(main.pipe(Effect.provide(AgentBrowser.layer('dock'))));
