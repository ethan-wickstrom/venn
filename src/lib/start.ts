import * as Effect from 'effect/Effect';
import * as BrowserRuntime from '@effect/platform-browser/BrowserRuntime';
import { application } from './application.ts';
import { queryPacer } from './engine/wdqs.ts';

const load = Effect.gen(function*() {
	if (import.meta.env.VITE_FIXTURES === '1') {
		const fixture = yield* Effect.promise(() => import('./fixtures/session.ts'));
		return fixture.createSession();
	}
	const [engine, data] = yield* Effect.all([
		Effect.promise(() => import('./engine/index.ts')),
		Effect.promise(() => import('./data/titles.ts'))
	], { concurrency: 'unbounded' });
	const timers = new Set<ReturnType<typeof setTimeout>>();
	const wait = (ms: number) => new Promise<void>(resolve => {
		const timer = setTimeout(() => { timers.delete(timer); resolve(); }, ms);
		timers.add(timer);
	});
	yield* Effect.addFinalizer(() => Effect.sync(() => {
		for (const timer of timers) clearTimeout(timer);
		timers.clear();
	}));
	return yield* engine.createSession({ beforeQuery: queryPacer(wait), fetch: (...request) => fetch(...request), wait }, data);
});

export function start(make = load) {
	const { connection, program } = application(make);
	BrowserRuntime.runMain(program);
	return connection;
}
