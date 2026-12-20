// Fresh dev page with clipboard permissions (writes the clipboard and downloads two CSVs):
// (await import('/src/lib/fixtures/check-draft.ts')).checkDraft(listPage)
import * as BrowserRuntime from '@effect/platform-browser/BrowserRuntime';
import * as Clipboard from '@effect/platform-browser/Clipboard';
import * as Arr from 'effect/Array';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Fn from 'effect/Function';
import * as Option from 'effect/Option';
import * as Rec from 'effect/Record';
import * as S from 'effect/Schema';
import * as Str from 'effect/String';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as HttpClient from 'effect/http/HttpClient';
import type { Answer, Command, Question, Status, View } from '../contract.ts';
import type { Opening } from '../address.ts';
import { control } from './control.ts';
import { scenes, sceneView, type Scene } from './scenes.ts';

/** Minimal surface of `Page` that browser fixture checks drive. */
export interface FixturePage {
	readonly pending: boolean;
	readonly aim: 'yes' | 'no' | null;
	readonly asked: number;
	readonly recovered: boolean;
	readonly commands: ReadonlyArray<Command>;
	readonly labels: Readonly<Record<string, string>>;
	readonly view: View;
	readonly status: Status;
	start(opening: Opening): void;
	stop(): void;
	restart(): void;
	answer(question: Question | null, value: Answer): void;
}

export class FixtureCheckError extends S.TaggedError<FixtureCheckError, { readonly brand: unique symbol }>()('FixtureCheckError', { message: S.String }) {}

const failCheck = (message: string): Effect.Effect<never, FixtureCheckError> =>
	Effect.fail(FixtureCheckError.make({ message }));

const toError = (cause: unknown): FixtureCheckError =>
	FixtureCheckError.make({ message: cause instanceof Error ? cause.message : String(cause) });

export const nextFrame: Effect.Effect<number> = Effect.callback((resume) => {
	const id = requestAnimationFrame((time) => { resume(Effect.succeed(time)); });
	return Effect.sync(() => { cancelAnimationFrame(id); });
});

export const sceneOf = (name: string): Effect.Effect<Scene, FixtureCheckError> =>
	Effect.fromOption(Rec.get(scenes, name)).pipe(
		Effect.mapError(() => FixtureCheckError.make({ message: `Missing scene: ${name}` }))
	);

export const requireButton = (selector: string): Effect.Effect<HTMLButtonElement, FixtureCheckError> => {
	const found = document.querySelector(selector);
	return found instanceof HTMLButtonElement
		? Effect.succeed(found)
		: failCheck(`Missing button: ${selector}`);
};

export const requireInput = (selector: string): Effect.Effect<HTMLInputElement, FixtureCheckError> => {
	const found = document.querySelector(selector);
	return found instanceof HTMLInputElement
		? Effect.succeed(found)
		: failCheck(`Missing input: ${selector}`);
};

export const readClipboard: Effect.Effect<string, FixtureCheckError, Clipboard.Clipboard> = Effect.gen(function*() {
	const clipboard = yield* Clipboard.Clipboard;
	return yield* Effect.mapError(clipboard.readString, (cause) => toError(cause));
});

export const visible = (selector: string): boolean => {
	const element = document.querySelector(selector);
	return element !== null && element.checkVisibility({ visibilityProperty: true });
};

export const textOf = (selector: string): string => {
	const element = document.querySelector(selector);
	return element === null ? '' : element.textContent;
};

export const until: {
	(description: string): (condition: () => boolean) => Effect.Effect<void, FixtureCheckError>;
	(condition: () => boolean, description: string): Effect.Effect<void, FixtureCheckError>;
} = Fn.dual(2, (condition: () => boolean, description: string): Effect.Effect<void, FixtureCheckError> => Effect.gen(function*() {
	const start = yield* Clock.currentTimeMillis;
	while (!condition()) {
		const now = yield* Clock.currentTimeMillis;
		if (now - start > 3000) return yield* failCheck(description);
		yield* nextFrame;
	}
	performance.mark(description);
	return yield* Effect.void;
}));

