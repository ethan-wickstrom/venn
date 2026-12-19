import type { ToWorker } from './contract.ts';
import { serve } from './serve.ts';
import { createSession } from './source.ts';

const handle = createSession().then(serve);

self.onmessage = (event: MessageEvent<ToWorker>) => {
	void handle.then((reply) => reply(event.data, (message) => self.postMessage(message)));
};
