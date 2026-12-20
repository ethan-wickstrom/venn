import * as BrowserRuntime from '@effect/platform-browser/BrowserRuntime';
import * as Clipboard from '@effect/platform-browser/Clipboard';
import * as Arr from 'effect/Array';
import * as Console from 'effect/Console';
import * as Effect from 'effect/Effect';
import * as Fn from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Rec from 'effect/Record';
import * as S from 'effect/Schema';
import * as Str from 'effect/String';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import type * as HttpClient from 'effect/http/HttpClient';
import { Connection } from '../application.ts';
import type { Command, View } from '../contract.ts';
import { theData, titleOf } from '../data/titles.ts';
import { createSession, Network, Wikidata, wordingLayer } from '../engine/index.ts';
import { Unreachable, type Reply } from '../engine/net.ts';
import { replay, request, type Answer } from '../engine/recording.ts';
import recording from '../engine/session.recorded.json' with { type: 'json' };
import { Session } from '../engine/tag.ts';
import { download, FixtureCheckError, readClipboard, requireButton, textOf, until, type FixturePage } from './check-draft.ts';

const list = 'P361/P279*=Q3203';
const encodeJson = S.encodeEffect(S.fromJsonString(S.Unknown));

interface LoggedRequest {
	readonly id: number;
	readonly commands: ReadonlyArray<Command>;
	readonly retry: boolean | undefined;
}
interface LoggedReply {
	readonly id: number;
	readonly view: View;
	readonly done: boolean;
}
interface RecoverySummary {
	readonly outcome: 'partial' | 'recovered';
	readonly requests: ReadonlyArray<LoggedRequest>;
	readonly pending: ReadonlyArray<boolean>;
	readonly replies: ReadonlyArray<readonly [number, string, boolean, string | undefined, string | null, string | undefined]>;
	readonly tsv: string;
	readonly csv: string;
}

interface RecoveryHandles {
	readonly requests: ReadonlyArray<LoggedRequest>;
	readonly replies: ReadonlyArray<LoggedReply>;
	readonly pending: ReadonlyArray<boolean>;
	readonly errors: ReadonlyArray<string>;
}

// One fresh dev page per run. See engine/README.md for permissions and the recovery contract.
export const beginRecovery: {
	(outcome: 'partial' | 'recovered'): (page: FixturePage) => RecoveryHandles;
	(page: FixturePage, outcome: 'partial' | 'recovered'): RecoveryHandles;
} = Fn.dual(2, (page: FixturePage, outcome: 'partial' | 'recovered'): RecoveryHandles => {
	const requests: Array<LoggedRequest> = [];
	const replies: Array<LoggedReply> = [];
	const errors: Array<string> = [];
	const pending: Array<boolean> = [];
	const answers: Readonly<Record<string, Answer>> = recording;
	let first = true;
	const serve: Reply = (url, init) => Effect.gen(function*() {
		const { key, query } = request(url, init);
		// Lose both routes to a list initially: shared statements and names for article lookup.
		const names = query !== null && Str.includes(query, 'SAMPLE(?en)') && Str.includes(query, 'wd:Q3123 wd:Q3143 } OPTIONAL');
		if (first && (names || (query !== null && Str.includes(query, 'VALUES ?p {')))) return new Response(null, { status: 500 });
		if (outcome === 'partial' && query !== null && Str.includes(query, 'ps:P4224')) return new Response(null, { status: 500 });
		const answer = Rec.get(answers, key);
		if (Option.isNone(answer)) {
			// The engine can tolerate missing reads. An incomplete fixture must fail the test instead.
			errors.push(`Unrecorded: ${key}`);
			return yield* Unreachable.make({ message: key });
		}
		yield* Effect.yieldNow;
		return replay(answer.value);
	});
	// The page's own Connection, watched, on a session whose network answers from the recording and starts each query
	// at once. It becomes the page's root for the page's first connection, and lives as long as the page's program.
	const watched = Layer.effect(Connection, Effect.gen(function*() {
		const connection = yield* Connection;
		return Connection.of({
			...connection,
			session(commands, receive, fail, retry) {
				const id = requests.length + 1;
				requests.push({ id, commands, retry });
				if (retry === true) first = false;
				connection.session(commands, (view, done) => {
					receive(view, done);
					if (view.status.phase === 'reading') return;
					replies.push({ id, view, done });
					if (view.status.phase === 'nothing') pending.push(page.pending && page.view.question === null && page.view.guess === null && page.view.status.phase !== 'nothing');
				}, (message) => { errors.push(message); fail(message); }, retry);
			}
		});
	}));
	window.listEngine = watched.pipe(Layer.provide(Connection.layer), Layer.provide(Session.loading(Effect.gen(function*() {
		const services = yield* Layer.build(
			Layer.mergeAll(
				Wikidata.layer.pipe(Layer.provideMerge(Network.layerTest(serve))),
				wordingLayer({ titleOf, theData })
			)
		);
		return yield* Effect.provide(createSession(), services);
	}))));
	try {
		page.start({ _tag: 'session', commands: [{ _tag: 'name', id: 'Q3123' }, { _tag: 'name', id: 'Q3143' }], labels: {} });
	} finally {
		delete window.listEngine;
	}
	return { requests, replies, pending, errors };
});