export const download: Effect.Effect<string, FixtureCheckError, HttpClient.HttpClient> = Effect.scoped(Effect.gen(function*() {
	const { collected } = yield* Effect.acquireRelease(
		Effect.sync(() => {
			const collected: Array<string> = [];
			const capture: EventListener = (event) => {
				const target = event.target;
				if (target instanceof HTMLAnchorElement && Str.endsWith(target.download, '.csv')) collected.push(target.href);
			};
			document.addEventListener('click', capture, true);
			return { collected, capture };
		}),
		({ capture }) => Effect.sync(() => { document.removeEventListener('click', capture, true); })
	);
	const button = yield* requireButton('.ask.done .ways button');
	button.click();
	const first = Arr.head(collected);
	if (collected.length !== 1 || Option.isNone(first))
		return yield* failCheck('Expected one CSV download');
	const client = yield* HttpClient.HttpClient;
	const response = yield* Effect.mapError(client.get(first.value), (cause) => toError(cause));
	return yield* Effect.mapError(response.text, (cause) => toError(cause));
}));

export const verifyFilmExportsEffect = Effect.fn('verifyFilmExports')(function*(partial: boolean): Effect.fn.Return<void, FixtureCheckError, HttpClient.HttpClient | Clipboard.Clipboard> {
	const pickedScene = yield* sceneOf('picked');
	const picked = sceneView(pickedScene);
	const sources = yield* requireInput('.ask.done .links input');
	for (const linked of [false, true]) {
		if (sources.checked !== linked) sources.click();
		if (sources.checked !== linked) return yield* failCheck('Unexpected source toggle state');
		const exportButton = yield* requireButton('.exports button');
		exportButton.click();
		yield* until(() => Str.includes(textOf('.ask.done .will'), 'Copied the table'), 'Table copied');
		const tsv = yield* readClipboard;
		const csv = yield* download;
		const header = linked ? 'Film,Director,Director Wikidata link,Release year,Release year Wikidata link' : 'Film,Director,Release year';
		const lines = Fn.pipe(Str.split(tsv, /\r?\n/u), Arr.map((line) => Str.split(line, '\t')));
		const firstLine = Option.getOrElse(Arr.head(lines), () => []);
		const expectedHeader = `${header},Group,${partial ? 'List status,' : ''}Wikidata item`;
		if (Arr.join(firstLine, ',') !== expectedHeader || lines.length !== picked.table.rows.length + 1)
			return yield* failCheck(`Wrong export columns or row count: ${Arr.join(firstLine, ',')} (${String(lines.length)})`);
		for (const [index, row] of picked.table.rows.entries()) {
			const values = Fn.pipe(row.cells, Arr.flatMap((cell) => (linked ? [cell.text, cell.url ?? ''] : [cell.text])));
			const group = row.zone === 'yours' ? 'On your list' : partial ? 'Likely matches' : 'Sure';
			const expected = [row.label, ...values, group, ...(partial ? ['I couldn’t check Wikipedia categories. Some entries may be missing.'] : []), `https://www.wikidata.org/wiki/${row.id}`];
			const actual = Option.getOrElse(Arr.get(lines, index + 1), () => []);
			if (Arr.join(actual, '\t') !== Arr.join(expected, '\t'))
				return yield* failCheck(`Wrong clipboard row: ${row.label}`);
		}
		// No cells in this recording require CSV quoting.
		const asCsv = Fn.pipe(lines, Arr.map((line) => Arr.join(line, ',')), Arr.join('\r\n'));
		if (csv !== asCsv) return yield* failCheck('CSV differs from copied table');
		performance.mark(`${partial ? 'Partial' : 'Recovered'} CSV and clipboard, sources ${linked ? 'on' : 'off'}`, { detail: { rows: lines.length - 1, header: firstLine } });
	}
	return yield* Effect.void;
});

export const checkExportsEffect = Effect.fn('checkExports')(function*(page: FixturePage): Effect.fn.Return<void, FixtureCheckError, HttpClient.HttpClient | Clipboard.Clipboard> {
	const pickedScene = yield* sceneOf('picked');
	const picked = sceneView(pickedScene);
	page.start({ _tag: 'scene', commands: pickedScene.commands, labels: {}, view: { ...picked, status: { ...picked.status, partial: 'list', gaps: ['categories'] } } });
	yield* until(() => visible('.warning') && visible('.exports button'), 'Partial picked table');
	yield* verifyFilmExportsEffect(true);
});

const highlighted = (draft: string): boolean => {
	const input = document.querySelector('.naming [role=combobox]');
	const option = document.querySelector('[role=option][aria-selected=true]');
	return input instanceof HTMLInputElement
		&& document.activeElement === input
		&& input.value === draft
		&& input.checkVisibility()
		&& option !== null
		&& option.checkVisibility()
		&& option.id === input.getAttribute('aria-activedescendant')
		&& Str.includes(option.textContent, '2015 film');
};

