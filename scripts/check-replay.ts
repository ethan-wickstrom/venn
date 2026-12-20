// Run against a local dev server: bun scripts/check-replay.ts http://localhost:5173
import { BunRuntime } from '@effect/platform-bun';
import * as Arr from 'effect/Array';
import * as Console from 'effect/Console';
import * as Effect from 'effect/Effect';
import * as Equivalence from 'effect/Equivalence';
import * as Function from 'effect/Function';
import * as Ref from 'effect/Ref';
import * as S from 'effect/Schema';
import * as Str from 'effect/String';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Socket from 'effect/socket/Socket';
import { AgentBrowser, CheckFailed, decodeBoolean, decodeFinite, decodeString, decodeTrue } from './agent-browser.ts';
import { watchAriaHidden } from './cdp-log.ts';

const origin = process.argv[2] ?? 'http://localhost:5173';
const Replay = S.Struct({ focused: S.Boolean, hidden: S.Boolean, tab: S.Finite, opacity: S.String, pointer: S.String });
type ReplayState = typeof Replay.Type;
const decodeReplayState = S.decodeEffect(S.fromJsonString(Replay));
const sameState = Equivalence.Struct({ focused: Equivalence.Boolean, hidden: Equivalence.Boolean, tab: Equivalence.Number, opacity: Equivalence.String, pointer: Equivalence.String });
// The replay button stays focused, exposed, tabbable and visible while the example replays.
const SETTLED: ReplayState = { focused: true, hidden: false, tab: 0, opacity: '1', pointer: 'auto' };

/** Fails the check with `message` unless `ok`. */
const expect = (ok: boolean, message: string) => (ok ? Effect.void : Effect.fail(CheckFailed.make({ message })));
const expectEqual = (actual: string | number, expected: string | number, what: string) =>
	expect(actual === expected, `${what}: expected ${String(expected)}, got ${String(actual)}`);

const tab = AgentBrowser.use(({ run }) => run('press', 'Tab'));
const active = AgentBrowser.use(({ evaluate }) => evaluate(decodeString, `document.activeElement.textContent.trim()`));
const state = AgentBrowser.use(({ evaluate }) => evaluate(decodeReplayState, `({ focused:document.activeElement === replayButton, hidden:!!replayButton.closest('[aria-hidden=true]'),
	tab:replayButton.tabIndex, opacity:getComputedStyle(replayButton).opacity, pointer:getComputedStyle(replayButton).pointerEvents })`));
/** The accessibility tree's lines that name the examples, the replay button or the replayed answer. */
const snapshot = Effect.gen(function* () {
	const { run } = yield* AgentBrowser;
	const tree = yield* run('snapshot');
	return Function.pipe(tree, Str.split('\n'), Arr.filter((line) => /example|Watch it again|Gladiator/u.test(line)));
});
const snapshotHas = (text: string) => Effect.map(snapshot, (lines) => Function.pipe(lines, Arr.some((line) => Str.includes(text)(line))));
const waitLine = (text: string) => AgentBrowser.use(({ run }) => run('wait', '--fn', `document.querySelector('.line')?.textContent.includes('${text}')`));
const expectSettled = Effect.flatMap(state, (now) => expect(sameState(now, SETTLED), 'The replay button changed during the replay'));

/** Tabs from the search field through the three example buttons. */
const throughExamples = Effect.gen(function* () {
	const { evaluate } = yield* AgentBrowser;
	yield* tab;
	const onSearch = yield* evaluate(decodeBoolean, `document.activeElement.matches('[role=combobox]')`);
	yield* expect(onSearch, 'Tab did not reach the search field');
	yield* Function.pipe(['Alien and Blade Runner', 'Io and Europa', 'Lion and tiger'], Effect.forEach((example) => Effect.gen(function* () {
		yield* tab;
		const name = yield* active;
		yield* expectEqual(name, example, 'Example');
	}), { concurrency: 1 }));
});

/** Starts a replay from the keyboard and checks the button while it plays. */
const startReplay = Effect.gen(function* () {
	const { run, evaluate } = yield* AgentBrowser;
	yield* run('open', origin);
	yield* run('wait', '--fn', `document.querySelector('.again')?.tabIndex === 0 && document.querySelector('.line')?.textContent.includes('fill in')`);
	const initial = yield* snapshot;
	yield* Console.log('initial tree', initial);
	yield* throughExamples;
	yield* tab;
	const onReplay = yield* evaluate(decodeBoolean, 'document.activeElement.matches(".again")');
	yield* expect(onReplay, 'Tab did not reach the replay button');
	yield* evaluate(decodeTrue, '!!(window.replayButton = document.activeElement)');
	yield* run('press', 'Enter');
	yield* run('wait', '500');
	const during = yield* state;
	const tree = yield* snapshot;
	yield* Console.log('during', during, tree);
	return during;
});

