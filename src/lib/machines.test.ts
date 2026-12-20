import { readdirSync, readFileSync } from 'node:fs';
import * as Duration from 'effect/Duration';
import { describe, expect, it, vi } from 'vitest';
import { decodeSession } from './address.ts';
import type { PageConnection } from './application.ts';
import { Live } from './machine.svelte.ts';
import { actor, replay, type Machine } from './machine.ts';
import { notice } from './ui/notice.ts';
import { peek } from './page/peek.ts';
import { session, type Event as SessionEvent } from './page/session.ts';
import { showing, type Event as ShowingEvent } from './page/showing.ts';
import type { Command, ItemId, Question, Row, Thing, View, Zone } from './contract.ts';
import { Page, type Address } from './page.svelte.ts';
import { emptyView } from './view.ts';
import { questionCard, type Effect as CardEffect, type Event as CardEvent, type State as CardState } from './ui/question.ts';
import { work, type Event as WorkEvent } from './ui/work.ts';

const thing = (id: ItemId, label: string): Thing => ({ id, label, description: '' });
const row = (id: ItemId, zone: Zone): Row => ({ ...thing(id, `label of ${id}`), chance: 0.5, zone, cells: [] });
const viewOf = (rows: Row[], more: Partial<View> = {}): View => ({ ...emptyView, status: { phase: 'asking', note: '' }, table: { ...emptyView.table, rows }, ...more });

describe('a running machine', () => {
	type Event = 'first' | 'second';
	const noted: Machine<string[], Event, 'reply' | 'note'> = {
		initial: [],
		step: (state, event) => [[...state, event], event === 'first' ? ['reply', 'note'] : []]
	};

	it('finishes one event, effects and all, before it takes the next', () => {
		const order: string[] = [];
		const running = actor(noted, (effect, send) => {
			order.push(`${effect} after ${running.state().join(' ')}`);
			if (effect === 'reply') send('second');
		});
		running.send('first');
		expect(order).toEqual(['reply after first', 'note after first']);
		expect(running.state()).toEqual(['first', 'second']);
	});
	it('reaches the state its events fold to, and reports a state only when it is a new one', () => {
		const steady: Machine<number, number, never> = { initial: 0, step: (state, by) => [state + by, []] };
		const seen: number[] = [];
		const running = actor(steady, () => {}, (state) => seen.push(state));
		const events = [2, 0, 0, 3];
		events.forEach(running.send);
		expect(running.state()).toBe(replay(steady, events));
		expect(seen).toEqual([2, 5]);
	});
	it('still runs after an effect throws', () => {
		const running = actor(noted, (effect) => {
			if (effect === 'note') throw new Error('refused');
		});
		expect(() => running.send('first')).toThrow('refused');
		running.send('second');
		expect(running.state()).toEqual(['first', 'second']);
	});
});

