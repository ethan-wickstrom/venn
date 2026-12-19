export const WDQS = 'https://query-next.wikidata.org';
export const SPARQL = `${WDQS}/sparql`;
export const SITE_AGENT = 'Venn/0.0.1 (https://github.com/ethan-wickstrom; list discovery)';

// Space actual starts, not reservations: a suspended tab must not release a burst on wake.
export function queryPacer() {
	let next = 0;
	let tail = Promise.resolve();
	return () => tail = tail.then(async () => {
		const delay = next - performance.now();
		if (delay > 0) await new Promise((resolve) => setTimeout(resolve, Math.ceil(delay)));
		next = performance.now() + 350;
	});
}
