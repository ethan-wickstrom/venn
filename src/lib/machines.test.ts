import * as BunFileSystem from '@effect/platform-bun/BunFileSystem';
import { describe, expect, it, vi } from '@effect/vitest';
import * as Arr from 'effect/Array';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Match from 'effect/Match';
import * as Option from 'effect/Option';
import * as Rec from 'effect/Record';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as Str from 'effect/String';
import { decodeSession, encodeSession } from './address.ts';
import type { PageConnection } from './application.ts';
import { subjectOf } from './commands.ts';
import { fold } from './engine/fold.ts';
import { Live } from './machine.svelte.ts';
import { actor, replay, type Machine } from './machine.ts';
import { notice } from './ui/notice.ts';
import { peek, type Event as PeekEvent, type State as PeekState } from './page/peek.ts';
import { session, type Event as SessionEvent } from './page/session.ts';
import { showing, type Event as ShowingEvent, type State as ShowingState } from './page/showing.ts';
import type { Answer, Command, GapKind, ItemId, List, Phase, PropertyId, Question, Row, Thing, View, Zone } from './contract.ts';
import { Page, type Address } from './page.svelte.ts';
import { emptyView } from './view.ts';
import { questionCard, type Effect as CardEffect, type Event as CardEvent, type State as CardState } from './ui/question.ts';
import { work, type Event as WorkEvent } from './ui/work.ts';

const thing = (id: ItemId, label: string): Thing => ({ id, label, description: '' });
const row = (id: ItemId, zone: Zone): Row => ({ ...thing(id, `label of ${id}`), chance: 0.5, zone, cells: [] });
const viewOf = (rows: ReadonlyArray<Row>, more: Readonly<Partial<View>> = {}): View => ({ ...emptyView, status: { phase: 'asking', note: '' }, table: { ...emptyView.table, rows }, ...more });
/** The item at `at`; a test that reaches for a missing one fails there. */
const nth = <A>(items: ReadonlyArray<A>, at: number): A => Option.getOrThrowWith(Arr.get(items, at), () => new Error(`nothing at ${at}`));

const itemIdSchema = (maximum: number) => Schema.Literals(Arr.makeBy(maximum, (index): ItemId => `Q${index + 1}`));
const propertyIdSchema = Schema.Literals(Arr.makeBy(99, (index): PropertyId => `P${index + 1}`));
const answerSchema = Schema.Literals(['yes', 'no', 'unsure'] satisfies ReadonlyArray<Answer>);
const zoneSchema = Schema.Literals(['yours', 'sure', 'doubt', 'out'] satisfies ReadonlyArray<Zone>);
const phaseSchema = Schema.Literals(['empty', 'naming', 'reading', 'asking', 'guessed', 'nothing', 'error'] satisfies ReadonlyArray<Phase>);
const gapKindSchema = Schema.Literals(['looks', 'categories', 'ancestors', 'counts', 'rules', 'members', 'facts', 'fame'] satisfies ReadonlyArray<GapKind>);
const partialSchema = Schema.Union([Schema.Undefined, Schema.Literals(['list', 'membership'])]);

describe('a running machine', () => {
	type Event = 'first' | 'second';
	const noted: Machine<ReadonlyArray<string>, Event, 'reply' | 'note'> = {
		initial: [],
		step: (state, event) => [[...state, event], event === 'first' ? ['reply', 'note'] : []]
	};

	it('finishes one event, effects and all, before it takes the next', () => {
		const order: Array<string> = [];
		const running = actor(noted, (effect, send) => {
			order.push(`${effect} after ${Arr.join(running.state(), ' ')}`);
			Match.exhaustive(Match.value(effect).pipe(
				Match.when('reply', () => {
					send('second');
				}),
				Match.when('note', () => {})
			));
		});
		running.send('first');
		expect(order).toEqual(['reply after first', 'note after first']);
		expect(running.state()).toEqual(['first', 'second']);
	});
	it('reaches the state its events fold to, and reports a state only when it is a new one', () => {
		const steady: Machine<number, number, never> = { initial: 0, step: (state, by) => [state + by, []] };
		const seen: Array<number> = [];
		const running = actor(steady, () => {}, (state) => {
			seen.push(state);
		});
		const events = [2, 0, 0, 3];
		Arr.forEach(events, (event) => {
			running.send(event);
		});
		expect(running.state()).toBe(replay(steady, events));
		expect(seen).toEqual([2, 5]);
	});
	it('still runs after an effect throws', () => {
		const running = actor(noted, (effect) => {
			Match.exhaustive(Match.value(effect).pipe(
				Match.when('reply', () => {}),
				Match.when('note', () => {
					throw new Error('refused');
				})
			));
		});
		expect(() => {
			running.send('first');
		}).toThrow('refused');
		running.send('second');
		expect(running.state()).toEqual(['first', 'second']);
	});
});

