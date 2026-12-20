// On a fresh dev page: (await import('/src/lib/fixtures/check-question.ts')).checkQuestion(listPage)
import * as BrowserRuntime from '@effect/platform-browser/BrowserRuntime';
import * as Arr from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Fn from 'effect/Function';
import * as Option from 'effect/Option';
import * as Str from 'effect/String';
import type { View } from '../contract.ts';
import { initial } from '../view.ts';
import { FixtureCheckError, nextFrame, requireButton, sceneOf, textOf, until, visible, type FixturePage } from './check-draft.ts';
import { control } from './control.ts';
import { sceneView } from './scenes.ts';

type VerifyExports = (partial: boolean) => Effect.Effect<void, FixtureCheckError>;

const failCheck = (message: string): Effect.Effect<never, FixtureCheckError> =>
	Effect.fail(FixtureCheckError.make({ message }));

const expectWaiting = (page: FixturePage): Effect.Effect<void, FixtureCheckError> => Effect.gen(function*() {
	if (visible('.asked') || visible('.answers button') || !page.pending)
		return yield* failCheck('An unfinished question is visible');
	const old = yield* requireButton('.answers button');
	old.dispatchEvent(new PointerEvent('pointerenter'));
	old.click();
	if (page.aim !== null) return yield* failCheck('Previewed a stale answer');
	return yield* Effect.void;
});

