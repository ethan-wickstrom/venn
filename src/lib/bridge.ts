import type { Command, FromWorker, ItemId, Suggestion, ToWorker, View } from './contract.ts';
import type { Post } from './serve.ts';

export interface Bridge {
	session(commands: Command[], view: (view: View, done: boolean) => void, error: (message: string) => void, retry?: boolean): void;
	preview(commands: Command[], view: (view: View) => void): void;
	/** The answer to the last request of this kind is no longer wanted. */
	cancel(kind: 'session' | 'preview'): void;
	search(text: string, named: ItemId[], items: (items: Suggestion[]) => void, error: (message: string) => void): void;
	close(): void;
}

export interface Link {
	post(message: ToWorker): void;
	stop(): void;
}

export interface Transport {
	spawn(receive: (message: FromWorker) => void, failed: () => void): Link;
	local(): Promise<(message: ToWorker, post: Post) => Promise<void>>;
}

type SessionMessage = Extract<ToWorker, { type: 'session' }>;
type SearchMessage = Extract<ToWorker, { type: 'search' }>;

type Waiting =
	| { kind: 'session' | 'preview'; message: SessionMessage; view: (view: View, done: boolean) => void; error: (message: string) => void }
	| { kind: 'search'; message: SearchMessage; suggestions: (items: Suggestion[]) => void; error: (message: string) => void };

export function createBridge(transport: Transport): Bridge {
	let next = 1;
	const latest = new Map<Waiting['kind'], Waiting>();
	let link: Link | undefined;
	let local: ((message: ToWorker, post: Post) => Promise<void>) | undefined;
	let heard = false;

	const receive = (message: FromWorker) => {
		heard = true;
		const waiting = [...latest.values()].find((entry) => entry.message.id === message.id);
		if (!waiting) return;
		switch (message.type) {
			case 'view':
				if (message.done) latest.delete(waiting.kind);
				if (waiting.kind !== 'search') waiting.view(message.view, message.done);
				return;
			case 'suggestions':
				latest.delete(waiting.kind);
				if (waiting.kind === 'search') waiting.suggestions(message.items);
				return;
			case 'error':
				latest.delete(waiting.kind);
				waiting.error(message.message);
				return;
			default:
				message satisfies never;
		}
	};

	const runLocal = async (message: ToWorker) => {
		if (!local) {
			const made = await transport.local();
			local ??= made;
		}
		void local(message, receive);
	};

	const fallBack = () => {
		link?.stop();
		link = undefined;
		for (const waiting of latest.values()) void runLocal(waiting.message);
	};

	const start = () => {
		try {
			link = transport.spawn(receive, () => {
				if (!heard) fallBack();
			});
		} catch {
			link = undefined;
		}
	};

	const post = (message: ToWorker) => {
		if (link) link.post(message);
		else void runLocal(message);
	};

	const cancel = (kind: Waiting['kind']) => {
		const waiting = latest.get(kind);
		if (!waiting) return;
		latest.delete(kind);
		post({ type: 'cancel', id: waiting.message.id });
	};

	const send = (waiting: Waiting) => {
		cancel(waiting.kind);
		latest.set(waiting.kind, waiting);
		if (!link && !local) start();
		post(waiting.message);
	};

	return {
		session(commands, view, error, retry) {
			send({ kind: 'session', message: { type: 'session', id: next++, commands, retry }, view, error });
		},
		preview(commands, view) {
			send({
				kind: 'preview',
				message: { type: 'session', id: next++, commands },
				view: (result, done) => {
					if (done) view(result);
				},
				error: () => {}
			});
		},
		cancel,
		search(text, named, items, error) {
			send({ kind: 'search', message: { type: 'search', id: next++, text, named }, suggestions: items, error });
		},
		close() {
			latest.clear();
			link?.stop();
			link = undefined;
		}
	};
}
