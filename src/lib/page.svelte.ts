// The page's state is three state machines in ./page: the session, the View that is showing, and the peek at a
// list. None knows another. This file is the one place that knows them all: it turns what a person does into
// events, carries one machine's effects to another, and performs
// the effects that leave the page through the two things it is made with.

import * as Duration from 'effect/Duration';
import * as Match from 'effect/Match';
import { encodeSession, type Opening } from './address.ts';
import type { PageConnection } from './application.ts';
import { answerTo, askedIn, namedIn, pastOf } from './commands.ts';
import { Live } from './machine.svelte.ts';
import { peek } from './page/peek.ts';
import { session, type Named } from './page/session.ts';
import { showing } from './page/showing.ts';
import type { Answer, Command, ItemId, ListKey, PropertyId, Question, Status, Suggestion, Thing } from './contract.ts';
import { guessOf, labelsIn } from './view.ts';

export type { ShownRow } from './page/showing.ts';

/**
 * How long a failed or partial list waits before it is read again. The wait holds the session slot, so the next
 * session request, cancel or close ends it.
 */
const PAUSE = Duration.seconds(1);

export interface Address {
	read(): string;
	write(fragment: string): void;
	href(): string;
}

export class Page {
	/** The answer the person is pointing at, so the drawing can preview what it would do. */
	aim = $state<'yes' | 'no' | null>(null);

	readonly #connect: () => PageConnection;
	readonly #address: Address;
	#connection: PageConnection | undefined;
	#repairAttempted = false;
	recovered = $state(false);

