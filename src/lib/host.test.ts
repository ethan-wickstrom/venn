import * as Clipboard from '@effect/platform-browser/Clipboard';
import { describe, expect, it } from '@effect/vitest';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as Logger from 'effect/Logger';
import * as Scope from 'effect/Scope';
import * as TestClock from 'effect/testing/TestClock';
import { Connection } from './application.ts';
import type { View } from './contract.ts';
import { Session, type EngineSession } from './engine/tag.ts';
import { opening } from './source.ts';
import { AddressWriteError, makePageHost, type HostPlatform } from './start.ts';
import { Notice, type Outside } from './ui/notice.svelte.ts';
import { emptyView } from './view.ts';

const view = (note: string): View => ({ ...emptyView, status: { phase: 'asking', note } });
const quiet = (run: EngineSession['run']): EngineSession => ({ search: () => Effect.succeed([]), run });

const mockClipboard = (
	writeString: (text: string) => Effect.Effect<void, Clipboard.ClipboardError>
): Layer.Layer<Clipboard.Clipboard> =>
	Layer.succeed(
		Clipboard.Clipboard,
		Clipboard.make({
			read: Effect.succeed([]),
			readString: Effect.succeed(''),
			write: () => Effect.void,
			writeString
		})
	);

const basePlatform = (overrides: Readonly<Partial<HostPlatform>> = {}): HostPlatform => ({
	readAddress: () => '',
	hrefAddress: () => 'https://example.org/',
	writeAddress: () => Effect.void,
	downloadCsv: () => 'blob:default',
	revokeUrl: () => {},
	...overrides
});

