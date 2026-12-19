import type { Command, FromWorker, ItemId, Suggestion, ToWorker, View } from './contract.ts';

export interface Session {
	/** `stop` is aborted when the answer is no longer wanted. */
	run(commands: Command[], stop: AbortSignal, retry?: boolean): AsyncIterable<View> | Promise<View> | View;
	search(text: string, named: ItemId[]): Promise<Suggestion[]> | Suggestion[];
}

export type Post = (message: FromWorker) => void;

const isStream = (value: unknown): value is AsyncIterable<View> =>
	typeof value === 'object' && value !== null && Symbol.asyncIterator in value;

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

async function run(session: Session, { id, commands, retry }: Extract<ToWorker, { type: 'session' }>, stop: AbortSignal, post: Post): Promise<void> {
	const result = session.run(commands, stop, retry);
	if (!isStream(result)) {
		const view = await result;
		if (!stop.aborted) post({ type: 'view', id, view, done: true });
		return;
	}
	let held: View | undefined;
	for await (const view of result) {
		if (stop.aborted) return;
		if (held) post({ type: 'view', id, view: held, done: false });
		if (view.status.phase === 'reading') {
			post({ type: 'view', id, view, done: false });
			held = undefined;
		} else held = view;
	}
	if (stop.aborted) return;
	if (held) post({ type: 'view', id, view: held, done: true });
	else post({ type: 'error', id, message: 'The engine gave no view.' });
}

export function serve(session: Session): (message: ToWorker, post: Post) => Promise<void> {
	const running = new Map<number, AbortController>();
	return async (message, post) => {
		const { id } = message;
		try {
			switch (message.type) {
				case 'search':
					post({ type: 'suggestions', id, items: await session.search(message.text, message.named) });
					return;
				case 'session': {
					const control = new AbortController();
					running.set(id, control);
					await run(session, message, control.signal, post).finally(() => running.delete(id));
					return;
				}
				case 'cancel':
					running.get(id)?.abort();
					return;
				default:
					message satisfies never;
			}
		} catch (error) {
			post({ type: 'error', id, message: reason(error) });
		}
	};
}
