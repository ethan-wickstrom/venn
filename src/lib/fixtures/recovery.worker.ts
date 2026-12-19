import type { ToWorker } from '../contract.ts';
import { theData, titleOf } from '../data/titles.ts';
import { createSession } from '../engine/index.ts';
import { replay, request, type Answer } from '../engine/recording.ts';
import recording from '../engine/session.recorded.json' with { type: 'json' };
import { serve } from '../serve.ts';

const answers: Record<string, Answer> = recording;
let first = true;
const handle = serve(createSession({
	wait: async () => {},
	async fetch(input, init) {
		const { key, query } = request(input, init);
		// Lose both routes to a list initially: shared statements and names for article lookup.
		const names = query?.includes('SAMPLE(?en)') && query.includes('wd:Q3123 wd:Q3143 } OPTIONAL');
		if (first && (names || query?.includes('VALUES ?p {'))) return new Response(null, { status: 500 });
		if (self.name === 'partial' && query?.includes('ps:P4224')) return new Response(null, { status: 500 });
		const answer = answers[key];
		if (!answer) {
			// The engine can tolerate missing reads. An incomplete fixture must fail the test instead.
			self.postMessage({ type: 'miss', key });
			throw new Error(key);
		}
		await new Promise((resolve) => setTimeout(resolve, 0));
		return replay(key, answer);
	}
}, { titleOf, theData }));

self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
	if (data.type === 'session' && data.retry) first = false;
	void handle(data, (message) => self.postMessage(message));
};
