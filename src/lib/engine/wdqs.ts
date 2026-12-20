import * as Clock from 'effect/Clock';
import * as Context from 'effect/Context';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Semaphore from 'effect/Semaphore';

export const WDQS = 'https://query-next.wikidata.org';
export const SPARQL = `${WDQS}/sparql`;
export const SITE_AGENT = 'Venn (https://github.com/ethan-wickstrom; list discovery)';

/** How far apart one session starts its graph queries. */
export const QUERY_GAP = Duration.millis(350);

/**
 * Starts each effect it is given at least `gap` after the previous one actually started. It measures from the start,
 * not from a reservation, so a suspended tab does not release a burst on wake.
 */
export class Pacer extends Context.Service<Pacer, {
	paced<A, E, R>(start: Effect.Effect<A, E, R>): Effect.Effect<A, E, R>;
}>()('site/lib/engine/wdqs/Pacer') {
	static readonly make = Effect.fnUntraced(function*(gap: Duration.Duration) {
		const turn = yield* Semaphore.make(1);
		let next = Number.NEGATIVE_INFINITY;
		const wait = turn.withPermit(Effect.gen(function*() {
			const now = yield* Clock.currentTimeMillis;
			if (next > now) yield* Effect.sleep(Duration.millis(next - now));
			next = (yield* Clock.currentTimeMillis) + Duration.toMillis(gap);
		}));
		return Pacer.of({
			paced: Effect.fn('Pacer.paced')(function*<A, E, R>(start: Effect.Effect<A, E, R>): Effect.fn.Return<A, E, R> {
				yield* wait;
				return yield* start;
			})
		});
	});

	static readonly layer = Layer.effect(this, this.make(QUERY_GAP));
	/** Starts each query at once, for tests that do not measure pacing. */
	static readonly layerTest = Layer.succeed(this, this.of({ paced: (start) => start }));
}
