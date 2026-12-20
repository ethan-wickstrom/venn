import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { Connection } from '../application.ts';
import type { Command, View } from '../contract.ts';
import { theData, titleOf } from '../data/titles.ts';
import { createSession, Network } from '../engine/index.ts';
import { Session } from '../engine/tag.ts';
import type { Reply } from '../engine/net.ts';
import { replay, request, type Answer } from '../engine/recording.ts';
import recording from '../engine/session.recorded.json' with { type: 'json' };
import type { Page } from '../page.svelte.ts';
import { download, until } from './check-draft.ts';

const list = 'P361/P279*=Q3203';

// One fresh dev page per run. See engine/README.md for permissions and the recovery contract.
export function beginRecovery(page: Page, outcome: 'partial' | 'recovered') {
	const requests: { id: number; commands: Command[]; retry?: boolean }[] = [];
	const replies: { id: number; view: View; done: boolean }[] = [];
	const errors: string[] = [];
	const pending: boolean[] = [];
	const answers: Record<string, Answer> = recording;
	let first = true;
	const serve: Reply = async (url, init) => {
		const { key, query } = request(url, init);
		// Lose both routes to a list initially: shared statements and names for article lookup.
		const names = query?.includes('SAMPLE(?en)') && query.includes('wd:Q3123 wd:Q3143 } OPTIONAL');
		if (first && (names || query?.includes('VALUES ?p {'))) return new Response(null, { status: 500 });
		if (outcome === 'partial' && query?.includes('ps:P4224')) return new Response(null, { status: 500 });
		const answer = answers[key];
		if (!answer) {
			// The engine can tolerate missing reads. An incomplete fixture must fail the test instead.
			errors.push('Unrecorded: ' + key);
			throw new Error(key);
		}
		await new Promise((resolve) => setTimeout(resolve, 0));
		return replay(answer);
	};
	// The page's own Connection, watched, on a session whose network answers from the recording and starts each query
	// at once. It becomes the page's root for the page's first connection, and lives as long as the page's program.
	const watched = Layer.effect(Connection, Effect.gen(function*() {
		const connection = yield* Connection;
		return Connection.of({
			...connection,
			session(commands, receive, fail, retry) {
				const id = requests.length + 1;
				requests.push({ id, commands, retry });
				if (retry) first = false;
				connection.session(commands, (view, done) => {
					receive(view, done);
					if (view.status.phase === 'reading') return;
					replies.push({ id, view, done });
					if (view.status.phase === 'nothing') pending.push(page.pending && !page.view.question && !page.view.guess && page.view.status.phase !== 'nothing');
				}, message => { errors.push(message); fail(message); }, retry);
			}
		});
	}));
	window.listEngine = watched.pipe(Layer.provide(Connection.layer), Layer.provide(Session.loading(Effect.gen(function*() {
		const network = yield* Layer.build(Network.layerTest(serve));
		return yield* Effect.provide(createSession({ titleOf, theData }), network);
	}))));
	try {
		page.start({ _tag: 'session', commands: [{ _tag: 'name', id: 'Q3123' }, { _tag: 'name', id: 'Q3143' }], labels: {} });
	} finally {
		delete window.listEngine;
	}
	return { requests, replies, pending, errors };
}

export async function checkRecovery(page: Page, outcome: 'partial' | 'recovered') {
	const partial = outcome === 'partial';
	const gap = partial ? 'list' : undefined;
	const { requests, replies, pending, errors } = beginRecovery(page, outcome);
	const trace = () => replies.map(({ id, done, view }) => [id, view.status.phase, done, view.status.partial, view.guess, view.question?._tag]);
	function check(condition: boolean, message: string) {
		if (!condition || errors.length) throw new Error(JSON.stringify({ message, errors, requests, pending, replies: trace(), shown: page.status.phase }));
	}
	async function ready(count: number, selector: string) {
		await until(() => errors.length > 0 || replies.length >= count, `Waiting for reply ${count}`);
		const last = replies.at(-1);
		check(replies.length === count && !!last?.done && last.id === requests.at(-1)?.id && !page.pending && page.view.guess === list && page.view.status.partial === gap,
			`Wrong result after reply ${count}`);
		await until(() => !!document.querySelector(selector)?.checkVisibility(), selector);
		check(!!document.querySelector('.warning')?.checkVisibility() === partial, `Wrong warning at ${selector}`);
	}
	try {
		await ready(4, '.ask:not(.waiting) .answers:not([inert]) button');
		check(pending.length === 2 && pending.every(Boolean), 'Committed an inconclusive result');
		const [initial, retry] = requests;
		check(!!initial && !!retry && !initial.retry && retry.retry === true && retry.id !== initial.id &&
			JSON.stringify(initial.commands) === JSON.stringify(retry.commands) && replies.every(({ id, done, view }, i) => {
				if (done !== (i % 2 === 1)) return false;
				if (i < 2) return id === initial.id && view.status.phase === 'nothing' && view.status.partial === 'list' && !view.question && !view.guess;
				return id === retry.id && view.status.phase === 'asking' && view.status.partial === gap && view.guess === list &&
					view.question?._tag === 'thing' && view.question.thing.id === 'Q16841';
			}), 'Expected intermediate and final no-match, then Himalia on one automatic retry');
		check(!!document.querySelector('.ask h2')?.textContent?.includes('Himalia'), 'Wrong question on screen');
		document.querySelector<HTMLButtonElement>('.ask .answers button:nth-child(2)')!.click();
		await ready(5, '.closing:not([inert]) button');
		const answer = requests[2]?.commands[2];
		const closing = page.view.question;
		check(answer?._tag === 'answer' && answer.thing === 'Q16841' && answer.value === 'no' && closing?._tag === 'closing' && closing.list === list,
			'Answer or closing question changed identity');
		document.querySelector<HTMLButtonElement>('.closing button')!.click();
		await ready(6, '.ask.done .exports button');
		const pick = requests[3]?.commands[3];
		check(requests.length === 4 && pick?._tag === 'pick' && pick.list === list && !page.view.question, 'Wrong confirmed list');
		document.querySelector<HTMLButtonElement>('.exports button')!.click();
		await until(() => !!document.querySelector('.ask.done .will')?.textContent?.includes('Copied the table'), 'Table copied');
		const tsv = await navigator.clipboard.readText();
		const csv = await download();
		const rows = [['Regular moon', 'Group', ...(partial ? ['List status'] : []), 'Wikidata item']];
		const moons = { Io: 'Q3123', Europa: 'Q3143', Ganymede: 'Q3169', Callisto: 'Q3134' };
		for (const [i, [label, id]] of Object.entries(moons).entries()) {
			rows.push([label, i < 2 ? 'On your list' : partial ? 'Likely matches' : 'Sure', ...(partial ? ['I couldn’t check Wikipedia list criteria. Some entries may be missing.'] : []), `https://www.wikidata.org/wiki/${id}`]);
		}
		check(tsv === rows.map((row) => row.join('\t')).join('\n'), `Wrong clipboard: ${tsv}`);
		check(csv === rows.map((row) => row.join(',')).join('\r\n'), `Wrong CSV: ${csv}`);
		return { outcome, requests, pending, replies: trace(), tsv, csv };
	} finally {
		page.stop();
	}
}
