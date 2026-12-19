export const WDQS = 'https://query-next.wikidata.org';
export const SPARQL = `${WDQS}/sparql`;
export const SITE_AGENT = 'Venn (https://github.com/ethan-wickstrom; list discovery)';

// Space actual starts, not reservations: a suspended tab must not release a burst on wake.
export function queryPacer(wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))) {
	let next = 0;
	let tail = Promise.resolve();
	return () => tail = tail.then(async () => {
		const delay = next - performance.now();
		if (delay > 0) await wait(Math.ceil(delay));
		next = performance.now() + 350;
	});
}