const checkVisibility = (selector: string): boolean => {
	const element = document.querySelector(selector);
	return element !== null && element.checkVisibility();
};

export const checkRecoveryEffect: {
	(outcome: 'partial' | 'recovered'): (page: FixturePage) => Effect.Effect<RecoverySummary, FixtureCheckError, HttpClient.HttpClient | Clipboard.Clipboard>;
	(page: FixturePage, outcome: 'partial' | 'recovered'): Effect.Effect<RecoverySummary, FixtureCheckError, HttpClient.HttpClient | Clipboard.Clipboard>;
} = Fn.dual(2, (page: FixturePage, outcome: 'partial' | 'recovered'): Effect.Effect<RecoverySummary, FixtureCheckError, HttpClient.HttpClient | Clipboard.Clipboard> => Effect.gen(function*() {
	const partial = outcome === 'partial';
	const gap = partial ? 'list' : undefined;
	const { requests, replies, pending, errors } = beginRecovery(page, outcome);
	const trace = () => Fn.pipe(replies, Arr.map(({ id, done, view }) => [id, view.status.phase, done, view.status.partial, view.guess, view.question?._tag] as const));
	const check = (condition: boolean, message: string): Effect.Effect<void, FixtureCheckError> => Effect.gen(function*() {
		if (condition && errors.length === 0) return yield* Effect.void;
		const summary = yield* Effect.mapError(
			encodeJson({ message, errors, requests, pending, replies: trace(), shown: page.status.phase }),
			(cause) => FixtureCheckError.make({ message: cause.message })
		);
		return yield* FixtureCheckError.make({ message: summary });
	});
	const ready = (count: number, selector: string): Effect.Effect<void, FixtureCheckError> => Effect.gen(function*() {
		yield* until(() => errors.length > 0 || replies.length >= count, `Waiting for reply ${String(count)}`);
		const last = Arr.last(replies);
		const latestRequest = Arr.last(requests);
		yield* check(
			replies.length === count && Option.exists(last, (entry) => entry.done && Option.exists(latestRequest, (req) => entry.id === req.id))
				&& !page.pending && page.view.guess === list && page.view.status.partial === gap,
			`Wrong result after reply ${String(count)}`
		);
		yield* until(() => checkVisibility(selector), selector);
		yield* check(checkVisibility('.warning') === partial, `Wrong warning at ${selector}`);
	});
	return yield* Effect.gen(function*() {
		yield* ready(4, '.ask:not(.waiting) .answers:not([inert]) button');
		yield* check(pending.length === 2 && Arr.every(pending, Boolean), 'Committed an inconclusive result');
		const initial = Arr.get(requests, 0);
		const retry = Arr.get(requests, 1);
		const initialJson = Option.isSome(initial) ? yield* Effect.mapError(encodeJson(initial.value.commands), (cause) => FixtureCheckError.make({ message: cause.message })) : '';
		const retryJson = Option.isSome(retry) ? yield* Effect.mapError(encodeJson(retry.value.commands), (cause) => FixtureCheckError.make({ message: cause.message })) : '';
		yield* check(
			Option.isSome(initial) && Option.isSome(retry)
				&& initial.value.retry !== true && retry.value.retry === true && retry.value.id !== initial.value.id
				&& initialJson === retryJson
				&& Arr.every(replies, ({ id, done, view }, index) => {
					if (done !== (index % 2 === 1)) return false;
					if (index < 2) return id === initial.value.id && view.status.phase === 'nothing' && view.status.partial === 'list' && view.question === null && view.guess === null;
					return id === retry.value.id && view.status.phase === 'asking' && view.status.partial === gap && view.guess === list
						&& view.question?._tag === 'thing' && view.question.thing.id === 'Q16841';
				}),
			'Expected intermediate and final no-match, then Himalia on one automatic retry'
		);
		yield* check(Str.includes(textOf('.ask h2'), 'Himalia'), 'Wrong question on screen');
		const answerButton = yield* requireButton('.ask .answers button:nth-child(2)');
		answerButton.click();
		yield* ready(5, '.closing:not([inert]) button');
		const answer = Option.flatMap(Arr.get(requests, 2), (req) => Arr.get(req.commands, 2));
		const closing = page.view.question;
		yield* check(
			Option.exists(answer, (command) => command._tag === 'answer' && command.thing === 'Q16841' && command.value === 'no')
				&& closing?._tag === 'closing' && closing.list === list,
			'Answer or closing question changed identity'
		);
		const confirmButton = yield* requireButton('.closing button');
		confirmButton.click();
		yield* ready(6, '.ask.done .exports button');
		const pick = Option.flatMap(Arr.get(requests, 3), (req) => Arr.get(req.commands, 3));
		yield* check(
			requests.length === 4
				&& Option.exists(pick, (command) => command._tag === 'pick' && command.list === list)
				&& page.view.question === null,
			'Wrong confirmed list'
		);
		const exportButton = yield* requireButton('.exports button');
		exportButton.click();
		yield* until(() => Str.includes(textOf('.ask.done .will'), 'Copied the table'), 'Table copied');
		const tsv = yield* readClipboard;
		const csv = yield* download;
		const moons: Readonly<Record<string, string>> = { Io: 'Q3123', Europa: 'Q3143', Ganymede: 'Q3169', Callisto: 'Q3134' };
		const rows: ReadonlyArray<ReadonlyArray<string>> = [
			['Regular moon', 'Group', ...(partial ? ['List status'] : []), 'Wikidata item'],
			...Fn.pipe(
				Rec.toEntries(moons),
				Arr.map(([label, id], index) => [
					label,
					index < 2 ? 'On your list' : partial ? 'Likely matches' : 'Sure',
					...(partial ? ['I couldn’t check Wikipedia list criteria. Some entries may be missing.'] : []),
					`https://www.wikidata.org/wiki/${id}`
				])
			)
		];
		yield* check(tsv === Fn.pipe(rows, Arr.map((row) => Arr.join(row, '\t')), Arr.join('\n')), `Wrong clipboard: ${tsv}`);
		yield* check(csv === Fn.pipe(rows, Arr.map((row) => Arr.join(row, ',')), Arr.join('\r\n')), `Wrong CSV: ${csv}`);
		return { outcome, requests, pending, replies: trace(), tsv, csv };
	}).pipe(Effect.ensuring(Effect.sync(() => { page.stop(); })));
}));

export const checkRecovery: {
	(outcome: 'partial' | 'recovered'): (page: FixturePage) => void;
	(page: FixturePage, outcome: 'partial' | 'recovered'): void;
} = Fn.dual(2, (page: FixturePage, outcome: 'partial' | 'recovered'): void => {
	BrowserRuntime.runMain(
		Effect.flatMap(checkRecoveryEffect(page, outcome), (summary) => Console.log(summary)).pipe(
			Effect.provide([FetchHttpClient.layer, Clipboard.layer])
		)
	);
});