describe('the machines', () => {
	const pure = (specifier: string) => specifier === 'effect/Match' ||
		(/^(?:\.\.?\/|#lib\/)/.test(specifier) && ['machine.ts', 'contract.ts', 'commands.ts', 'view.ts'].includes(specifier.split('/').at(-1)!));

	it('reject the Effect barrel and all but the exact matcher import', () => {
		expect(['effect', 'effect/Effect', 'effect/Match', 'effect/Match/index', 'effect/view.ts', 'other/Match'].filter((path) => pure(path))).toEqual(['effect/Match']);
	});

	it('know no other machine, and nothing that performs an effect', () => {
		const lib = new URL('./', import.meta.url);
		const imports = readdirSync(lib, { recursive: true, encoding: 'utf8' })
			.filter((file) => /(?<!\.svelte|\.test)\.ts$/.test(file))
			.map((file) => ({ file, from: [...readFileSync(new URL(file, lib), 'utf8').matchAll(/\b(?:from\s+|import\s*(?:\(\s*)?)["']([^"']+)["']/g)].map((match) => match[1]!) }))
			.filter(({ from }) => from.some((path) => path.endsWith('/machine.ts')));
		expect(imports.map(({ file }) => file)).toEqual(expect.arrayContaining(['page/session.ts', 'ui/combobox.ts']));
		expect(imports.flatMap(({ file, from }) => from.filter((module) => !pure(module)).map((module) => `${file} imports ${module}`))).toEqual([]);
	});
});

describe('the session', () => {
	const play = (events: SessionEvent[], from = session.initial) => events.reduce((state, event) => session.step(state, event)[0], from);
	const named: SessionEvent[] = [
		{ _tag: 'named', thing: thing('Q1', 'Io (moon)'), cells: ['1610'] },
		{ _tag: 'did', command: { _tag: 'answer', thing: 'Q2', value: 'no' }, label: 'Europa' }
	];

	it('reports every change with the commands and only the labels they still use', () => {
		const state = play(named);
		expect(state.commands).toEqual([{ _tag: 'name', id: 'Q1', cells: ['1610'] }, { _tag: 'answer', thing: 'Q2', value: 'no' }]);
		const [after, effects] = session.step(state, { _tag: 'revised', at: 1, value: null });
		expect(effects).toEqual([{ _tag: 'changed', commands: after.commands, labels: { Q1: 'Io' } }]);
		expect(after.labels).toEqual({ Q1: 'Io', Q2: 'Europa' });
	});
	it('names a thing without its disambiguation, and keeps a name that is nothing else', () => {
		expect(play(named).labels.Q1).toBe('Io');
		expect(play([{ _tag: 'named', thing: thing('Q3', '(500) Days'), cells: [] }]).labels.Q3).toBe('(500) Days');
		expect(play([{ _tag: 'named', thing: thing('Q4', '(parenthesis)'), cells: [] }]).labels.Q4).toBe('(parenthesis)');
	});
	it('brings back what Start over cleared, until the next change', () => {
		const before = play(named);
		const cleared = play([{ _tag: 'restarted' }], before);
		expect([cleared.commands, cleared.labels]).toEqual([[], {}]);
		const back = play([{ _tag: 'restored' }], cleared);
		expect([back.commands, back.labels, back.restarted]).toEqual([before.commands, before.labels, null]);
		const moved = play([{ _tag: 'named', thing: thing('Q5', 'Ganymede'), cells: [] }], cleared);
		expect(session.step(moved, { _tag: 'restored' })).toEqual([moved, []]);
	});
	it('learns a label without changing one it has, and without calling that a change', () => {
		const [state, effects] = session.step(play(named), { _tag: 'learned', labels: { Q1: 'Io the moon', Q9: 'Callisto' }, things: [thing('Q1', 'Io, again')] });
		expect(effects).toEqual([]);
		expect(state.labels).toEqual({ Q1: 'Io', Q2: 'Europa', Q9: 'Callisto' });
		expect(state.things.get('Q1')?.label).toBe('Io, again');
	});
	it('changes nothing for a blank detail, or for an answer that is not there to revise', () => {
		const state = play(named);
		expect(session.step(state, { _tag: 'detailed', id: 'Q1', text: '  ' })).toEqual([state, []]);
		expect(session.step(state, { _tag: 'revised', at: 0, value: 'yes' })).toEqual([state, []]);
		expect(session.step(state, { _tag: 'revised', at: 7, value: null })).toEqual([state, []]);
		expect(play([{ _tag: 'detailed', id: 'Q1', text: ' Galileo ' }], state).commands[0]).toEqual({ _tag: 'name', id: 'Q1', cells: ['1610', 'Galileo'] });
	});
});

describe('the showing', () => {
	const machine = showing<string>();
	const play = (events: ShowingEvent<string>[], from = machine.initial) => events.reduce((state, event) => machine.step(state, event)[0], from);
	const asked: ShowingEvent<string> = { _tag: 'asked', ask: 'q' };
	const first = viewOf([row('Q1', 'sure'), row('Q2', 'doubt'), row('Q3', 'doubt')]);
	const shown = play([asked, { _tag: 'viewed', view: first, done: true }]);

	it('publishes running before ask and drains inline replies in order after ask returns', () => {
		const trace: string[] = [];
		const live = new Live(machine, (effect, send) => {
			trace.push(`${effect._tag}:${live.state.work._tag}:${live.state.beat}`);
			if (effect._tag === 'ask') {
				send({ _tag: 'viewed', done: false, view: first });
				send({ _tag: 'viewed', done: true, view: emptyView });
				expect(live.state.view).toBe(emptyView);
				trace.push(`return:${live.state.work._tag}:${live.state.beat}`);
			} else if (effect._tag === 'showed') {
				expect(effect.before).toBe(first);
				expect(live.state.view).toBe(emptyView);
			}
		});
		live.send(asked);
		const final = live.state;
		live.send({ _tag: 'viewed', done: true, view: first });
		expect(live.state).toBe(final);
		expect(trace).toEqual(['ask:running:0', 'return:running:0', 'showed:idle:1']);
	});
	it('finishes cancel and showed before a nested ask while another instance runs immediately', () => {
		const trace: string[] = [];
		const peer = new Live(machine, () => trace.push('peer'));
		const live = new Live(machine, (effect, send) => {
			trace.push(`${effect._tag}:${live.state.work._tag}:${live.state.beat}`);
			if (effect._tag === 'cancel') {
				send(asked);
				peer.send(asked);
				trace.push(`back:${live.state.work._tag}`);
			}
		});
		live.send(asked);
		live.send({ _tag: 'cleared' });
		expect(trace).toEqual(['ask:running:0', 'cancel:idle:1', 'peer', 'back:idle', 'showed:idle:1', 'ask:running:1']);
	});
	it('keeps the cleared state and drops the queued freeze and remaining effects when cancel throws', () => {
		const trace: string[] = [];
		const live = new Live(machine, (effect, send) => {
			trace.push(effect._tag);
			if (effect._tag === 'cancel') {
				send({ _tag: 'froze', view: first });
				throw new Error('refused');
			}
		});
		live.send(asked);
		expect(() => live.send({ _tag: 'cleared' })).toThrow('refused');
		expect(live.state.work._tag).toBe('idle');
		live.send(asked);
		expect([live.state.beat, live.state.work._tag, trace]).toEqual([1, 'running', ['ask', 'cancel', 'ask']]);
	});
	it('publishes distinct equivalent states even without a mounted reader', async () => {
		vi.useFakeTimers();
		try {
			const live = new Live(machine, () => {});
			live.send(asked);
			const before = live.state;
			live.send(asked);
			const after = live.state;
			expect(after).toEqual(before);
			expect(after).not.toBe(before);
			await vi.runAllTimersAsync();
			expect(live.state).toBe(after);
		} finally { vi.useRealTimers(); }
	});
	it('shows a whole View, and says what it showed and what was there before', () => {
		const next = viewOf([row('Q1', 'sure'), row('Q2', 'sure')]);
		const [state, effects] = machine.step(play([asked], shown), { _tag: 'viewed', view: next, done: true });
		expect(effects).toEqual([{ _tag: 'showed', view: next, before: first }]);
		expect([state.view, state.beat, state.work]).toEqual([next, 2, { _tag: 'idle' }]);
		expect(state.rows.map((entry) => `${entry.id}${entry.leaving ? ' leaving' : ''}`)).toEqual(['Q1', 'Q2', 'Q3 leaving']);
		expect(play([{ _tag: 'swept' }], state).rows.map((entry) => entry.id)).toEqual(['Q1', 'Q2']);
	});
	it('marks the rows a View made sure, unless there was no table before or they are too many to tell apart', () => {
		const sure = (count: number) => viewOf(Array.from({ length: 8 }, (_, at) => row(`Q${at + 1}`, at < count ? 'sure' : 'doubt')));
		expect(shown.fresh.size).toBe(0);
		const from = play([asked, { _tag: 'viewed', view: sure(1), done: true }]);
		const after = (count: number) => [...play([asked, { _tag: 'viewed', view: sure(count), done: true }], from).fresh];
		expect(after(7)).toEqual(['Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7']);
		expect(after(8)).toEqual([]);
	});
	it('keeps the table on the page while the engine reads, and only says what it is doing', () => {
		const reading = viewOf([], { status: { phase: 'reading', note: 'Reading.' } });
		const kept = play([asked, { _tag: 'viewed', view: reading, done: false }], shown);
		expect([kept.view, kept.work, kept.beat]).toEqual([first, { _tag: 'running', progress: reading.status }, 1]);
		const bare = play([asked, { _tag: 'viewed', view: reading, done: false }]);
		expect([bare.view, bare.work, bare.beat]).toEqual([reading, { _tag: 'running', progress: null }, 0]);
	});
	it('says a run failed over the table it has, and asks nothing', () => {
		const state = play([asked, { _tag: 'failed', message: 'No service answered.' }], { ...shown, view: { ...first, question: { _tag: 'closing', list: 'films', text: '' } } });
		expect([state.view.status, state.view.question, state.view.table, state.work]).toEqual([{ phase: 'error', note: 'No service answered.' }, null, first.table, { _tag: 'idle' }]);
	});
	it('ignores what a run sends after the run was dropped', () => {
		const [cleared, effects] = machine.step(play([asked], shown), { _tag: 'cleared' });
		expect(cleared.view).toBe(emptyView);
		expect(effects).toEqual([{ _tag: 'cancel' }, { _tag: 'showed', view: emptyView, before: first }]);
		expect(machine.step(shown, { _tag: 'cleared' })[1]).toEqual([{ _tag: 'showed', view: emptyView, before: first }]);
		expect(machine.step(cleared, { _tag: 'viewed', view: first, done: true })).toEqual([cleared, []]);
		expect(machine.step(cleared, { _tag: 'failed', message: 'late' })).toEqual([cleared, []]);
		const frozen = play([{ _tag: 'froze', view: first }]);
		expect(machine.step(frozen, { _tag: 'viewed', view: emptyView, done: true })).toEqual([frozen, []]);
	});
});

describe('the peek', () => {
	const machine = peek<string, number, string>();
	it('asks afresh for each list pointed at, and shows only the answer for the list still pointed at', () => {
		const [first, effects] = machine.step(machine.initial, { _tag: 'pointed', list: 'a', size: 3, ask: 'ask a' });
		expect(effects).toEqual([{ _tag: 'cancel' }, { _tag: 'ask', list: 'a', ask: 'ask a' }]);
		const [second] = machine.step(first, { _tag: 'pointed', list: 'b', size: 5, ask: 'ask b' });
		expect(machine.step(second, { _tag: 'previewed', list: 'a', ids: new Set([1]) })).toEqual([second, []]);
		expect(machine.step(second, { _tag: 'previewed', list: 'b', ids: new Set([2]) })[0]).toEqual({ _tag: 'shown', list: 'b', size: 5, ids: new Set([2]) });
	});
	it('cancels when the pointer leaves, once', () => {
		const [asking] = machine.step(machine.initial, { _tag: 'pointed', list: 'a', size: 3, ask: 'ask a' });
		const [away, effects] = machine.step(asking, { _tag: 'left' });
		expect([away, effects]).toEqual([{ _tag: 'away' }, [{ _tag: 'cancel' }]]);
		expect(machine.step(away, { _tag: 'left' })).toEqual([away, []]);
		expect(machine.step(away, { _tag: 'previewed', list: 'a', ids: new Set([1]) })).toEqual([away, []]);
	});
});

describe('the notice', () => {
	it('says a message aloud and keeps it until its own time is up, not an earlier message’s', () => {
		const [first, effects] = notice.step(notice.initial, { _tag: 'told', message: 'Copied.' });
		expect(effects).toEqual([{ _tag: 'say', message: 'Copied.' }, { _tag: 'stay', ms: 2400, turn: 1 }]);
		const [second] = notice.step(first, { _tag: 'told', message: 'Downloaded.' });
		expect(notice.step(second, { _tag: 'stayed', turn: 1 })[0].text).toBe('Downloaded.');
		expect(notice.step(second, { _tag: 'stayed', turn: 2 })[0].text).toBe('');
	});
	it('says nothing until the copy is done, and says so when it is refused', () => {
		expect(notice.step(notice.initial, { _tag: 'copying', text: 'a\tb', done: 'Copied.' })).toEqual([notice.initial, [{ _tag: 'copy', text: 'a\tb', done: 'Copied.' }]]);
		const [refused, effects] = notice.step(notice.initial, { _tag: 'refused' });
		expect(refused.text).toContain('copy it by hand');
		expect(effects[0]).toEqual({ _tag: 'say', message: refused.text });
	});
});

describe('the page', () => {
	type Run = { commands: Command[]; view: (view: View, done: boolean) => void; error: (message: string) => void; retry?: boolean };
	function world(fragment = '') {
		const runs: Run[] = [];
		const previews: { commands: Command[]; view: (view: View) => void }[] = [];
		const waits: { ms: number; then: () => void }[] = [];
		const log: string[] = [];
		const connection: PageConnection = {
			session: (commands, view, error, retry) => void runs.push({ commands, view, error, retry }),
			after: (delay, then) => void waits.push({ ms: Duration.toMillis(delay), then }),
			preview: (commands, view) => void (previews.push({ commands, view }), log.push('preview')),
			cancel: (kind) => void log.push(`cancel ${kind}`),
			search: () => {},
			close: () => void log.push('close')
		};
		const written: string[] = [];
		const address: Address = { read: () => fragment, write: (next) => void written.push(next), href: () => `https://example.org/#${written.at(-1) ?? fragment}` };
		let connected = 0;
		const page = new Page(() => (connected++, connection), address);
		return { page, runs, previews, waits, log, written, connected: () => connected };
	}
	const io = thing('Q1', 'Io (moon)');
	const lists = [
		{ key: 'moons', title: 'Moons of Jupiter', size: 95, loaded: 95, chance: 0.7, inside: [] },
		{ key: 'galilean', title: 'Galilean moons', size: 4, loaded: 4, chance: 0.3, inside: [] }
	];
	const asking = viewOf([row('Q1', 'yours'), row('Q2', 'doubt')], {
		named: [thing('Q1', 'Io')],
		lists,
		guess: 'moons',
		question: { _tag: 'closing', list: 'moons', text: 'Is this your whole list?' }
	});

	it('stays pending through an inline retry failure and leaves its one-second wait to the connection, which stop closes', () => {
		const trace: string[] = [];
		let waited = () => {};
		const page = new Page(() => ({
			session(_, __, fail, retry) {
				trace.push(`${retry}:${page.pending}`);
				fail('bad');
				trace.push(`returned:${page.pending}`);
			},
			after(delay, then) {
				trace.push(`after ${Duration.toMillis(delay)}:${page.pending}`);
				waited = then;
			},
			close() { trace.push('close'); },
			preview() {}, cancel() {}, search() {}
		}), { read: () => '', write() {}, href: () => '' });
		page.name(io, []);
		waited();
		expect(page.view.status.phase).toBe('error');
		page.name(thing('Q2', 'Europa'), []);
		page.stop();
		expect(trace).toEqual(['false:true', 'after 1000:true', 'returned:true', 'true:true', 'returned:true', 'false:true', 'after 1000:true', 'returned:true', 'close']);
	});
	it('repairs a partial list once, a second later, and never replaces the question on screen', () => {
		const { page, runs, waits } = world();
		page.name(io, []);
		runs[0]!.view({ ...asking, status: { ...asking.status, partial: 'list', gaps: ['categories'] } }, true);
		expect([runs.length, waits.map((wait) => wait.ms)]).toEqual([1, [1000]]);
		waits[0]!.then();
		expect(runs.map((run) => run.retry)).toEqual([false, true]);
		runs[1]!.view(asking, true);
		expect([page.view.question, page.view.status.partial, page.recovered]).toEqual([asking.question, 'list', false]);
		expect(waits.length).toBe(1);
	});
	it('withdraws the gas giants result as soon as Earth joins Jupiter and Saturn', () => {
		const { page, runs } = world();
		const pair = [thing('Q319', 'Jupiter'), thing('Q193', 'Saturn')];
		const three = [...pair, thing('Q2', 'Earth')];
		page.begin(pair.map((thing) => ({ thing, cells: [] })));
		runs[0]!.view(viewOf(pair.map(({ id }) => row(id, 'yours')), {
			named: pair, shared: [{ label: 'are gas giants', count: 2 }], guess: 'giants',
			lists: [{ ...lists[0]!, key: 'giants', title: 'Gas giants' }], question: asking.question
		}), true);
		expect(page.guess?.title).toBe('Gas giants');
		page.name(three[2]!, []);
		const pending = () => {
			expect(page.named).toEqual(three);
			expect([page.pending, page.status.phase]).toEqual([true, 'reading']);
			expect([page.guess, page.view.shared, page.view.question, page.rows]).toEqual([undefined, [], null, []]);
		};
		pending();
		runs[1]!.view(viewOf([], { named: three, status: { phase: 'reading', note: 'Checking' } }), false);
		pending();
		runs[1]!.view(viewOf(three.map(({ id }) => row(id, 'yours')), {
			named: three, lists: [{ ...lists[0]!, key: 'planets', title: 'Planets', size: 8 }], guess: 'planets'
		}), true);
		expect([page.pending, page.guess?.size, page.rows.length]).toEqual([false, 8, 3]);
	});
	it('writes each change to the address, asks the engine, and shows the View that comes back', () => {
		const { page, runs, written } = world();
		page.name(io, ['1610']);
		expect(written.map(decodeSession)).toEqual([{ commands: [{ _tag: 'name', id: 'Q1', cells: ['1610'] }], labels: { Q1: 'Io' } }]);
		expect(runs.map((run) => run.commands)).toEqual([page.commands]);
		expect([page.pending, page.named.map((named) => named.label), page.beat]).toEqual([true, ['Io'], 0]);
		runs[0]!.view(asking, true);
		expect([page.pending, page.view, page.beat, page.guess?.title]).toEqual([false, asking, 1, 'Moons of Jupiter']);
		expect(page.labels).toMatchObject({ Q2: 'label of Q2', moons: 'Moons of Jupiter' });
		expect(written).toHaveLength(1);
	});
	it('answers the open question, labels the answer for the line of past answers, and takes no answer while it waits', () => {
		const { page, runs } = world();
		page.name(io, []);
		page.answer(page.view.question, 'yes');
		expect(runs).toHaveLength(1);
		runs[0]!.view(asking, true);
		page.answer({ _tag: 'closing', list: 'previous', text: 'Old question' }, 'yes');
		page.answer(page.view.question, 'unsure');
		expect(runs).toHaveLength(1);
		page.answer(page.view.question, 'no');
		expect(page.past).toEqual([{ at: 1, command: { _tag: 'rule', list: 'moons', value: 'no' }, label: 'Moons of Jupiter' }]);
		page.answer(page.view.question, 'yes');
		expect(runs).toHaveLength(2);
	});
	it('stays empty after Start over when the run it dropped answers late', () => {
		const { page, runs, written, log } = world();
		page.name(io, []);
		page.restart();
		expect(log).toEqual(['cancel session']);
		runs[0]!.view(asking, true);
		expect([page.view, page.rows, page.commands, page.pending]).toEqual([emptyView, [], [], false]);
		expect(decodeSession(written.at(-1)!)).toEqual({ commands: [], labels: {} });
		page.undoRestart();
		expect(runs.at(-1)!.commands).toEqual([{ _tag: 'name', id: 'Q1' }]);
		expect(page.restarted).toBeNull();
	});
	it('previews the list a person points at, and drops the preview when the session changes', () => {
		const { page, runs, previews, log } = world();
		page.name(io, []);
		runs[0]!.view(asking, true);
		page.peek('moons');
		expect(previews).toEqual([]);
		page.peek('galilean');
		expect(previews[0]!.commands).toEqual([...page.commands, { _tag: 'rule', list: 'galilean', value: 'yes' }]);
		expect(page.preview).toBeNull();
		previews[0]!.view(viewOf([row('Q1', 'yours'), row('Q7', 'sure')]));
		expect(page.preview).toMatchObject({ list: 'galilean', size: 4, ids: new Set(['Q1', 'Q7']) });
		log.length = 0;
		page.lean('galilean');
		expect([page.preview, log]).toEqual([null, ['cancel preview']]);
		expect(page.past.at(-1)?.label).toBe('Galilean moons');
	});
	it('opens a session by asking the engine without writing the address, and a scene without the engine', () => {
		const opened = world();
		opened.page.start({ _tag: 'session', commands: [{ _tag: 'name', id: 'Q1' }], labels: { Q1: 'Io' } });
		expect([opened.runs.length, opened.written, opened.page.named[0]?.label]).toEqual([1, [], 'Io']);
		const blank = world();
		blank.page.start({ _tag: 'session', commands: [], labels: {} });
		expect([blank.connected(), blank.page.view, blank.page.beat]).toEqual([0, emptyView, 0]);
		const scene = world();
		scene.page.start({ _tag: 'scene', commands: [{ _tag: 'name', id: 'Q1' }], labels: {}, view: asking });
		scene.page.peek('galilean');
		expect([scene.connected(), scene.page.view, scene.page.pending, scene.page.beat]).toEqual([0, asking, false, 1]);
		const unread = world();
		unread.page.start({ _tag: 'unread' });
		expect(unread.page.unread).toBe(true);
		unread.page.restart();
		expect(unread.page.unread).toBe(false);
	});
});

describe('the question card', () => {
	const card = questionCard({ questionIn: 120, working: 400 });
	const asked = (text: string): Question => ({ _tag: 'closing', list: 'list', text });
	const [q1, q2, q3] = [asked('first'), asked('second'), asked('third')];
	let state: CardState;
	let effects: readonly CardEffect[];
	const send = (event: CardEvent) => ([state, effects] = card.step(state, event));
	const ticket = (timer: 'swap' | 'late'): number => {
		const wait = effects.find((effect) => effect._tag === 'wait' && effect.timer === timer);
		if (wait?._tag !== 'wait') throw new Error(`no ${timer} timer`);
		return wait.ticket;
	};
	const answer = (now: number) => {
		send({ _tag: 'pressed', index: 0, current: state.card._tag === 'empty' ? null : state.card.question, pending: false });
		send({ _tag: 'answered', value: 'yes', now });
	};
	const openOn = (question: Question) => {
		state = card.initial;
		send({ _tag: 'changed', question, now: 0, smooth: true });
	};

	it('waits for the next question from the answer, not from when the engine replies, and not at all from the keys', () => {
		openOn(q1);
		answer(1000);
		send({ _tag: 'changed', question: q2, now: 1030, smooth: true });
		expect(effects).toEqual([{ _tag: 'wait', timer: 'swap', ms: 90, ticket: ticket('swap') }]);
		expect(state.card).toMatchObject({ _tag: 'answered', question: q1 });
		send({ _tag: 'due', timer: 'swap', ticket: ticket('swap'), pending: false });
		expect(state.card).toEqual({ _tag: 'open', question: q2, pressed: null });

		answer(2000);
		send({ _tag: 'changed', question: q3, now: 2030, smooth: false });
		expect(state.card).toEqual({ _tag: 'open', question: q3, pressed: null });
		expect(effects).toEqual([{ _tag: 'revealed', question: q3 }]);
	});
	it('shows the working line only for the answer whose timer it is', () => {
		openOn(q1);
		answer(1000);
		const first = ticket('late');
		send({ _tag: 'changed', question: q2, now: 1200, smooth: true });
		answer(1300);
		const second = ticket('late');
		send({ _tag: 'due', timer: 'late', ticket: first, pending: true });
		expect(state.card).toMatchObject({ _tag: 'answered', question: q2, working: false });
		send({ _tag: 'due', timer: 'late', ticket: second, pending: true });
		expect(state.card).toMatchObject({ _tag: 'answered', question: q2, working: true });
	});
	it('does not let a swap timer from an earlier answer bring a newer question early', () => {
		openOn(q1);
		answer(1000);
		send({ _tag: 'changed', question: q2, now: 1030, smooth: true });
		const early = ticket('swap');
		send({ _tag: 'pressed', index: 1, current: q2, pending: false });
		answer(1050);
		send({ _tag: 'changed', question: q3, now: 1060, smooth: true });
		expect(effects).toEqual([{ _tag: 'wait', timer: 'swap', ms: 110, ticket: ticket('swap') }]);
		send({ _tag: 'due', timer: 'swap', ticket: early, pending: false });
		expect(state.card).toMatchObject({ _tag: 'answered', question: q2 });
	});
	it('takes a press while the next question waits as a wish to see it, not as an answer to the old one', () => {
		openOn(q1);
		answer(1000);
		send({ _tag: 'changed', question: q2, now: 1030, smooth: true });
		send({ _tag: 'pressed', index: 2, current: q2, pending: false });
		expect(state.card).toEqual({ _tag: 'open', question: q2, pressed: null });
		expect(effects).toEqual([{ _tag: 'revealed', question: q2 }]);
		send({ _tag: 'pressed', index: 2, current: q2, pending: true });
		expect(effects).toEqual([]);
	});
});

describe('the reading log', () => {
	const read = (stage: WorkEvent['stage'], now: number, things = 0): WorkEvent => ({
		_tag: 'status',
		stage,
		things,
		now,
		names: 'Ada and Alan',
		facts: 2
	});
	const play = (...events: WorkEvent[]) => {
		let state = work.initial;
		const effects: unknown[] = [];
		for (const event of events) {
			const [next, out] = work.step(state, event);
			state = next;
			effects.push(...out);
		}
		return { state, effects };
	};
	const keys = (state: ReturnType<typeof play>['state']) => (state._tag === 'reading' ? state.log.map((entry) => entry.key) : []);

	it('logs every stage it passed, also those the engine skipped over', () => {
		const { state } = play(read('start', 1000), read('loading', 1500, 40), read('testing', 2500, 40));
		expect(state).toMatchObject({ _tag: 'reading', stage: 'testing' });
		if (state._tag !== 'reading') return;
		expect(state.log).toEqual([
			{ key: 'start', text: 'Looked for information about Ada and Alan', ms: 500 },
			{ key: 'things', text: 'Found 2 clues to compare', ms: 500 },
			{ key: 'loading', text: 'Found 40 more entries to check', ms: 1500 }
		]);
	});
	it('logs a stage once, even when the engine reports an earlier one again', () => {
		const { state } = play(read('things', 0), read('loading', 100), read('things', 200), read('testing', 300, 7));
		expect(state).toMatchObject({ stage: 'testing' });
		expect(keys(state)).toEqual(['start', 'things', 'loading']);
	});
	it('says how long reading took when it ends, and clears that when the next reading starts', () => {
		const { state, effects } = play(read('start', 1000), read('loading', 1200, 1234), read(null, 3500), read('start', 5000));
		expect(effects).toEqual([
			{ _tag: 'summary', text: '' },
			{ _tag: 'summary', text: 'Considered 1,234 possible matches in 2.5 s' },
			{ _tag: 'summary', text: '' }
		]);
		expect(keys(state)).toEqual([]);
	});
	it('does not carry earlier candidates into a read with only the examples', () => {
		const { state } = play(read('testing', 0, 40), read(null, 500), read('start', 600), read('testing', 700));
		expect(state.things).toBe(0);
		expect(keys(state)).not.toContain('loading');
	});
	it('says nothing when it ends before any stage was done', () => {
		expect(play(read('start', 0), read(null, 900)).effects).toEqual([{ _tag: 'summary', text: '' }]);
	});
});