	readonly #session = new Live(session, (effect) => {
		Match.value(effect).pipe(
			Match.tag('changed', (effect) => {
				this.#address.write(encodeSession(effect));
				this.#run(effect.commands);
			}),
			Match.exhaustive
		);
	});

	readonly #showing = new Live(showing<{ commands: Command[]; retry: boolean }>(), (effect, send) => {
		Match.value(effect).pipe(
			Match.tag('ask', (effect) => {
				this.#engine().session(
					effect.ask.commands,
					(view, done) => {
						// With no usable result, keep the retry in the foreground. Its first
						// usable list may still have gaps, unlike a full background recovery.
						const inconclusive = view.status.phase === 'nothing' && view.status.partial;
						if (inconclusive || view.status.phase === 'error') {
							if (done) this.#failed(effect.ask.retry);
							return;
						}
						send({ _tag: 'viewed', view, done });
					},
					() => this.#failed(effect.ask.retry),
					effect.ask.retry
				);
			}),
			Match.tag('cancel', () => {
				this.#connection?.cancel('session');
			}),
			Match.tag('showed', (effect) => {
				this.#session.send({ _tag: 'learned', labels: labelsIn(effect.view, effect.before), things: effect.view.named });
				if (this.#showing.state.work._tag !== 'idle' || !this.commands.length) return;
				this.recovered = effect.before.status.partial === 'list' && !effect.view.status.partial;
				if (effect.view.status.partial && !this.#repairAttempted) {
					this.#engine().after(PAUSE, () => {
						this.#repairAttempted = true;
						this.#engine().session(this.commands, (view, done) => {
							if (done) send({ _tag: 'repaired', view });
						}, () => {}, true);
					});
				}
			}),
			Match.exhaustive
		);
	});

	readonly #peek = new Live(peek<ListKey, ItemId, Command[]>(), (effect, send) => {
		Match.value(effect).pipe(
			Match.tag('ask', (effect) => {
				this.#engine().preview(effect.ask, (view) => send({ _tag: 'previewed', list: effect.list, ids: new Set(view.table.rows.map((row) => row.id)) }));
			}),
			Match.tag('cancel', () => {
				this.#connection?.cancel('preview');
			}),
			Match.exhaustive
		);
	});

	/** `connect` reaches the engine and is called when the first request goes out. */
	constructor(connect: () => PageConnection, address: Address) {
		this.#connect = connect;
		this.#address = address;
	}

	get commands() {
		return this.#session.state.commands;
	}
	get labels() {
		return this.#session.state.labels;
	}
	get restarted() {
		return this.#session.state.restarted;
	}
	get unread() {
		return this.#session.state.unread;
	}
	get view() {
		return this.#showing.state.view;
	}
	get rows() {
		return this.#showing.state.rows;
	}
	get fresh() {
		return this.#showing.state.fresh;
	}
	readonly beat = $derived(this.#showing.state.beat);
	/** A command went out and its final View has not come back. */
	get pending() {
		return this.#showing.state.work._tag === 'running';
	}
	get preview() {
		const peeked = this.#peek.state;
		return peeked._tag === 'shown' ? peeked : null;
	}

	/** The named things in order, known at once from the commands, before the engine answers. */
	named = $derived(
		namedIn(this.commands).map(
			(id): Thing =>
				this.view.named.find((thing) => thing.id === id && thing.label !== id) ??
				this.#session.state.things.get(id) ?? { id, label: this.labels[id] ?? id, description: '' }
		)
	);
	past = $derived(pastOf(this.commands, this.labels));
	asked = $derived(askedIn(this.commands));
	guess = $derived(guessOf(this.view));
	/** What the engine says it is doing, or else what its last View says. */
	status = $derived.by((): Status => {
		const { work, view } = this.#showing.state;
		if (work._tag !== 'running') return view.status;
		if (work.progress) return work.progress;
		if (this.named.length === 1) return { phase: 'naming', note: `Name one more thing on the same list as ${this.named[0]!.label}.` };
		if (this.named.length >= 2 && (view.status.phase === 'empty' || view.status.phase === 'error'))
			return { phase: 'reading', note: 'Looking for shared facts.' };
		return view.status;
	});

	start(opening: Opening): void {
		Match.value(opening).pipe(
			Match.tag('unread', () => {
				this.#session.send({ _tag: 'unreadable' });
			}),
			Match.tag('scene', (opening) => {
				this.#session.send({ _tag: 'opened', commands: opening.commands, labels: opening.labels });
				this.#showing.send({ _tag: 'froze', view: opening.view });
			}),
			Match.tag('session', (opening) => {
				this.#session.send({ _tag: 'opened', commands: opening.commands, labels: opening.labels });
				if (opening.commands.length > 0) this.#run(opening.commands);
			}),
			Match.exhaustive
		);
	}
	stop(): void {
		this.#connection?.close();
		this.#connection = undefined;
	}

	name(thing: Thing, cells: string[]): void {
		this.#session.send({ _tag: 'named', thing, cells });
	}
	/** Names several things in one step, in place of the session so far. */
	begin(things: Named[]): void {
		this.#session.send({ _tag: 'began', things });
	}
	unname(id: ItemId): void {
		this.#do({ _tag: 'unname', id });
	}
	answer(question: Question | null, value: Answer): void {
		if (!question || question !== this.view.question || this.pending) return;
		const command = answerTo(question, value);
		if (!command) return;
		const label = Match.value(question).pipe(
			Match.tag('thing', ({ thing }) => thing.label),
			Match.tag('rule', 'closing', ({ list }) => this.#titleOf(list)),
			Match.exhaustive
		);
		this.#do(command, label);
	}
	/** "This is my list." */
	pick(list: ListKey): void {
		this.#do({ _tag: 'pick', list }, this.#titleOf(list));
	}
	/** Pressing another list makes it the guess, and the questions go on from there. */
	lean(list: ListKey): void {
		this.#do({ _tag: 'rule', list, value: 'yes' }, this.#titleOf(list));
	}
	/** "On my list" on a row counts as Yes for that thing. */
	confirm(row: Thing): void {
		this.#session.send({ _tag: 'confirmed', id: row.id, label: row.label });
	}
	/** A value typed in a named thing's row joins the details of its name. */
	detail(id: ItemId, text: string): void {
		this.#session.send({ _tag: 'detailed', id, text });
	}
	drop(row: Thing): void {
		this.#do({ _tag: 'drop', id: row.id }, row.label);
	}
	undrop(id: ItemId): void {
		this.#session.send({ _tag: 'undropped', id });
	}
	column(property: PropertyId): void {
		this.#do({ _tag: 'column', property });
	}
	uncolumn(property: PropertyId): void {
		this.#do({ _tag: 'uncolumn', property });
	}
	/** Changes a past answer in place, or takes the command back when `value` is null. */
	revise(at: number, value: Answer | null): void {
		this.#session.send({ _tag: 'revised', at, value });
	}
	restart(): void {
		this.#session.send({ _tag: 'restarted' });
	}
	undoRestart(): void {
		this.#session.send({ _tag: 'restored' });
	}
	#failed(retried: boolean): void {
		if (!retried) {
			this.#engine().after(PAUSE, () => this.#run(this.commands, true));
			return;
		}
		this.#showing.send({ _tag: 'failed', message: 'I couldn’t finish checking this list. Your examples are saved in the link. Change an example or reopen the link later.' });
	}
	/** The address that opens this list as it is now. */
	link(): string {
		return this.#address.href();
	}

	search(text: string, items: (items: Suggestion[]) => void, failed: () => void): void {
		const named = this.named.map((thing) => thing.id);
		this.#engine().search(text, named, items, failed);
	}

	/** Shows which rows a list would hold while the person points at it. */
	peek(list: ListKey | null): void {
		if (this.#showing.state.work._tag === 'frozen') return;
		if (list === null || list === this.view.guess) return this.#peek.send({ _tag: 'left' });
		const size = this.view.lists.find((entry) => entry.key === list)?.size ?? 0;
		this.#peek.send({ _tag: 'pointed', list, size, ask: [...this.commands, { _tag: 'rule', list, value: 'yes' }] });
	}

	/** Removes the rows that have finished folding. */
	sweep(): void {
		this.#showing.send({ _tag: 'swept' });
	}

	#do(command: Command, label?: string): void {
		this.#session.send({ _tag: 'did', command, label });
	}
	#titleOf(key: ListKey): string | undefined {
		return this.view.lists.find((entry) => entry.key === key)?.title;
	}
	#engine(): PageConnection {
		return (this.#connection ??= this.#connect());
	}
	#run(commands: Command[], retry = false): void {
		this.recovered = false;
		this.#peek.send({ _tag: 'left' });
		const ids = namedIn(commands);
		const replace = ids.length !== this.view.named.length || ids.some((id, i) => this.view.named[i]?.id !== id);
		if (retry || replace || !commands.length) this.#repairAttempted = retry;
		if (!commands.length && !this.pending) this.#connection?.cancel('session');
		this.#showing.send(commands.length === 0 ? { _tag: 'cleared' } : { _tag: 'asked', ask: { commands, retry }, replace });
	}
}