export const checkQuestionEffect: {
	(verifyExports?: VerifyExports): (page: FixturePage) => Effect.Effect<void, FixtureCheckError>;
	(page: FixturePage, verifyExports?: VerifyExports): Effect.Effect<void, FixtureCheckError>;
} = Fn.dual((args) => args.length >= 2, (page: FixturePage, verifyExports?: VerifyExports): Effect.Effect<void, FixtureCheckError> => Effect.gen(function*() {
	const askingScene = yield* sceneOf('asking');
	const answeredScene = yield* sceneOf('answered');
	const guessedScene = yield* sceneOf('guessed');
	const pickedScene = yield* sceneOf('picked');
	const nothingScene = yield* sceneOf('nothing');
	const harness = control();
	const lastRequest = () => Arr.findLast(harness.requests, (message) => message._tag === 'session');
	const requestId = (): Effect.Effect<number, FixtureCheckError> =>
		Effect.fromOption(lastRequest()).pipe(
			Effect.mapBoth({
				onSuccess: (found) => found.id,
				onFailure: () => FixtureCheckError.make({ message: 'Missing session request' })
			})
		);
	const currentView = () => page.view;
	const isPending = () => page.pending;
	const currentStatus = () => page.status;
	yield* Effect.gen(function*() {
		page.start({ _tag: 'session', commands: askingScene.commands, labels: {} });
		const view = sceneView(askingScene);
		harness.reply({ _tag: 'view', id: yield* requestId(), view, done: true });
		yield* until(() => visible('.ask .answers button'), 'First question ready');
		const yes = yield* requireButton('.ask .answers button');
		yes.focus();
		yes.click();
		const held = yield* requestId();
		yield* until(() => textOf('.working') !== '', 'Answer pending');
		yield* expectWaiting(page);
		const active = document.activeElement;
		if (active !== null) active.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
		if (page.asked !== 1 || (yield* requestId()) !== held)
			return yield* failCheck('Accepted a second answer');
		page.start({ _tag: 'session', commands: page.commands, labels: page.labels });
		if (!Arr.some(harness.requests, (message) => message._tag === 'cancel' && message.id === held))
			return yield* failCheck('No cancellation');
		harness.reply({ _tag: 'view', id: held, view, done: true });
		yield* nextFrame;
		yield* expectWaiting(page);
		const interrupted = yield* requestId();
		harness.reply({ _tag: 'error', id: interrupted, message: 'Interrupted' });
		yield* until(() => Option.exists(lastRequest(), (found) => found.id !== interrupted), 'Retried automatically');
		yield* expectWaiting(page);
		const next = sceneView(answeredScene);
		if (next.question?._tag !== 'thing')
			return yield* failCheck('Expected a second subject');
		const subject = next.question.thing;
		harness.reply({ _tag: 'view', id: yield* requestId(), view: next, done: true });
		yield* until(
			() => visible('.asked') && Str.includes(textOf('.asked h2'), subject.label)
				&& textOf('.asked .about') === subject.description && visible('.answers button'),
			'Second question ready'
		);
		if (textOf('.asked .initial') !== initial(subject.label))
			return yield* failCheck('Wrong question initial');
		const buttons = Arr.fromIterable(document.querySelectorAll('.ask .answers button'));
		const no = Arr.get(buttons, 1);
		if (Option.isNone(no) || !(no.value instanceof HTMLButtonElement))
			return yield* failCheck('Missing second answer button');
		no.value.dispatchEvent(new PointerEvent('pointerenter'));
		no.value.click();
		yield* until(() => textOf('.working') !== '', 'No pending');
		yield* expectWaiting(page);
		const last = Arr.last(page.commands);
		if (Option.isNone(last) || last.value._tag !== 'answer' || last.value.thing !== subject.id || last.value.value !== 'no')
			return yield* failCheck('Wrong answer recorded');
		const closingBase = sceneView(guessedScene);
		const closing: View = { ...closingBase, status: { ...closingBase.status, partial: 'list' } };
		const closingId = yield* requestId();
		harness.reply({ _tag: 'view', id: closingId, view: closing, done: true });
		yield* until(() => visible('.answers.closing') && !visible('.asked img'), 'Closing question ready');
		harness.reply({ _tag: 'view', id: closingId, view: next, done: true });
		page.answer(next.question, 'yes');
		if (isPending() || currentView().question?._tag !== 'closing')
			return yield* failCheck('Reopened an obsolete question');
		const table = document.querySelector('table');
		if (!visible('.warning') || document.querySelector('.guess .sure, .change, .ring[aria-label*="in 10"]') !== null
			|| table === null || /in 10|\bSure\b/u.test(table.innerText))
			return yield* failCheck('Unqualified partial result');
		const closingButton = yield* requireButton('.answers.closing button');
		closingButton.click();
		const picked = sceneView(pickedScene);
		harness.reply({ _tag: 'view', id: yield* requestId(), view: { ...picked, status: { ...picked.status, partial: 'list' } }, done: true });
		yield* until(() => visible('.guess.done') && visible('.warning'), 'Partial confirmation');
		page.restart();
		page.start({ _tag: 'session', commands: pickedScene.commands, labels: {} });
		const original = yield* requestId();
		harness.reply({ _tag: 'view', id: original, view: { ...picked, status: { ...picked.status, partial: 'list' } }, done: true });
		yield* until(() => Option.exists(lastRequest(), (found) => found.id !== original), 'Automatic repair');
		const retry = Arr.last(harness.requests);
		if (Option.isNone(retry) || retry.value._tag !== 'session' || !retry.value.retry)
			return yield* failCheck('Did not request fresh data');
		harness.reply({ _tag: 'view', id: retry.value.id, view: picked, done: true });
		yield* until(() => visible('.guess.done') && !visible('.warning') && page.recovered, 'Result updated after retry');
		if (verifyExports !== undefined) {
			yield* verifyExports(false);
			page.restart();
			page.start({ _tag: 'session', commands: pickedScene.commands, labels: {} });
			const pending = yield* requestId();
			const partial: View = { ...picked, status: { ...picked.status, partial: 'list', gaps: ['categories'] } };
			harness.reply({ _tag: 'view', id: pending, view: partial, done: true });
			yield* until(() => Option.exists(lastRequest(), (found) => found.id !== pending), 'Retry partial export');
			harness.reply({ _tag: 'view', id: yield* requestId(), view: partial, done: true });
			yield* nextFrame;
			if (!visible('.warning') || page.recovered)
				return yield* failCheck('Lost the warning after an exhausted retry');
			yield* verifyExports(true);
		}
		page.restart();
		page.start({ _tag: 'session', commands: askingScene.commands, labels: {} });
		const shown = yield* requestId();
		harness.reply({ _tag: 'view', id: shown, view: { ...view, status: { ...view.status, partial: 'list' } }, done: true });
		yield* until(() => Option.exists(lastRequest(), (found) => found.id !== shown), 'Repair while answering');
		const card = currentView().question;
		harness.reply({ _tag: 'view', id: yield* requestId(), view: next, done: true });
		yield* nextFrame;
		if (currentView().question !== card || !visible('.warning'))
			return yield* failCheck('Repair changed a live question');
		page.answer(card, 'yes');
		harness.reply({ _tag: 'view', id: yield* requestId(), view: next, done: true });
		yield* until(() => page.recovered && !visible('.warning'), 'New evidence after answer');
		if (currentView().change !== null || visible('.change'))
			return yield* failCheck('Compared an answer to a hidden result');
		page.restart();
		page.start({ _tag: 'session', commands: guessedScene.commands, labels: {} });
		const proposal = yield* requestId();
		harness.reply({ _tag: 'view', id: proposal, view: closing, done: true });
		yield* until(() => Option.exists(lastRequest(), (found) => found.id !== proposal), 'Repair during confirmation');
		const offered = currentView().question;
		if (offered?._tag !== 'closing')
			return yield* failCheck('Expected a closing question');
		harness.reply({ _tag: 'view', id: yield* requestId(), view: { ...next, status: { ...next.status, partial: 'list' } }, done: true });
		yield* nextFrame;
		if (currentView().question !== offered || !visible('.warning'))
			return yield* failCheck('Partial repair replaced the proposal');
		const confirmClosing = yield* requireButton('.answers.closing button');
		confirmClosing.click();
		const pick = Arr.last(page.commands);
		if (Option.isNone(pick) || pick.value._tag !== 'pick' || pick.value.list !== offered.list)
			return yield* failCheck('Confirmed the wrong proposal');
		harness.reply({ _tag: 'view', id: yield* requestId(), view: { ...next, status: { ...next.status, partial: 'list' } }, done: true });
		yield* until(() => visible('.asked') && visible('.warning') && !visible('.exports'), 'Replacement requires a new answer');
		page.restart();
		page.start({ _tag: 'session', commands: askingScene.commands, labels: {} });
		const empty = yield* requestId();
		const nothing = sceneView(nothingScene);
		const inconclusive: View = { ...nothing, named: view.named, status: { ...nothing.status, partial: 'list' } };
		for (const done of [false, true]) harness.reply({ _tag: 'view', id: empty, view: inconclusive, done });
		yield* until(() => Option.exists(lastRequest(), (found) => found.id !== empty), 'Retry inconclusive search');
		const waiting = isPending() && visible('.work') && currentStatus().phase === 'reading';
		const retryId = yield* requestId();
		for (const done of [false, true]) harness.reply({ _tag: 'view', id: retryId, view: { ...view, status: { ...view.status, partial: 'list' } }, done });
		yield* nextFrame;
		if (!waiting || currentView().question !== view.question)
			return yield* failCheck(`Retry: waiting=${String(waiting)}, final phase=${currentStatus().phase}`);
		yield* until(() => visible('.asked') && visible('.warning') && !page.recovered, 'Useful partial result after no match');
		page.restart();
		page.start({ _tag: 'session', commands: askingScene.commands, labels: {} });
		const refused = yield* requestId();
		harness.reply({ _tag: 'view', id: refused, view: inconclusive, done: true });
		yield* until(() => Option.exists(lastRequest(), (found) => found.id !== refused), 'Retry before exhaustion');
		harness.reply({ _tag: 'view', id: yield* requestId(), view: inconclusive, done: true });
		yield* until(() => visible('[role=alert]') && !isPending() && !visible('.exports') && !visible('.asked'), 'No usable result after retry');
		return yield* Effect.void;
	}).pipe(Effect.ensuring(Effect.sync(() => { harness.restore(); })));
}));

export const checkQuestion: {
	(verifyExports?: VerifyExports): (page: FixturePage) => void;
	(page: FixturePage, verifyExports?: VerifyExports): void;
} = Fn.dual((args) => args.length >= 2, (page: FixturePage, verifyExports?: VerifyExports): void => {
	BrowserRuntime.runMain(checkQuestionEffect(page, verifyExports));
});