/** Leaves and returns to the replay button, presses Space and clicks it, and checks it never changes. */
const replayAgain = Effect.gen(function* () {
	const { run, evaluate } = yield* AgentBrowser;
	yield* tab;
	const next = yield* active;
	yield* expectEqual(next, 'Wikidata', 'After the replay button');
	yield* run('press', 'Shift+Tab');
	yield* expectSettled;
	yield* waitLine('Gladiator');
	yield* run('press', 'Space');
	yield* waitLine('both lists');
	yield* expectSettled;
	yield* run('click', '.again');
	const line = yield* evaluate(decodeString, `document.querySelector('.line').textContent`);
	yield* expectEqual(line, '', 'Line after restarting');
	yield* waitLine('Gladiator');
	yield* waitLine('fill in');
	yield* expectSettled;
	const after = yield* state;
	const tree = yield* snapshot;
	yield* Console.log('after', after, tree);
});

/** Switching reduced motion on and off moves focus between the still line and the replay button. */
const toggleMotion = Effect.gen(function* () {
	const { run } = yield* AgentBrowser;
	yield* run('press', 'Enter');
	yield* run('set', 'media', 'reduced-motion');
	yield* run('wait', '--fn', `document.activeElement.matches('.preview > p.line')`);
	yield* run('set', 'media', 'light');
	yield* run('wait', '--fn', `!matchMedia('(prefers-reduced-motion: reduce)').matches && document.activeElement.matches('.again')`);
	const replay = yield* active;
	yield* expectEqual(replay, 'Replay example', 'With motion');
	yield* run('set', 'media', 'reduced-motion');
	yield* run('wait', '--fn', `document.activeElement.matches('.preview > p.line')`);
	yield* tab;
	const next = yield* active;
	yield* expectEqual(next, 'Wikidata', 'After the still line');
});

/** A page loaded with reduced motion shows the answer without a replay button. */
const reducedLoad = Effect.gen(function* () {
	const { run, evaluate } = yield* AgentBrowser;
	yield* run('open', 'about:blank');
	yield* run('open', origin);
	yield* run('wait', '.preview');
	const reduced = yield* evaluate(decodeBoolean, `matchMedia('(prefers-reduced-motion: reduce)').matches`);
	yield* expect(reduced, 'Reduced motion did not persist');
	const tree = yield* snapshot;
	yield* Console.log('reduced', tree);
	const buttons = yield* evaluate(decodeFinite, `document.querySelectorAll('.again').length`);
	yield* expectEqual(buttons, 0, 'Replay buttons with reduced motion');
	const shown = yield* evaluate(decodeBoolean, `document.querySelector('.preview').innerText.includes('Gladiator')`);
	yield* expect(shown, 'The still preview does not show Gladiator');
	const named = yield* snapshotHas('Gladiator');
	yield* expect(named, 'The accessibility tree does not name Gladiator');
	yield* throughExamples;
	yield* tab;
	const next = yield* active;
	yield* expectEqual(next, 'Wikidata', 'After the examples');
});

const main = Effect.scoped(Effect.gen(function* () {
	const { run } = yield* AgentBrowser;
	yield* run('open', 'about:blank');
	yield* run('set', 'viewport', '320', '909');
	// Chromium reports blocked aria-hidden through the DevTools Log domain, not console.warn.
	const warnings = yield* watchAriaHidden;
	const during = yield* startReplay;
	yield* Effect.sleep('100 millis');
	const early = yield* Ref.get(warnings);
	yield* Console.log('aria-hidden warnings', early);
	yield* expect(sameState(during, SETTLED), 'The replay button changed when the replay started');
	const answered = yield* snapshotHas('Gladiator');
	yield* expect(answered, 'The accessibility tree does not name Gladiator during the replay');
	const labelled = yield* snapshotHas('button "Replay example"');
	yield* expect(labelled, 'The accessibility tree does not name the replay button');
	yield* replayAgain;
	yield* toggleMotion;
	yield* reducedLoad;
	yield* Effect.sleep('100 millis');
	const all = yield* Ref.get(warnings);
	yield* expect(all.length === 0, `Chromium blocked aria-hidden: ${Arr.join(all, ' | ')}`);
}));

BunRuntime.runMain(main.pipe(Effect.provide([AgentBrowser.layer('replay'), FetchHttpClient.layer, Socket.layerWebSocketConstructorGlobal])));