describe('the machines', () => {
	const pureEffectModules: ReadonlyArray<string> = [
		'effect/Array',
		'effect/Function',
		'effect/Match',
		'effect/Number',
		'effect/Option',
		'effect/Order',
		'effect/Predicate',
		'effect/Record',
		'effect/Result',
		'effect/String'
	];
	const pureLocalModules: ReadonlyArray<string> = ['machine.ts', 'contract.ts', 'commands.ts', 'view.ts'];
	const pure = (specifier: string) =>
		Arr.contains(pureEffectModules, specifier) ||
		(/^(?:\.\.?\/|#lib\/)/u.test(specifier) && Arr.contains(pureLocalModules, Arr.lastNonEmpty(Str.split(specifier, '/'))));
	/** Every module a source file imports, statically or dynamically. */
	const importsIn = (source: string) => Arr.getSomes(Arr.map(
		Arr.fromIterable(Str.matchAll(/\b(?:from\s+|import\s*(?:\(\s*)?)["']([^"']+)["']/gu)(source)),
		(match) => Arr.get(match, 1)
	));

	it('allow only Effect’s pure data and matching modules and the local machine contract modules', () => {
		const allowed = [...pureEffectModules, './machine.ts', '../contract.ts', '#lib/commands.ts', '#lib/view.ts'];
		const rejected = [
			'effect',
			'effect/Effect',
			'effect/Fiber',
			'effect/http',
			'effect/FileSystem',
			'effect/Clock',
			'effect/Deferred',
			'effect/Match/index',
			'effect/view.ts',
			'other/Match',
			'./other.ts'
		];
		expect(Arr.filter(allowed, (path) => pure(path))).toEqual(allowed);
		expect(Arr.filter(rejected, (path) => pure(path))).toEqual([]);
	});

	it.effect('know no other machine, and nothing that performs an effect', () => Effect.gen(function*() {
		const fs = yield* FileSystem.FileSystem;
		const lib = import.meta.dirname;
		const files = yield* fs.readDirectory(lib, { recursive: true });
		const sources = Arr.filter(files, (file) => /(?<!\.svelte|\.test)\.ts$/u.test(file));
		const read = yield* Effect.forEach(sources, (file) => Effect.map(fs.readFileString(`${lib}/${file}`), (source) => ({ file, from: importsIn(source) })), { concurrency: 'unbounded' });
		const imports = Arr.filter(read, ({ from }) => Arr.some(from, (module) => Str.endsWith(module, '/machine.ts')));
		expect(Arr.map(imports, ({ file }) => file)).toEqual(expect.arrayContaining(['page/session.ts', 'ui/combobox.ts']));
		expect(Arr.flatMap(imports, ({ file, from }) => Arr.map(Arr.filter(from, (module) => !pure(module)), (module) => `${file} imports ${module}`))).toEqual([]);
	}).pipe(Effect.provide(BunFileSystem.layer)));
});

describe('the session', () => {
	const play = (events: ReadonlyArray<SessionEvent>, from = session.initial) => Arr.reduce(events, from, (state, event) => session.step(state, event)[0]);
	const named: Array<SessionEvent> = [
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
		expect(Rec.get(play(named).labels, 'Q1')).toEqual(Option.some('Io'));
		expect(Rec.get(play([{ _tag: 'named', thing: thing('Q3', '(500) Days'), cells: [] }]).labels, 'Q3')).toEqual(Option.some('(500) Days'));
		expect(Rec.get(play([{ _tag: 'named', thing: thing('Q4', '(parenthesis)'), cells: [] }]).labels, 'Q4')).toEqual(Option.some('(parenthesis)'));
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

	const sessionItemIdSchema = itemIdSchema(99);
	const listKeySchema = Schema.Literals(Arr.makeBy(9, (index) => `list-${index + 1}`));
	const labelTextSchema = Schema.Literals(['Io', 'Io (moon)', 'Europa', '(500) Days', '1610', 'Film: 1979', 'Galileo']);
	const detailTextSchema = Schema.Literals(['', '  ', '1610', ' Galileo ', '1979: sci-fi']);
	const cellTextSchema = Schema.Literals(['1610', '1979', 'moon', 'a:b']);
	const cellsSchema = Schema.Array(cellTextSchema).check(Schema.isMaxLength(3));
	const sessionThingSchema = Schema.Struct({ id: sessionItemIdSchema, label: labelTextSchema, description: Schema.Literal('') });
	const subjectKeySchema = Schema.Union([sessionItemIdSchema, listKeySchema]);
	const labelEntriesSchema = Schema.Array(Schema.Tuple([subjectKeySchema, labelTextSchema])).check(Schema.isMaxLength(6));
	const namedEntrySchema = Schema.Struct({ thing: sessionThingSchema, cells: cellsSchema });

	const commandSchema = Schema.Union([
		Schema.TaggedStruct('name', { id: sessionItemIdSchema }),
		Schema.TaggedStruct('name', {
			id: sessionItemIdSchema,
			cells: Schema.Array(cellTextSchema).check(Schema.isBetweenLength(1, 3))
		}),
		Schema.TaggedStruct('unname', { id: sessionItemIdSchema }),
		Schema.TaggedStruct('answer', { thing: sessionItemIdSchema, value: answerSchema }),
		Schema.TaggedStruct('rule', { list: listKeySchema, value: answerSchema }),
		Schema.TaggedStruct('pick', { list: listKeySchema }),
		Schema.TaggedStruct('missing', { id: sessionItemIdSchema }),
		Schema.TaggedStruct('drop', { id: sessionItemIdSchema }),
		Schema.TaggedStruct('column', { property: propertyIdSchema }),
		Schema.TaggedStruct('uncolumn', { property: propertyIdSchema })
	]);
	const commandsSchema = Schema.Array(commandSchema).check(Schema.isMaxLength(30));

	const sessionEventSpecSchema = Schema.Union([
		Schema.TaggedStruct('opened', {
			commands: Schema.Array(commandSchema).check(Schema.isMaxLength(6)),
			labels: labelEntriesSchema
		}),
		Schema.TaggedStruct('unreadable', {}),
		Schema.TaggedStruct('named', { thing: sessionThingSchema, cells: cellsSchema }),
		Schema.TaggedStruct('began', { things: Schema.Array(namedEntrySchema).check(Schema.isMaxLength(4)) }),
		Schema.TaggedStruct('did', {
			command: commandSchema,
			label: Schema.Union([Schema.Undefined, labelTextSchema])
		}),
		Schema.TaggedStruct('confirmed', { id: sessionItemIdSchema, label: labelTextSchema }),
		Schema.TaggedStruct('detailed', { id: sessionItemIdSchema, text: detailTextSchema }),
		Schema.TaggedStruct('undropped', { id: sessionItemIdSchema }),
		Schema.TaggedStruct('revised', {
			at: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 12 })),
			value: Schema.NullOr(answerSchema)
		}),
		Schema.TaggedStruct('restarted', {}),
		Schema.TaggedStruct('restored', {}),
		Schema.TaggedStruct('learned', {
			labels: labelEntriesSchema,
			things: Schema.Array(sessionThingSchema).check(Schema.isMaxLength(3))
		})
	]);
	const sessionEventsSchema = Schema.Array(sessionEventSpecSchema).check(Schema.isMaxLength(25));

	const toSessionEvent = (spec: typeof sessionEventSpecSchema.Type): SessionEvent =>
		Match.value(spec).pipe(
			Match.withReturnType<SessionEvent>(),
			Match.tag('opened', (opened) => ({ _tag: 'opened', commands: opened.commands, labels: Rec.fromEntries(opened.labels) })),
			Match.tag('learned', (learned) => ({ _tag: 'learned', labels: Rec.fromEntries(learned.labels), things: learned.things })),
			Match.tag('unreadable', 'named', 'began', 'did', 'confirmed', 'detailed', 'undropped', 'revised', 'restarted', 'restored', (event) => event),
			Match.exhaustive
		);

	const assertFoldInvariants = (commands: ReadonlyArray<Command>) => {
		const folded = fold(commands);
		expect(new Set(folded.named).size).toBe(folded.named.length);
		expect(new Set(folded.columns).size).toBe(folded.columns.length);
		for (const id of folded.named) {
			expect(folded.evidence.answers.has(id)).toBe(false);
		}
		for (const cells of folded.cellsOf.values()) {
			expect(cells.length).toBeGreaterThan(0);
		}
		return folded;
	};

	it.prop(
		'restores exact commands and labels when restarted is immediately followed by restored',
		{ specs: sessionEventsSchema },
		({ specs }) => {
			const before = play(Arr.map(specs, (spec) => toSessionEvent(spec)));
			const beforeFolded = assertFoldInvariants(before.commands);
			const [cleared, clearEffects] = session.step(before, { _tag: 'restarted' });
			expect(cleared.commands).toEqual([]);
			expect(cleared.labels).toEqual({});
			expect(clearEffects).toEqual([{ _tag: 'changed', commands: [], labels: {} }]);
			const [restored, restoreEffects] = session.step(cleared, { _tag: 'restored' });
			expect(restored.commands).toEqual(before.commands);
			expect(restored.labels).toEqual(before.labels);
			expect(restored.restarted).toBeNull();
			const expectedSubjects = new Set(Arr.getSomes(Arr.map(before.commands, (command) => Option.fromNullishOr(subjectOf(command)))));
			const expectedLabels = Rec.filter(before.labels, (_, key) => expectedSubjects.has(key));
			expect(restoreEffects).toEqual([{ _tag: 'changed', commands: before.commands, labels: expectedLabels }]);
			expect(fold(restored.commands)).toEqual(beforeFolded);
		}
	);

	it.prop(
		'emits changed effects whose label keys are all subjects of changed.commands',
		{ specs: sessionEventsSchema },
		({ specs }) => {
			let state = session.initial;
			for (const spec of specs) {
				const [next, effects] = session.step(state, toSessionEvent(spec));
				for (const effect of effects) {
					const subjects = new Set(Arr.getSomes(Arr.map(effect.commands, (command) => Option.fromNullishOr(subjectOf(command)))));
					for (const key of Rec.keys(effect.labels)) {
						expect(subjects.has(key)).toBe(true);
					}
				}
				state = next;
			}
		}
	);

	it.prop(
		'round-trips valid commands and labels through session, address encoding, and fold without throwing',
		{ commands: commandsSchema, labelEntries: labelEntriesSchema },
		({ commands, labelEntries }) => {
			const labels = Rec.fromEntries(labelEntries);
			let state = session.step(session.initial, { _tag: 'opened', commands: [], labels })[0];
			let lastChanged: Readonly<{ readonly commands: ReadonlyArray<Command>; readonly labels: Readonly<Record<string, string>> }> = {
				commands: [],
				labels: {}
			};
			for (const command of commands) {
				const [next, effects] = session.step(state, { _tag: 'did', command });
				state = next;
				const changed = Arr.last(effects);
				if (Option.isSome(changed)) {
					lastChanged = { commands: changed.value.commands, labels: changed.value.labels };
				}
			}
			expect(state.commands).toEqual(commands);
			const folded = assertFoldInvariants(state.commands);
			const decoded = decodeSession(encodeSession(lastChanged));
			expect(Result.isSuccess(decoded)).toBe(true);
			if (Result.isSuccess(decoded)) {
				expect(decoded.success).toEqual(lastChanged);
				expect(fold(decoded.success.commands)).toEqual(folded);
			}
		}
	);
});

describe('the showing', () => {
	const machine = showing<string>();
	const play = (events: ReadonlyArray<ShowingEvent<string>>, from = machine.initial) => Arr.reduce(events, from, (state, event) => machine.step(state, event)[0]);
	const asked: ShowingEvent<string> = { _tag: 'asked', ask: 'q' };
	const first = viewOf([row('Q1', 'sure'), row('Q2', 'doubt'), row('Q3', 'doubt')]);
	const shown = play([asked, { _tag: 'viewed', view: first, done: true }]);
	const marked = (entry: Readonly<ReturnType<typeof machine.step>[0]['rows'][number]>) => `${entry.id}${entry.leaving ? ' leaving' : ''}`;
	const sure = (count: number) => viewOf(Arr.makeBy(8, (at) => row(`Q${at + 1}`, at < count ? 'sure' : 'doubt')));

	it('publishes running before ask and drains inline replies in order after ask returns', () => {
		const reading = viewOf([], { status: { phase: 'reading', note: 'Reading.' } });
		const trace: Array<string> = [];
		/** The views the effects saw: on screen after ask returned, and before and on screen when showed ran. */
		const seen: Array<View> = [];
		const live = new Live(machine, (effect, send) => {
			trace.push(`${effect._tag}:${live.state.work._tag}:${live.state.beat}`);
			Match.exhaustive(Match.value(effect).pipe(
				Match.tag('ask', () => {
					send({ _tag: 'viewed', done: false, view: reading });
					send({ _tag: 'viewed', done: true, view: emptyView });
					seen.push(live.state.view);
					trace.push(`return:${live.state.work._tag}:${live.state.beat}`);
				}),
				Match.tag('showed', ({ before }) => {
					seen.push(before, live.state.view);
				}),
				Match.tag('cancel', () => {})
			));
		});
		live.send(asked);
		const final = live.state;
		live.send({ _tag: 'viewed', done: true, view: first });
		expect(live.state).toBe(final);
		expect(trace).toEqual(['ask:running:0', 'return:running:0', 'showed:idle:1']);
		expect(seen).toHaveLength(3);
		expect(nth(seen, 0)).toBe(emptyView);
		expect(nth(seen, 1)).toBe(reading);
		expect(nth(seen, 2)).toBe(emptyView);
	});
	it('finishes cancel and showed before a nested ask while another instance runs immediately', () => {
		const trace: Array<string> = [];
		const peer = new Live(machine, () => {
			trace.push('peer');
		});
		const live = new Live(machine, (effect, send) => {
			trace.push(`${effect._tag}:${live.state.work._tag}:${live.state.beat}`);
			Match.exhaustive(Match.value(effect).pipe(
				Match.tag('ask', 'showed', () => {}),
				Match.tag('cancel', () => {
					send(asked);
					peer.send(asked);
					trace.push(`back:${live.state.work._tag}`);
				})
			));
		});
		live.send(asked);
		live.send({ _tag: 'cleared' });
		expect(trace).toEqual(['ask:running:0', 'cancel:idle:1', 'peer', 'back:idle', 'showed:idle:1', 'ask:running:1']);
	});
	it('keeps the cleared state and drops the queued freeze and remaining effects when cancel throws', () => {
		const trace: Array<string> = [];
		const live = new Live(machine, (effect, send) => {
			trace.push(effect._tag);
			Match.exhaustive(Match.value(effect).pipe(
				Match.tag('ask', 'showed', () => {}),
				Match.tag('cancel', () => {
					send({ _tag: 'froze', view: first });
					throw new Error('refused');
				})
			));
		});
		live.send(asked);
		expect(() => {
			live.send({ _tag: 'cleared' });
		}).toThrow('refused');
		expect(live.state.work._tag).toBe('idle');
		live.send(asked);
		expect([live.state.beat, live.state.work._tag, trace]).toEqual([1, 'running', ['ask', 'cancel', 'ask']]);
	});
	it.effect('publishes distinct equivalent states even without a mounted reader', () => Effect.gen(function*() {
		vi.useFakeTimers();
		const live = new Live(machine, () => {});
		live.send(asked);
		const before = live.state;
		live.send(asked);
		const after = live.state;
		expect(after).toEqual(before);
		expect(after).not.toBe(before);
		yield* Effect.promise(() => vi.runAllTimersAsync());
		expect(live.state).toBe(after);
	}).pipe(Effect.ensuring(Effect.sync(() => {
		vi.useRealTimers();
	}))));
	it('shows a whole View, and says what it showed and what was there before', () => {
		const next = viewOf([row('Q1', 'sure'), row('Q2', 'sure')]);
		const [state, effects] = machine.step(play([asked], shown), { _tag: 'viewed', view: next, done: true });
		expect(effects).toEqual([{ _tag: 'showed', view: next, before: first }]);
		expect([state.view, state.beat, state.work]).toEqual([next, 2, { _tag: 'idle' }]);
		expect(Arr.map(state.rows, (entry) => marked(entry))).toEqual(['Q1', 'Q2', 'Q3 leaving']);
		expect(Arr.map(play([{ _tag: 'swept' }], state).rows, (entry) => entry.id)).toEqual(['Q1', 'Q2']);
	});
	it('marks the rows a View made sure, unless there was no table before or they are too many to tell apart', () => {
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
	it('ignores non-reading intermediate views so a 0-row table never flashes before completion', () => {
		const reading = viewOf([], { status: { phase: 'reading', note: 'Reading.' } });
		const bare = play([asked]);
		expect(machine.step(bare, { _tag: 'viewed', view: first, done: false })).toEqual([bare, []]);
		const duringRead = play([asked, { _tag: 'viewed', view: reading, done: false }]);
		const afterIntermediate = play([{ _tag: 'viewed', view: first, done: false }], duringRead);
		expect([afterIntermediate.view, afterIntermediate.rows, afterIntermediate.beat, afterIntermediate.work]).toEqual([
			reading,
			[],
			0,
			{ _tag: 'running', progress: null }
		]);
		const settled = play([{ _tag: 'viewed', view: first, done: true }], afterIntermediate);
		expect([settled.view, settled.rows.length, settled.beat, settled.work]).toEqual([first, 3, 1, { _tag: 'idle' }]);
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

	const showingRowSpecSchema = Schema.Struct({ id: itemIdSchema(8), zone: zoneSchema });
	const showingViewSpecSchema = Schema.Struct({
		phase: phaseSchema,
		partial: partialSchema,
		hasGaps: Schema.Boolean,
		gaps: Schema.Array(gapKindSchema).check(Schema.isMaxLength(4)),
		guess: Schema.NullOr(Schema.Literals(['moons', 'planets', 'films'])),
		hasQuestion: Schema.Boolean,
		hasChange: Schema.Boolean,
		rows: Schema.Array(showingRowSpecSchema).check(Schema.isMaxLength(6))
	});
	const showingEventSpecSchema = Schema.Union([
		Schema.TaggedStruct('asked', { ask: Schema.Literals(['q1', 'q2']), replace: Schema.Boolean }),
		Schema.TaggedStruct('cleared', {}),
		Schema.TaggedStruct('viewed', { view: showingViewSpecSchema, done: Schema.Boolean }),
		Schema.TaggedStruct('repaired', { view: showingViewSpecSchema }),
		Schema.TaggedStruct('failed', { message: Schema.Literals(['timeout', 'offline']) }),
		Schema.TaggedStruct('froze', { view: showingViewSpecSchema }),
		Schema.TaggedStruct('swept', {})
	]);
	const showingEventsSchema = Schema.Array(showingEventSpecSchema).check(Schema.isMaxLength(25));

	const uniqueRows = (rows: ReadonlyArray<Row>): Array<Row> =>
		Arr.fromIterable(new Map(Arr.map(rows, (entry) => [entry.id, entry] as const)).values());
	const toShowingView = (spec: typeof showingViewSpecSchema.Type): View =>
		viewOf(uniqueRows(Arr.map(spec.rows, ({ id, zone }) => row(id, zone))), {
			status: {
				phase: spec.phase,
				note: '',
				...(spec.partial === undefined ? {} : { partial: spec.partial }),
				...(spec.hasGaps ? { gaps: spec.gaps } : {})
			},
			guess: spec.guess,
			question: spec.hasQuestion ? { _tag: 'closing', list: spec.guess ?? 'moons', text: 'Is this your whole list?' } : null,
			change: spec.hasChange ? { text: 'updated', joined: [], left: [] } : null
		});
	const toShowingEvent = (spec: typeof showingEventSpecSchema.Type): ShowingEvent<string> =>
		Match.value(spec).pipe(
			Match.withReturnType<ShowingEvent<string>>(),
			Match.tag('viewed', ({ view, done }) => ({ _tag: 'viewed', view: toShowingView(view), done })),
			Match.tag('repaired', ({ view }) => ({ _tag: 'repaired', view: toShowingView(view) })),
			Match.tag('froze', ({ view }) => ({ _tag: 'froze', view: toShowingView(view) })),
			Match.tag('asked', 'cleared', 'failed', 'swept', (event) => event),
			Match.exhaustive
		);

	it.prop('keeps beat monotonically non-decreasing across any event sequence', { specs: showingEventsSchema }, ({ specs }) => {
		let state = machine.initial;
		for (const spec of specs) {
			const [next] = machine.step(state, toShowingEvent(spec));
			expect(next.beat).toBeGreaterThanOrEqual(state.beat);
			state = next;
		}
	});

	it.prop(
		'leaves state unchanged and emits no effects on viewed while idle or frozen',
		{ specs: showingEventsSchema, viewSpec: showingViewSpecSchema, done: Schema.Boolean },
		({ specs, viewSpec, done }) => {
			let state = machine.initial;
			for (const spec of specs) {
				const event = toShowingEvent(spec);
				if (event._tag === 'viewed' && (state.work._tag === 'idle' || state.work._tag === 'frozen')) {
					const [next, effects] = machine.step(state, event);
					expect(next).toBe(state);
					expect(effects).toEqual([]);
				}
				state = machine.step(state, event)[0];
			}
			if (state.work._tag === 'idle' || state.work._tag === 'frozen') {
				const [next, effects] = machine.step(state, { _tag: 'viewed', view: toShowingView(viewSpec), done });
				expect(next).toBe(state);
				expect(effects).toEqual([]);
			}
		}
	);

	it.prop(
		'never applies repaired over an open question, non-idle work, or an error view',
		{ specs: showingEventsSchema, repairSpec: showingViewSpecSchema },
		({ specs, repairSpec }) => {
			const checkRepair = (current: ShowingState, candidate: View) => {
				const blocked =
					current.view.question !== null ||
					current.work._tag !== 'idle' ||
					candidate.status.phase === 'error';
				const [next, effects] = machine.step(current, { _tag: 'repaired', view: candidate });
				if (blocked) {
					expect(next).toBe(current);
					expect(effects).toEqual([]);
					expect(next.view.question).toBe(current.view.question);
				}
			};
			let state = machine.initial;
			for (const spec of specs) {
				const event = toShowingEvent(spec);
				if (event._tag === 'repaired') checkRepair(state, event.view);
				state = machine.step(state, event)[0];
			}
			const repairView = toShowingView(repairSpec);
			checkRepair(state, repairView);
			checkRepair(state, { ...repairView, status: { ...repairView.status, phase: 'error' } });
			checkRepair(state, { ...repairView, status: { phase: 'asking', note: '' } });
		}
	);

	it.prop('removes all leaving rows on swept and never drops a non-leaving row', { specs: showingEventsSchema }, ({ specs }) => {
		const checkSweep = (current: ShowingState) => {
			const expected = Arr.filter(current.rows, (entry) => !entry.leaving);
			const [next, effects] = machine.step(current, { _tag: 'swept' });
			expect(effects).toEqual([]);
			expect(Arr.some(next.rows, (entry) => entry.leaving)).toBe(false);
			expect(next.rows).toEqual(expected);
		};
		let state = machine.initial;
		for (const spec of specs) {
			checkSweep(state);
			state = machine.step(state, toShowingEvent(spec))[0];
		}
		checkSweep(state);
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
	it('resets to away when the active preview fails, and ignores stale failures', () => {
		const [askingA] = machine.step(machine.initial, { _tag: 'pointed', list: 'a', size: 3, ask: 'ask a' });
		const [askingB] = machine.step(askingA, { _tag: 'pointed', list: 'b', size: 5, ask: 'ask b' });
		expect(machine.step(askingB, { _tag: 'failed', list: 'a' })).toEqual([askingB, []]);
		expect(machine.step(askingB, { _tag: 'failed', list: 'b' })).toEqual([{ _tag: 'away' }, []]);
		expect(machine.step(machine.initial, { _tag: 'failed', list: 'a' })).toEqual([machine.initial, []]);
	});

	const peekListSchema = Schema.Literals(['a', 'b', 'c', 'd']);
	const peekSizeSchema = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 50 }));
	const peekAskSchema = Schema.Literals(['ask-1', 'ask-2', 'ask-3']);
	const peekIdsSchema = Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }))).check(Schema.isMaxLength(5));
	const peekEventSpecSchema = Schema.Union([
		Schema.TaggedStruct('pointed', { list: peekListSchema, size: peekSizeSchema, ask: peekAskSchema }),
		Schema.TaggedStruct('previewed', { list: peekListSchema, ids: peekIdsSchema }),
		Schema.TaggedStruct('failed', { list: peekListSchema }),
		Schema.TaggedStruct('left', {})
	]);
	const peekEventsSchema = Schema.Array(peekEventSpecSchema).check(Schema.isMaxLength(25));

	const toPeekEvent = (spec: typeof peekEventSpecSchema.Type): PeekEvent<string, number, string> =>
		Match.value(spec).pipe(
			Match.withReturnType<PeekEvent<string, number, string>>(),
			Match.tag('previewed', ({ list, ids }) => ({ _tag: 'previewed', list, ids: new Set(ids) })),
			Match.tag('pointed', 'failed', 'left', (event) => event),
			Match.exhaustive
		);

	it.prop('always lands in away on left from any reachable state', { specs: peekEventsSchema }, ({ specs }) => {
		const state = Arr.reduce(specs, machine.initial, (current, spec) => machine.step(current, toPeekEvent(spec))[0]);
		const [after, effects] = machine.step(state, { _tag: 'left' });
		expect(after).toEqual({ _tag: 'away' });
		expect(effects).toEqual(state._tag === 'away' ? [] : [{ _tag: 'cancel' }]);
	});

	it.prop(
		'treats previewed for any list other than the currently asking list as a no-op',
		{ specs: peekEventsSchema, list: peekListSchema, ids: peekIdsSchema },
		({ specs, list, ids }) => {
			const checkPreview = (current: Readonly<PeekState<string, number>>, target: string, nextIds: ReadonlySet<number>) => {
				const [after, effects] = machine.step(current, { _tag: 'previewed', list: target, ids: nextIds });
				expect(effects).toEqual([]);
				if (current._tag !== 'asking' || current.list !== target) {
					expect(after).toBe(current);
				} else {
					expect(after).toEqual({ _tag: 'shown', list: current.list, size: current.size, ids: nextIds });
				}
			};
			let state = machine.initial;
			for (const spec of specs) {
				const event = toPeekEvent(spec);
				if (event._tag === 'previewed') checkPreview(state, event.list, event.ids);
				state = machine.step(state, event)[0];
			}
			checkPreview(state, list, new Set(ids));
		}
	);

	it.prop(
		'always emits cancel then ask for the new list and enters asking on pointed',
		{ specs: peekEventsSchema, list: peekListSchema, size: peekSizeSchema, ask: peekAskSchema },
		({ specs, list, size, ask }) => {
			const state = Arr.reduce(specs, machine.initial, (current, spec) => machine.step(current, toPeekEvent(spec))[0]);
			const [after, effects] = machine.step(state, { _tag: 'pointed', list, size, ask });
			expect(after).toEqual({ _tag: 'asking', list, size });
			expect(effects).toEqual([{ _tag: 'cancel' }, { _tag: 'ask', list, ask }]);
		}
	);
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
	type Run = { commands: ReadonlyArray<Command>; view: (view: View, done: boolean) => void; error: (message: string) => void; retry: boolean | undefined };
	/** A wait the page asked the connection for: its length, and what to call when it is over. */
	type Wait = { ms: number; resume: () => void };
	function world(fragment = '') {
		const runs: Array<Run> = [];
		const previews: Array<{ commands: ReadonlyArray<Command>; view: (view: View) => void; failed: (() => void) | undefined }> = [];
		const waits: Array<Wait> = [];
		const log: Array<string> = [];
		const connection: PageConnection = {
			session: (commands, view, error, retry) => void runs.push({ commands, view, error, retry }),
			after: (delay, resume) => void waits.push({ ms: Duration.toMillis(delay), resume }),
			preview: (commands, view, failed) => void (previews.push({ commands, view, failed }), log.push('preview')),
			cancel: (kind) => void log.push(`cancel ${kind}`),
			search: () => {},
			close: () => void log.push('close')
		};
		const written: Array<string> = [];
		const address: Address = { read: () => fragment, write: (next) => void written.push(next), href: () => `https://example.org/#${Option.getOrElse(Arr.last(written), () => fragment)}` };
		let connected = 0;
		const page = new Page(() => (connected++, connection), address);
		return { page, runs, previews, waits, log, written, connected: () => connected };
	}
	const io = thing('Q1', 'Io (moon)');
	const moons: List = { key: 'moons', title: 'Moons of Jupiter', size: 95, loaded: 95, chance: 0.7, inside: [] };
	const lists: Array<List> = [moons, { key: 'galilean', title: 'Galilean moons', size: 4, loaded: 4, chance: 0.3, inside: [] }];
	const asking = viewOf([row('Q1', 'yours'), row('Q2', 'doubt')], {
		named: [thing('Q1', 'Io')],
		lists,
		guess: 'moons',
		question: { _tag: 'closing', list: 'moons', text: 'Is this your whole list?' }
	});

	it('stays pending through an inline retry failure and leaves its one-second wait to the connection, which stop closes', () => {
		const trace: Array<string> = [];
		let waited: () => void = () => {};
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
		nth(runs, 0).view({ ...asking, status: { ...asking.status, partial: 'list', gaps: ['categories'] } }, true);
		expect([runs.length, Arr.map(waits, (wait) => wait.ms)]).toEqual([1, [1000]]);
		nth(waits, 0).resume();
		expect(Arr.map(runs, (run) => run.retry)).toEqual([false, true]);
		nth(runs, 1).view(asking, true);
		expect([page.view.question, page.view.status.partial, page.recovered]).toEqual([asking.question, 'list', false]);
		expect(waits.length).toBe(1);
	});
	it('withdraws the gas giants result as soon as Earth joins Jupiter and Saturn', () => {
		const { page, runs } = world();
		const pair = [thing('Q319', 'Jupiter'), thing('Q193', 'Saturn')];
		const earth = thing('Q2', 'Earth');
		const three = [...pair, earth];
		page.begin(Arr.map(pair, (named) => ({ thing: named, cells: [] })));
		nth(runs, 0).view(viewOf(Arr.map(pair, ({ id }) => row(id, 'yours')), {
			named: pair, shared: [{ label: 'are gas giants', count: 2 }], guess: 'giants',
			lists: [{ ...moons, key: 'giants', title: 'Gas giants' }], question: asking.question
		}), true);
		expect(page.guess?.title).toBe('Gas giants');
		page.name(earth, []);
		const pending = () => {
			expect(page.named).toEqual(three);
			expect([page.pending, page.status.phase]).toEqual([true, 'reading']);
			expect([page.guess, page.view.shared, page.view.question, page.rows]).toEqual([undefined, [], null, []]);
		};
		pending();
		nth(runs, 1).view(viewOf([], { named: three, status: { phase: 'reading', note: 'Checking' } }), false);
		pending();
		nth(runs, 1).view(viewOf(Arr.map(three, ({ id }) => row(id, 'yours')), {
			named: three, lists: [{ ...moons, key: 'planets', title: 'Planets', size: 8 }], guess: 'planets'
		}), true);
		expect([page.pending, page.guess?.size, page.rows.length]).toEqual([false, 8, 3]);
	});
	it('writes each change to the address, asks the engine, and shows the View that comes back', () => {
		const { page, runs, written } = world();
		page.name(io, ['1610']);
		expect(Arr.map(written, (fragment) => decodeSession(fragment))).toEqual([Result.succeed({ commands: [{ _tag: 'name', id: 'Q1', cells: ['1610'] }], labels: { Q1: 'Io' } })]);
		expect(Arr.map(runs, (run) => run.commands)).toEqual([page.commands]);
		expect([page.pending, Arr.map(page.named, (named) => named.label), page.beat]).toEqual([true, ['Io'], 0]);
		nth(runs, 0).view(asking, true);
		expect([page.pending, page.view, page.beat, page.guess?.title]).toEqual([false, asking, 1, 'Moons of Jupiter']);
		expect(page.labels).toMatchObject({ Q2: 'label of Q2', moons: 'Moons of Jupiter' });
		expect(written).toHaveLength(1);
	});
	it('answers the open question, labels the answer for the line of past answers, and takes no answer while it waits', () => {
		const { page, runs } = world();
		page.name(io, []);
		page.answer(page.view.question, 'yes');
		expect(runs).toHaveLength(1);
		nth(runs, 0).view(asking, true);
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
		nth(runs, 0).view(asking, true);
		expect([page.view, page.rows, page.commands, page.pending]).toEqual([emptyView, [], [], false]);
		expect(decodeSession(nth(written, written.length - 1))).toEqual(Result.succeed({ commands: [], labels: {} }));
		page.undoRestart();
		expect(nth(runs, runs.length - 1).commands).toEqual([{ _tag: 'name', id: 'Q1' }]);
		expect(page.restarted).toBeNull();
	});
	it('previews the list a person points at, and drops the preview when the session changes', () => {
		const { page, runs, previews, log } = world();
		page.name(io, []);
		nth(runs, 0).view(asking, true);
		page.peek('moons');
		expect(previews).toEqual([]);
		page.peek('galilean');
		expect(nth(previews, 0).commands).toEqual([...page.commands, { _tag: 'rule', list: 'galilean', value: 'yes' }]);
		expect(page.preview).toBeNull();
		nth(previews, 0).view(viewOf([row('Q1', 'yours'), row('Q7', 'sure')]));
		expect(page.preview).toMatchObject({ list: 'galilean', size: 4, ids: new Set(['Q1', 'Q7']) });
		log.length = 0;
		page.lean('galilean');
		expect([page.preview, log]).toEqual([null, ['cancel preview']]);
		expect(page.past.at(-1)?.label).toBe('Galilean moons');
	});
	it('resets peek to away when preview fails or returns an error view', () => {
		const { page, runs, previews, log } = world();
		page.name(io, []);
		nth(runs, 0).view(asking, true);
		page.peek('galilean');
		log.length = 0;
		nth(previews, 0).failed?.();
		expect(page.preview).toBeNull();
		page.peek(null);
		expect(log).toEqual([]);
		page.peek('galilean');
		log.length = 0;
		nth(previews, 1).view(viewOf([], { status: { phase: 'error', note: 'Failed' } }));
		expect(page.preview).toBeNull();
		page.peek(null);
		expect(log).toEqual([]);
	});
	it('fails promptly instead of hanging when its engine connection is closed, and reconnects when a fresh connection is available', () => {
		const closedHandle: PageConnection = {
			session: (_commands, _view, error) => { error('The engine connection is closed.'); },
			after: () => {},
			preview: (_commands, _view, failed) => { failed?.(); },
			cancel: () => {},
			search: (_text, _named, _items, error) => { error('The engine connection is closed.'); },
			close: () => {},
			closed: () => true
		};
		const deadPage = new Page(() => closedHandle, { read: () => '', write() {}, href: () => '' });
		deadPage.name(io, []);
		expect([deadPage.pending, deadPage.view.status.phase]).toEqual([false, 'error']);

		let firstClosed = false;
		let connections = 0;
		const freshRuns: Array<Run> = [];
		const firstHandle: PageConnection = {
			session: (commands, view, error, retry) => { freshRuns.push({ commands, view, error, retry }); },
			after: () => {},
			preview: () => {},
			cancel: () => {},
			search: () => {},
			close: () => { firstClosed = true; },
			closed: () => firstClosed
		};
		const secondHandle: PageConnection = {
			session: (commands, view, error, retry) => { freshRuns.push({ commands, view, error, retry }); },
			after: () => {},
			preview: () => {},
			cancel: () => {},
			search: () => {},
			close: () => {},
			closed: () => false
		};
		const handles: ReadonlyArray<PageConnection> = [firstHandle, secondHandle];
		const healingPage = new Page(() => {
			const handle = nth(handles, connections);
			connections += 1;
			return handle;
		}, { read: () => '', write() {}, href: () => '' });
		healingPage.name(io, []);
		nth(freshRuns, 0).view(asking, true);
		firstClosed = true;
		healingPage.name(thing('Q2', 'Europa'), []);
		expect([connections, freshRuns.length, healingPage.pending]).toEqual([2, 2, true]);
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
	it('cancels pending session and preview slots when starting a scene, without connecting an unopened page', () => {
		const active = world();
		active.page.name(io, []);
		nth(active.runs, 0).view(asking, true);
		active.page.peek('galilean');
		active.log.length = 0;
		active.page.start({ _tag: 'scene', commands: [{ _tag: 'name', id: 'Q1' }], labels: {}, view: asking });
		expect([active.log, active.page.preview, active.page.pending, active.page.recovered]).toEqual([
			['cancel preview', 'cancel session'],
			null,
			false,
			false
		]);

		// When peek is already away on a connected page, scene still cancels both session and preview slots once.
		active.log.length = 0;
		active.page.start({ _tag: 'scene', commands: [{ _tag: 'name', id: 'Q1' }], labels: {}, view: asking });
		expect(active.log).toEqual(['cancel session', 'cancel preview']);
	});
	it('marks repair attempted only on completion or error, avoids repair loops, and resets on start()', () => {
		const partialAsking: View = { ...asking, status: { ...asking.status, partial: 'list', gaps: ['categories'] } };
		const { page, runs, waits } = world();

		// Interrupted repair before completion leaves repair retryable for the same named items.
		page.name(io, []);
		nth(runs, 0).view(partialAsking, true);
		expect(waits).toHaveLength(1);
		nth(waits, 0).resume();
		expect(runs).toHaveLength(2);
		page.answer(page.view.question, 'no');
		expect(runs).toHaveLength(3);
		nth(runs, 2).view(partialAsking, true);
		expect(waits).toHaveLength(2);

		// Once repair completes (even still partial), no further repair is scheduled for the same named items.
		nth(waits, 1).resume();
		expect(runs).toHaveLength(4);
		nth(runs, 3).view(partialAsking, true);
		expect(waits).toHaveLength(2);
		page.answer(page.view.question, 'no');
		nth(runs, 4).view(partialAsking, true);
		expect(waits).toHaveLength(2);

		// A fresh start() resets #repairAttempted even when named items match the current view.
		page.start({ _tag: 'session', commands: [{ _tag: 'name', id: 'Q1' }], labels: {} });
		nth(runs, 5).view(partialAsking, true);
		expect(waits).toHaveLength(3);

		// A repair error also marks #repairAttempted so subsequent answers do not loop.
		nth(waits, 2).resume();
		nth(runs, 6).error('failed');
		page.answer(page.view.question, 'no');
		nth(runs, 7).view(partialAsking, true);
		expect(waits).toHaveLength(3);

		// Partial-improvement repair on a questionless view updates the view without scheduling an infinite loop.
		const picked = world();
		const bothGaps: View = { ...asking, question: null, status: { ...asking.status, partial: 'list', gaps: ['categories', 'facts'] } };
		const oneGap: View = { ...asking, question: null, status: { ...asking.status, partial: 'list', gaps: ['categories'] } };
		picked.page.name(io, []);
		nth(picked.runs, 0).view(bothGaps, true);
		expect(picked.waits).toHaveLength(1);
		nth(picked.waits, 0).resume();
		nth(picked.runs, 1).view(oneGap, true);
		expect([picked.page.view.status.gaps, picked.waits.length]).toEqual([['categories'], 1]);
	});
});

describe('the question card', () => {
	const card = questionCard({ questionIn: 120, working: 400 });
	const asked = (text: string): Question => ({ _tag: 'closing', list: 'list', text });
	const [q1, q2, q3] = [asked('first'), asked('second'), asked('third')];
	let state: CardState;
	let effects: ReadonlyArray<CardEffect>;
	const send = (event: CardEvent) => ([state, effects] = card.step(state, event));
	const ticket = (timer: 'swap' | 'late'): number => {
		const wait = Arr.findFirst(effects, (effect): effect is Extract<CardEffect, { _tag: 'wait' }> => effect._tag === 'wait' && effect.timer === timer);
		return Option.getOrThrowWith(wait, () => new Error(`no ${timer} timer`)).ticket;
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
	const play = (...events: ReadonlyArray<WorkEvent>) => {
		let state = work.initial;
		const effects: Array<unknown> = [];
		for (const event of events) {
			const [next, out] = work.step(state, event);
			state = next;
			effects.push(...out);
		}
		return { state, effects };
	};
	const keys = (state: ReturnType<typeof play>['state']) => (state._tag === 'reading' ? Arr.map(state.log, (entry) => entry.key) : []);

	it('logs every stage it passed, also those the engine skipped over', () => {
		const { state } = play(read('start', 1000), read('loading', 1500, 40), read('testing', 2500, 40));
		expect(state).toEqual(expect.objectContaining({ _tag: 'reading', stage: 'testing', log: [
			{ key: 'start', text: 'Looked for information about Ada and Alan', ms: 500 },
			{ key: 'things', text: 'Found 2 clues to compare', ms: 500 },
			{ key: 'loading', text: 'Found 40 more entries to check', ms: 1500 }
		] }));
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