describe('PageHost', () => {
	it.effect('coalesces rapid address writes through Queue.sliding(1), serializes them, logs AddressWriteError warnings, and ignores post-close writes', () => Effect.gen(function*() {
		const started: Array<string> = [];
		const warnings: Array<unknown> = [];
		const capture = Logger.make<unknown, void>(({ logLevel, message }) => {
			if (logLevel === 'Warn') warnings.push(message);
		});
		const gates = new Map<string, Deferred.Deferred<void, AddressWriteError>>();
		let inFlight = 0;
		let maxConcurrent = 0;

		const scope = yield* Scope.make();
		const host = yield* makePageHost(basePlatform({
			writeAddress: (fragment) => Effect.gen(function*() {
				started.push(fragment);
				inFlight += 1;
				maxConcurrent = Math.max(maxConcurrent, inFlight);
				const gate = gates.get(fragment);
				if (gate !== undefined) yield* Deferred.await(gate);
			}).pipe(Effect.ensuring(Effect.sync(() => { inFlight -= 1; })))
		})).pipe(
			Effect.provideService(Scope.Scope, scope),
			Effect.provide(Layer.merge(mockClipboard(() => Effect.void), Logger.layer([capture])))
		);

		const gateC = yield* Deferred.make<void, AddressWriteError>();
		const gateF = yield* Deferred.make<void, AddressWriteError>();
		const gateG = yield* Deferred.make<void, AddressWriteError>();
		gates.set('c', gateC);
		gates.set('f', gateF);
		gates.set('g', gateG);

		// Rapid synchronous writes before the drain loop runs coalesce to the latest fragment.
		host.address.write('a');
		host.address.write('b');
		host.address.write('c');
		yield* Effect.yieldNow;
		expect(started).toEqual(['c']);
		expect(inFlight).toBe(1);

		// Rapid writes while 'c' is in-flight slide down to 'f', never running concurrently with 'c'.
		host.address.write('d');
		host.address.write('e');
		host.address.write('f');
		yield* Effect.yieldNow;
		expect(started).toEqual(['c']);

		yield* Deferred.complete(gateC, Effect.void);
		yield* Effect.yieldNow;
		expect(started).toEqual(['c', 'f']);

		yield* Deferred.complete(gateF, Effect.void);
		yield* Effect.yieldNow;

		// AddressWriteError is logged via Effect.logWarning and does not stop subsequent writes.
		host.address.write('g');
		yield* Effect.yieldNow;
		expect(started).toEqual(['c', 'f', 'g']);
		yield* Deferred.fail(gateG, AddressWriteError.make({ cause: new Error('navigation failed') }));
		yield* Effect.yieldNow;
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toEqual(['Address write failed', expect.any(AddressWriteError)]);

		host.address.write('h');
		yield* Effect.yieldNow;
		expect(started).toEqual(['c', 'f', 'g', 'h']);
		expect(maxConcurrent).toBe(1);

		yield* Scope.close(scope, Exit.void);
		host.address.write('after-close');
		yield* Effect.yieldNow;
		expect(started).toEqual(['c', 'f', 'g', 'h']);
	}));

	it.effect('revokes saveCsv blob URLs after 10 seconds without cancelling sibling downloads, and revokes remaining URLs on scope teardown', () => Effect.gen(function*() {
		let nextId = 0;
		const created: Array<readonly [string, string, string]> = [];
		const revoked: Array<string> = [];
		const scope = yield* Scope.make();
		const host = yield* makePageHost(basePlatform({
			downloadCsv: (filename, csv) => {
				nextId += 1;
				const url = `blob:${nextId}`;
				created.push([filename, csv, url]);
				return url;
			},
			revokeUrl: (url) => { revoked.push(url); }
		})).pipe(
			Effect.provideService(Scope.Scope, scope),
			Effect.provide(mockClipboard(() => Effect.void))
		);

		host.saveCsv('first.csv', 'a,b');
		yield* TestClock.adjust(Duration.seconds(4));
		host.saveCsv('second.csv', 'c,d');
		yield* TestClock.adjust(Duration.millis(5999));
		expect(revoked).toEqual([]);

		yield* TestClock.adjust(Duration.millis(1));
		expect(revoked).toEqual(['blob:1']);

		// Closing the host scope early revokes the still-pending second blob URL immediately via Effect.ensuring.
		yield* Scope.close(scope, Exit.void);
		expect(revoked).toEqual(['blob:1', 'blob:2']);

		// Post-close saveCsv is a no-op.
		host.saveCsv('after.csv', 'e,f');
		expect(created).toEqual([
			['first.csv', 'a,b', 'blob:1'],
			['second.csv', 'c,d', 'blob:2']
		]);
		expect(revoked).toEqual(['blob:1', 'blob:2']);
	}));

	it.effect('isolates per-instance Notice copy/tell/destroy timers and interrupts stale work on repeat press or teardown', () => Effect.gen(function*() {
		const clipboardWrites: Array<string> = [];
		const clipboardInterrupted: Array<string> = [];
		const pendingWrites = new Map<string, Deferred.Deferred<void, Clipboard.ClipboardError>>();
		const spoken: Array<string> = [];

		const scope = yield* Scope.make();
		const host = yield* makePageHost(basePlatform()).pipe(
			Effect.provideService(Scope.Scope, scope),
			Effect.provide(mockClipboard((text) => Effect.gen(function*() {
				clipboardWrites.push(text);
				const gate = pendingWrites.get(text);
				if (gate !== undefined) yield* Deferred.await(gate);
			}).pipe(Effect.onInterrupt(() => Effect.sync(() => { clipboardInterrupted.push(text); })))))
		);

		const outside: Outside = {
			say: (message) => { spoken.push(message); },
			run: (slot, effect) => { host.runNotice(slot, effect); },
			cancel: (slot) => { host.cancelNotice(slot); },
			save: (filename, csv) => { host.saveCsv(filename, csv); }
		};

		const tableNotice = new Notice(() => outside);
		const questionNotice = new Notice(() => outside);

		// Two mounted Notice instances operate concurrently without cancelling each other.
		const queryGate = yield* Deferred.make<void, Clipboard.ClipboardError>();
		const tsvGate = yield* Deferred.make<void, Clipboard.ClipboardError>();
		pendingWrites.set('SELECT 1', queryGate);
		pendingWrites.set('a\tb', tsvGate);

		tableNotice.copy('SELECT 1', 'Copied the query.');
		questionNotice.copy('a\tb', 'Copied the table.');
		expect(clipboardWrites).toEqual(['SELECT 1', 'a\tb']);
		expect([tableNotice.text, questionNotice.text]).toEqual(['', '']);

		yield* Deferred.complete(tsvGate, Effect.void);
		yield* Effect.yieldNow;
		expect([tableNotice.text, questionNotice.text]).toEqual(['', 'Copied the table.']);

		yield* TestClock.adjust(Duration.millis(1000));
		yield* Deferred.complete(queryGate, Effect.void);
		yield* Effect.yieldNow;
		expect([tableNotice.text, questionNotice.text]).toEqual(['Copied the query.', 'Copied the table.']);

		yield* TestClock.adjust(Duration.millis(1400));
		expect([tableNotice.text, questionNotice.text]).toEqual(['Copied the query.', '']);

		yield* TestClock.adjust(Duration.millis(1000));
		expect([tableNotice.text, questionNotice.text]).toEqual(['', '']);

		// Repeat press on the same instance interrupts the earlier copy before it can show or speak.
		const firstGate = yield* Deferred.make<void, Clipboard.ClipboardError>();
		const secondGate = yield* Deferred.make<void, Clipboard.ClipboardError>();
		pendingWrites.set('first', firstGate);
		pendingWrites.set('second', secondGate);

		tableNotice.copy('first', 'Copied first.');
		tableNotice.copy('second', 'Copied second.');
		yield* Effect.yieldNow;
		expect(clipboardInterrupted).toEqual(['first']);

		yield* Deferred.complete(firstGate, Effect.void);
		yield* Effect.yieldNow;
		expect(tableNotice.text).toBe('');

		yield* Deferred.complete(secondGate, Effect.void);
		yield* Effect.yieldNow;
		expect(tableNotice.text).toBe('Copied second.');
		yield* TestClock.adjust(Duration.millis(2399));
		expect(tableNotice.text).toBe('Copied second.');
		yield* TestClock.adjust(Duration.millis(1));
		expect(tableNotice.text).toBe('');

		// Clipboard refusal announces the fallback copy string for 2400ms.
		const refusedGate = yield* Deferred.make<void, Clipboard.ClipboardError>();
		pendingWrites.set('denied', refusedGate);
		questionNotice.copy('denied', 'Copied denied.');
		yield* Deferred.fail(refusedGate, new Clipboard.ClipboardError({ message: 'denied', cause: 'denied' }));
		yield* Effect.yieldNow;
		expect(questionNotice.text).toContain('copy it by hand');
		yield* TestClock.adjust(Duration.millis(2400));
		expect(questionNotice.text).toBe('');

		// tell() interrupts an in-flight copy on the same instance, and destroy() cancels only its own slot.
		const slowTableGate = yield* Deferred.make<void, Clipboard.ClipboardError>();
		const slowQuestionGate = yield* Deferred.make<void, Clipboard.ClipboardError>();
		pendingWrites.set('slow-table', slowTableGate);
		pendingWrites.set('slow-question', slowQuestionGate);

		questionNotice.copy('slow-question', 'Should not show');
		questionNotice.tell('Downloaded the table as a CSV file.');
		yield* Effect.yieldNow;
		expect(clipboardInterrupted).toEqual(['first', 'slow-question']);
		expect(questionNotice.text).toBe('Downloaded the table as a CSV file.');

		tableNotice.copy('slow-table', 'Destroyed before done');
		tableNotice.destroy();
		yield* Effect.yieldNow;
		expect(clipboardInterrupted).toEqual(['first', 'slow-question', 'slow-table']);
		yield* Deferred.complete(slowTableGate, Effect.void);
		yield* Effect.yieldNow;
		expect(tableNotice.text).toBe('');
		tableNotice.tell('Ignored after destroy');
		expect(tableNotice.text).toBe('');

		// Sibling Notice stayed alive through tableNotice.destroy() and clears on its own 2400ms schedule.
		expect(questionNotice.text).toBe('Downloaded the table as a CSV file.');
		yield* TestClock.adjust(Duration.millis(2400));
		expect(questionNotice.text).toBe('');

		// Closing host scope interrupts any remaining Notice work.
		const lingeringGate = yield* Deferred.make<void, Clipboard.ClipboardError>();
		pendingWrites.set('lingering', lingeringGate);
		questionNotice.copy('lingering', 'Late');
		yield* Scope.close(scope, Exit.void);
		expect(clipboardInterrupted).toEqual(['first', 'slow-question', 'slow-table', 'lingering']);
		expect(spoken).not.toContain('Copied first.');
		expect(spoken).not.toContain('Should not show');
		expect(spoken).not.toContain('Destroyed before done');
		expect(spoken).not.toContain('Ignored after destroy');
		expect(spoken).not.toContain('Late');
	}));

	it.effect('captures app layer synchronously on lazy connect(), closes only child Connection on stop, and tears down everything on host scope close', () => Effect.gen(function*() {
		const events: Array<string> = [];
		const makeApp = (label: string): Layer.Layer<Connection> =>
			Connection.layer.pipe(
				Layer.provide(Layer.effect(Session, Effect.gen(function*() {
					events.push(`open:${label}`);
					yield* Effect.addFinalizer(() => Effect.sync(() => { events.push(`close:${label}`); }));
					return quiet(() => Effect.succeed(view(label)));
				})))
			);

		let injected: Layer.Layer<Connection> | undefined = makeApp('first');
		let resolveCalls = 0;
		const scope = yield* Scope.make();
		const host = yield* makePageHost(basePlatform({
			resolveApp: () => {
				resolveCalls += 1;
				return injected ?? makeApp('fallback');
			}
		})).pipe(
			Effect.provideService(Scope.Scope, scope),
			Effect.provide(mockClipboard(() => Effect.void))
		);

		// Blank/frozen/unread mounts never resolve or build Connection.
		expect([resolveCalls, events]).toEqual([0, []]);

		// Simulate check-recovery's synchronous window.listEngine install + finally delete.
		const first = host.connect();
		injected = undefined;
		expect([resolveCalls, events]).toEqual([1, ['open:first']]);

		const firstNote = yield* Deferred.make<string>();
		first.session([], (shown, done) => {
			if (done) Deferred.doneUnsafe(firstNote, Effect.succeed(shown.status.note));
		}, () => {});
		const note = yield* Deferred.await(firstNote);
		expect(note).toBe('first');

		// page.stop() closes ONLY the child Connection, keeping PageHost open for a later connect().
		first.close();
		yield* Effect.yieldNow;
		expect(first.closed?.()).toBe(true);
		expect(events).toEqual(['open:first', 'close:first']);

		injected = makeApp('second');
		const second = host.connect();
		injected = undefined;
		expect([resolveCalls, events]).toEqual([2, ['open:first', 'close:first', 'open:second']]);

		// Tasks forked into PageHost (such as opening) are also interrupted on host scope teardown.
		const taskStarted = yield* Deferred.make<void>();
		let taskInterrupted = false;
		host.run(
			Deferred.complete(taskStarted, Effect.void).pipe(
				Effect.andThen(Effect.never),
				Effect.onInterrupt(() => Effect.sync(() => { taskInterrupted = true; }))
			)
		);
		yield* Deferred.await(taskStarted);

		yield* Scope.close(scope, Exit.void);
		expect(second.closed?.()).toBe(true);
		expect(taskInterrupted).toBe(true);
		expect(events).toEqual(['open:first', 'close:first', 'open:second', 'close:second']);

		// connect() after teardown returns a closed handle without calling resolveApp.
		const afterClose = host.connect();
		let failedMessage = '';
		afterClose.session([], () => {}, (message) => { failedMessage = message; });
		expect([resolveCalls, afterClose.closed?.(), failedMessage]).toEqual([2, true, 'The engine connection is closed.']);
	}));

	it.effect('returns Opening as an Effect from source.opening without unhandled promises', () => Effect.gen(function*() {
		const blank = yield* opening('');
		const valid = yield* opening('s=n:Q3123&l=Q3123:Io');
		const unread = yield* opening('s=z:Q1');
		expect(blank).toEqual({ _tag: 'session', commands: [], labels: {} });
		expect(valid).toEqual({
			_tag: 'session',
			commands: [{ _tag: 'name', id: 'Q3123' }],
			labels: { Q3123: 'Io' }
		});
		expect(unread).toEqual({ _tag: 'unread' });
	}));

	it.effect.each([
		['single write', ['a']],
		['two-write burst', ['a', 'b']],
		['long burst keeping last', ['a', 'b', 'c', 'd', 'e']],
		['repeated values', ['b', 'a', 'b', 'a', 'a', 'c']]
	] as const)('coalesces Queue.sliding(1) bursts (%s) so writes stay serialized and keep the final fragment', ([, fragments]) => Effect.gen(function*() {
		const scope = yield* Scope.make();
		const written: Array<string> = [];
		let active = 0;
		let maxActive = 0;
		const firstGate = yield* Deferred.make<void>();
		const host = yield* makePageHost({
			readAddress: () => '',
			hrefAddress: () => 'https://example.test/',
			writeAddress: (fragment) => Effect.gen(function*() {
				active += 1;
				maxActive = Math.max(maxActive, active);
				if (written.length === 0) yield* Deferred.await(firstGate);
				written.push(fragment);
				active -= 1;
			}),
			downloadCsv: () => 'blob:unused',
			revokeUrl: () => {}
		}).pipe(
			Scope.provide(scope),
			Effect.provide(mockClipboard(() => Effect.void))
		);
		for (const fragment of fragments) host.address.write(fragment);
		yield* Deferred.complete(firstGate, Effect.void);
		yield* TestClock.adjust(Duration.millis(1));
		yield* Effect.yieldNow;
		expect(maxActive).toBe(1);
		expect(written.at(-1)).toBe(fragments.at(-1));
		expect(written.length).toBeLessThanOrEqual(2);
		yield* Scope.close(scope, Exit.void);
	}));
});
