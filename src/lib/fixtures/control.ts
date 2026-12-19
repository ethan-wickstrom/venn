import { engine } from '../browser.ts';
import type { Command, ItemId, Suggestion, View } from '../contract.ts';

type Call =
	| { type: 'session'; id: number; commands: Command[]; retry?: boolean }
	| { type: 'search'; id: number; text: string; named: ItemId[] }
	| { type: 'cancel'; id: number };
type Reply =
	| { type: 'view'; id: number; view: View; done: boolean }
	| { type: 'suggestions'; id: number; items: Suggestion[] }
	| { type: 'error'; id: number; message: string };

export function control() {
	const connect = engine.connect;
	const requests: Call[] = [];
	let active = 0, search = 0;
	let show: (view: View, done: boolean) => void;
	let suggest: (items: Suggestion[]) => void;
	let fail: (message: string) => void;
	engine.connect = () => ({
		session(commands, receive, error, retry) {
			if (active) requests.push({ type: 'cancel', id: active });
			active = requests.length + 1;
			requests.push({ type: 'session', id: active, commands, retry });
			show = receive;
			fail = error;
		},
		search(text, named, receive) {
			search = requests.length + 1;
			requests.push({ type: 'search', id: search, text, named });
			suggest = receive;
		},
		cancel(slot) {
			if (slot === 'session' && active) {
				requests.push({ type: 'cancel', id: active });
				active = 0;
			}
		},
		preview() {},
		close() { active = search = 0; }
	});
	return { requests, restore() { engine.connect = connect; }, reply(data: Reply) {
		if (data.type === 'suggestions') {
			if (search === data.id) suggest(data.items);
		} else if (active === data.id) {
			if (data.type === 'error' || data.done) active = 0;
			if (data.type === 'error') fail(data.message);
			else show(data.view, data.done);
		}
	} };
}
