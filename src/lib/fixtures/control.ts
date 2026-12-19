import { engine } from '../browser.ts';
import type { Command, ItemId, Suggestion, View } from '../contract.ts';

type Call =
	| { _tag: 'session'; id: number; commands: Command[]; retry?: boolean }
	| { _tag: 'search'; id: number; text: string; named: ItemId[] }
	| { _tag: 'cancel'; id: number };
type Reply =
	| { _tag: 'view'; id: number; view: View; done: boolean }
	| { _tag: 'suggestions'; id: number; items: Suggestion[] }
	| { _tag: 'error'; id: number; message: string };

export function control() {
	const connect = engine.connect;
	const requests: Call[] = [];
	let active = 0, search = 0;
	let show: (view: View, done: boolean) => void;
	let suggest: (items: Suggestion[]) => void;
	let fail: (message: string) => void;
	engine.connect = () => ({
		session(commands, receive, error, retry) {
			if (active) requests.push({ _tag: 'cancel', id: active });
			active = requests.length + 1;
			requests.push({ _tag: 'session', id: active, commands, retry });
			show = receive;
			fail = error;
		},
		search(text, named, receive) {
			search = requests.length + 1;
			requests.push({ _tag: 'search', id: search, text, named });
			suggest = receive;
		},
		cancel(slot) {
			if (slot === 'session' && active) {
				requests.push({ _tag: 'cancel', id: active });
				active = 0;
			}
		},
		preview() {},
		close() { active = search = 0; }
	});
	return { requests, restore() { engine.connect = connect; }, reply(data: Reply) {
		if (data._tag === 'suggestions') {
			if (search === data.id) suggest(data.items);
		} else if (active === data.id) {
			if (data._tag === 'error' || data.done) active = 0;
			if (data._tag === 'error') fail(data.message);
			else show(data.view, data.done);
		}
	} };
}