export const checkDraftEffect = Effect.fn('checkDraft')(function*(page: FixturePage): Effect.fn.Return<void, FixtureCheckError, HttpClient.HttpClient | Clipboard.Clipboard> {
	const askingScene = yield* sceneOf('asking');
	const readingScene = yield* sceneOf('reading');
	const harness = control();
	const lastSession = () => Arr.findLast(harness.requests, (message) => message._tag === 'session');
	const press = (key: string) => {
		const active = document.activeElement;
		if (active !== null) active.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
	};
	yield* Effect.gen(function*() {
		for (const timing of ['before', 'after']) {
			page.start({ _tag: 'session', commands: askingScene.commands, labels: {} });
			const firstCall = lastSession();
			if (Option.isNone(firstCall)) return yield* failCheck('Missing initial session request');
			const first = firstCall.value.id;
			harness.reply({ _tag: 'view', id: first, view: sceneView(readingScene), done: false });
			yield* until(() => visible('.work') && !visible('table'), 'Reading two films');
			const input = yield* requireInput('.naming [role=combobox]');
			input.focus();
			const draft = 'The Martian, 2015';
			input.value = draft;
			input.dispatchEvent(new InputEvent('input', { bubbles: true }));
			yield* until(() => Arr.some(harness.requests, (message) => message._tag === 'search' && message.id > first), 'Search for third film');
			const search = Arr.findLast(harness.requests, (message) => message._tag === 'search');
			if (Option.isNone(search) || search.value.text !== 'The Martian' || Arr.join(search.value.named, ',') !== 'Q103569,Q184843')
				return yield* failCheck('Wrong search context');
			harness.reply({
				_tag: 'suggestions',
				id: search.value.id,
				items: [
					{ id: 'Q1', label: 'The Martian', description: 'novel', shared: [] },
					{ id: 'Q18547944', label: 'The Martian', description: '2015 film', shared: [] }
				]
			});
			yield* until(() => visible('[role=option]'), 'Suggestions visible');
			press('ArrowDown');
			yield* until(() => highlighted(draft), 'Film highlighted');
			const finish = () => { harness.reply({ _tag: 'view', id: first, view: sceneView(askingScene), done: true }); };
			if (timing === 'after') {
				finish();
				yield* until(() => visible('.ask .answers button') && visible('table'), 'Two-film result');
				if (!highlighted(draft)) return yield* failCheck('Completion lost focus, draft or highlight');
			}
			press('Enter');
			const nextCall = lastSession();
			if (Option.isNone(nextCall)) return yield* failCheck('Missing updated session request');
			const next = nextCall.value;
			const third = Arr.get(next.commands, 2);
			if (next.id === first || next.commands.length !== 3 || Option.isNone(third) || third.value._tag !== 'name' || third.value.id !== 'Q18547944' || Arr.join(third.value.cells ?? [], ',') !== '2015')
				return yield* failCheck(`Enter ${timing} completion did not name the highlighted film with its year`);
			if (timing === 'before') finish();
			yield* until(
				() => page.pending && visible('.work') && !visible('table') && !visible('.asked')
					&& document.querySelectorAll('.chips li').length === 3 && input.value === '',
				`Pending after Enter ${timing} completion`
			);
			if (document.querySelector('.diagram .ring') !== null || textOf('main > [role=status]') !== '')
				return yield* failCheck('The previous result still labels the new examples');
			harness.reply({ _tag: 'view', id: next.id, view: sceneView(next), done: true });
			yield* until(
				() => !page.pending && !visible('.work') && visible('.asked') && visible('tr.yours[data-id="Q18547944"]')
					&& document.querySelectorAll('tr.yours').length === 3,
				`Corrected result after Enter ${timing} completion`
			);
		}
		return yield* Effect.void;
	}).pipe(Effect.ensuring(Effect.sync(() => { harness.restore(); })));
	yield* checkExportsEffect(page);
});

export const verifyFilmExports = (partial: boolean): void => {
	BrowserRuntime.runMain(verifyFilmExportsEffect(partial).pipe(Effect.provide([FetchHttpClient.layer, Clipboard.layer])));
};

export const checkExports = (page: FixturePage): void => {
	BrowserRuntime.runMain(checkExportsEffect(page).pipe(Effect.provide([FetchHttpClient.layer, Clipboard.layer])));
};

export const checkDraft = (page: FixturePage): void => {
	BrowserRuntime.runMain(checkDraftEffect(page).pipe(Effect.provide([FetchHttpClient.layer, Clipboard.layer])));
};
