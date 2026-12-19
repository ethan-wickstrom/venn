<script lang="ts">
	/* ─────────────────────────────────────────────────────────
	 * QUESTION STORYBOARD
	 *
	 * `at` is ms after the person answers.
	 *
	 *    0ms   the pressed button shrinks to 0.97 and dims, and the question text leaves: it fades and sinks 4px (120ms)
	 *    0ms   the answer joins the line of past answers, travelling from the thing's name in the question (260ms)
	 *  120ms   the next question arrives: it fades in and rises 4px (200ms), or as soon as the engine has it
	 *  400ms   if the engine is still working, one line says what it is doing
	 *   any    a press while the next question is still hidden shows it at once and is not counted as an answer
	 *
	 * Answers given with the keys move nothing: the next question replaces this one at once. With reduced motion
	 * the same holds for every answer, and the past answer appears in place.
	 * ───────────────────────────────────────────────────────── */
	import { cubicOut } from 'svelte/easing';
	import { prefersReducedMotion } from 'svelte/motion';
	import { crossfade, fade } from 'svelte/transition';
	import { untrack } from 'svelte';
	import { Live } from '#lib/machine.svelte.ts';
	import type { Answer } from '#lib/contract.ts';
	import type { Past } from '#lib/commands.ts';
	import type { Page } from '#lib/page.svelte.ts';
	import { MediaQuery } from 'svelte/reactivity';
	import { fromKeyboard, noteInput, reveal as arrive } from '#lib/motion.ts';
	import { fileName, tableText, toCsv, toTsv } from '#lib/export.ts';
	import { accepted as acceptedIn, kept } from '#lib/view.ts';
	import { consequence, coverage } from '#lib/words.ts';
	import { composing } from './keys.ts';
	import { Notice, type Outside } from './notice.svelte.ts';
	import Picture from './Picture.svelte';
	import { questionCard } from './question.ts';
	import { TIMING as ANSWER } from './storyboard.ts';
	import { unfold } from './unfold.ts';

	const TIMING = {
		questionOut: ANSWER.questionOut, // the question text starts to fade out
		answerLands: 0, // the answer starts to travel to the line of past answers
		questionIn: ANSWER.questionIn, // the next question starts to fade in
		working: 400 // a line says what the engine is doing, if it still is
	};

	/* The question text */
	const TEXT = {
		out: 120, // ms to fade out and sink
		in: 200, // ms to fade in and rise
		shift: 4 // px it sinks and rises
	};

	/* A past answer */
	const PAST = {
		travel: 260, // ms to travel from the question to the line
		appear: 160 // ms to fade in when there is no name to travel from
	};

	/* The keys that answer while focus is in the question (WCAG 2.1.4) */
	const KEYS: Record<string, number> = { '1': 0, y: 0, '2': 1, n: 1, '3': 2, '?': 2 };

	let {
		page,
		onmissing,
		onnotquite,
		outside
	}: {
		page: Page;
		onmissing: () => void;
		onnotquite: () => void;
		outside: Outside;
	} = $props();

	const id = $props.id();
	let card: HTMLElement | undefined = $state();
	let hint = $state(-1);
	let editing = $state(-1);
	const timers: Record<'swap' | 'late', ReturnType<typeof setTimeout> | undefined> = { swap: undefined, late: undefined };

	const live = new Live(questionCard(TIMING), (effect, send) => {
		switch (effect.t) {
			case 'wait':
				clearTimeout(timers[effect.timer]);
				timers[effect.timer] = setTimeout(
					() => send({ t: 'due', timer: effect.timer, ticket: effect.ticket, pending: page.pending }),
					effect.ms
				);
				return;
			case 'revealed':
				page.aim = null;
				if (effect.question === null && card?.contains(document.activeElement)) queueMicrotask(() => card?.focus());
				return;
			case 'choose':
				choices[effect.index]?.press();
				return;
			case 'answer':
				page.answer(effect.question, effect.value);
				return;
			default:
				effect satisfies never;
		}
	});
	const face = $derived(live.state.card);
	const current = $derived(page.view.question);
	const shown = $derived(face.t === 'empty' ? null : face.question);
	const hidden = $derived(page.pending || face.t === 'answered' || shown !== current);
	const working = $derived(face.t === 'answered' && face.working);
	const pressed = $derived(face.t === 'empty' ? null : face.pressed);

	const moving = $derived(!prefersReducedMotion.current);
	const docks = new MediaQuery('(width < 60em) and (height >= 40em)');
	const flatReveal = untrack(() => docks.current);
	let height = $state(0);
	$effect(() => {
		if (!shown || !docks.current || !height) return;
		const root = document.documentElement;
		root.style.setProperty('--stuck-bottom', `${height}px`);
		// A growing answer hint can cover a control that already has keyboard focus.
		const focus = document.activeElement;
		if (focus?.matches(':focus-visible') && !focus.closest('.ask')) {
			const { top, bottom } = focus.getBoundingClientRect();
			if (top < innerHeight && bottom > innerHeight - height) focus.scrollIntoView({ block: 'nearest' });
		}
		return () => root.style.removeProperty('--stuck-bottom');
	});
	const number = $derived(page.asked + 1);
	const accepted = $derived(acceptedIn(page.view));
	const change = $derived(page.view.status.partial ? null : page.view.change);

	const [send, receive] = crossfade({
		duration: PAST.travel,
		easing: cubicOut,
		fallback: (node) => fade(node, { duration: PAST.appear })
	});
	const none = () => ({ duration: 0 });
	const leave = (node: Element, params: { key: string }) => (moving ? send(node, params) : none());
	const land = (node: Element, params: { key: string }) => (moving ? receive(node, params) : none());

	interface Choice {
		label: string;
		will: string;
		press: () => void;
	}
	const choices = $derived.by((): Choice[] => {
		const question = shown;
		if (!question) return [];
		if (question.kind === 'closing') {
			const alternatives = page.view.lists.some((list) => list.key !== question.list);
			return [
				{ label: 'Yes, that’s it', will: 'Ends the questions, and you can take the table with you.', press: () => answer('yes') },
				{ label: 'Something’s missing', will: 'Lets you name what’s missing.', press: onmissing },
				{ label: 'Not quite', will: alternatives ? 'Shows the other lists I considered.' : 'I found no other lists. You can add an example or remove a row.', press: onnotquite }
			];
		}
		const entry = (value: Answer, label: string): Choice => ({
			label,
			will: consequence(question.outcomes[value], page.guess),
			press: () => answer(value)
		});
		return [entry('yes', 'Yes'), entry('no', 'No'), entry('unsure', 'Not sure')];
	});

	$effect(() => {
		if (page.pending) return;
		const question = current;
		void page.beat;
		whyOpen = false;
		untrack(() => live.send({ t: 'changed', question, now: performance.now(), smooth: moving && !fromKeyboard() }));
		return () => clearTimeout(timers.swap);
	});

	function aimAt(index: number) {
		if (hidden) index = -1;
		hint = index;
		page.aim = shown?.kind === 'thing' && (index === 0 || index === 1) ? (index === 0 ? 'yes' : 'no') : null;
	}

	function answer(value: Answer) {
		aimAt(-1);
		if (card?.contains(document.activeElement)) card.focus({ preventScroll: true });
		live.send({ t: 'answered', value, now: performance.now() });
	}

	function press(index: number) {
		live.send({ t: 'pressed', index, current, pending: page.pending });
	}

	function onkeydown(event: KeyboardEvent) {
		noteInput(event);
		if (!card || !(event.target instanceof Node) || !card.contains(event.target)) return;
		if (event.target instanceof HTMLInputElement) return;
		if (event.defaultPrevented || event.repeat || composing(event)) return;
		if (event.altKey || event.ctrlKey || event.metaKey) return;
		const index = KEYS[event.key.toLowerCase()];
		if (index === undefined || shown === null) return;
		event.preventDefault();
		press(index);
	}

	const WORD: Record<Answer, string> = { yes: 'yes', no: 'no', unsure: 'not sure' };
	function words({ command, label }: Past): string {
		switch (command.t) {
			case 'answer':
			case 'rule':
				return `${label}, ${WORD[command.value]}`;
			case 'pick':
				return 'This is my list';
			case 'drop':
				return `Removed ${label}`;
			case 'missing':
				return `Added ${label}`;
		}
	}
	const keyOf = (entry: Past): string =>
		entry.command.t === 'answer' ? entry.command.thing : `${entry.command.t}-${entry.at}`;

	function revise(entry: Past, value: Answer | null) {
		editing = -1;
		page.revise(entry.at, value);
	}

	export function focus(): void {
		card?.focus();
	}

	let whyOpen = $state(false);

	let withLinks = $state(false);
	const notice = new Notice(() => outside);

	function copyTable() {
		const { header, rows } = tableText(page.view, withLinks);
		notice.copy(toTsv(header, rows), 'Copied the table. It pastes into a spreadsheet as cells.');
	}

	function download() {
		const { header, rows } = tableText(page.view, withLinks);
		outside.save(fileName(page.guess?.title ?? 'list'), toCsv(header, rows));
		notice.tell('Downloaded the table as a CSV file.');
	}

	const picked = $derived(page.past.findLast((entry) => entry.command.t === 'pick'));
	const rowCount = $derived(kept(page.view.table.rows).length);
</script>

<svelte:window {onkeydown} onpointerdown={noteInput} />

<section
	class="question"
	bind:this={card}
	tabindex="-1"
	aria-labelledby={shown && !hidden ? `${id}-q` : undefined}
	aria-label={shown && !hidden ? undefined : 'Your answers'}
	{@attach arrive({ index: 1, flat: flatReveal })}
>
	{#if shown}
		<div class="ask" class:waiting={hidden} bind:offsetHeight={height} style:--out="{TEXT.out}ms" style:--in="{TEXT.in}ms" style:--shift="{TEXT.shift}px">
			<p class="caption count" aria-hidden="true">
				<span class="here"></span>{shown.kind === 'closing' ? 'Last question' : `Question ${number}`}
			</p>
			<div class="asked lead" class:hidden>
				{#if shown.kind === 'thing'}
					<div class="words">
						<h2 id="{id}-q">
							Is {#if face.t === 'open'}<span
									class="thing"
									out:leave={{ key: shown.thing.id }}>{shown.thing.label}</span
								>{/if} on your list?
						</h2>
						{#if shown.thing.description}<p class="about">{shown.thing.description}</p>{/if}
						{#if shown.why}
							<p class="whyline">
								<button type="button" class="press" aria-expanded={whyOpen} aria-controls="{id}-why" onclick={() => (whyOpen = !whyOpen)}
									>{whyOpen ? 'Hide why I’m asking' : 'Why this question?'}</button
								>
							</p>
							{#if whyOpen}<p class="why" id="{id}-why" transition:unfold>{shown.why}</p>{/if}
						{/if}
					</div>
					{#key shown.thing.id}<Picture thing={shown.thing} large />{/key}
				{:else}
					<div class="words"><h2 id="{id}-q">{shown.text}</h2></div>
				{/if}
			</div>
			<p class="working" role="status">{working ? 'Checking what your answer changes…' : ''}</p>
			<div class="answers" inert={hidden} class:closing={shown.kind === 'closing'} role="group" aria-labelledby="{id}-q">
				{#each choices as choice, index (choice)}
					<button
						type="button"
						class="tap"
						class:quiet={index === 2 && shown.kind !== 'closing'}
						class:second={shown.kind === 'closing' && index > 0}
						class:dim={pressed === index}
						aria-keyshortcuts={String(index + 1)}
						aria-describedby="{id}-will-{index}"
						onclick={() => press(index)}
						onpointerenter={() => aimAt(index)}
						onpointerleave={() => aimAt(-1)}
						onfocus={() => aimAt(index)}
						onblur={() => aimAt(-1)}>{choice.label}<kbd aria-hidden="true">{index + 1}</kbd></button
					>
				{/each}
			</div>
			<p class="will stack" class:thing={shown.kind === 'thing'} aria-hidden="true">
				{#each choices as choice, index (index)}<span id="{id}-will-{index}" class:on={hint === index}>{choice.will}</span>{/each}
			</p>
		</div>
	{/if}

	{#if accepted}
		<div class="ask done">
			<p class="caption count"><span class="here"></span>Export</p>
			{#if coverage(page.view.status)}<p class="export-warning">{coverage(page.view.status)}</p>{/if}
			<p class="lede">
				{rowCount.toLocaleString('en')}
				{rowCount === 1 ? 'row' : 'rows'} with links to Wikidata.{#if page.view.table.more} {page.view.table.more} more not included.{/if}
			</p>
			<div class="answers exports">
				<button type="button" class="tap" onclick={copyTable}>Copy table</button>
			</div>
			<p class="ways">
				<button type="button" class="press" onclick={download}>Download CSV</button>
				<button type="button" class="press" onclick={() => notice.copy(page.link(), 'Link copied. It restores your answers and checks the list again.')}
					>Copy link</button
				>
			</p>
			<label class="links"><input type="checkbox" bind:checked={withLinks} /> Include Wikidata links for details</label>
			<details class="export-note">
				<summary>What’s in the Group column?</summary>
				<p>Group shows list membership, not who suggested a row. A Yes answer can share a group with suggested matches. Detail links open properties, not individual statements.</p>
			</details>
			<p class="will">
				{#if notice.text}<span aria-hidden="true">{notice.text}</span>{:else if picked}Not done? <button
						type="button"
						class="press"
						onclick={() => picked && revise(picked, null)}>Keep refining</button
					>{/if}
			</p>
		</div>
	{/if}

	{#if page.past.length > 0 || (change && !accepted)}
		<div class="after">
			{#if page.past.length > 0}
				<ul class="past" aria-label="Your answers. Select one to change it.">
					{#each page.past.filter((entry) => entry.command.t !== 'pick') as entry (keyOf(entry))}
						<li in:land={{ key: keyOf(entry) }}>
							<button
								type="button"
								class="press"
								aria-expanded={editing === entry.at}
								onclick={() => (editing = editing === entry.at ? -1 : entry.at)}>{words(entry)}</button
							>
						</li>
					{/each}
				</ul>
				{#each page.past.filter((entry) => entry.at === editing) as entry (entry.at)}
					<p class="edit gray" transition:unfold>
						{#if entry.command.t === 'answer' || entry.command.t === 'rule'}
							Change it to
							{#each ['yes', 'no', 'unsure'] as const as value (value)}
								{#if value !== entry.command.value}
									<button type="button" class="press" onclick={() => revise(entry, value)}>{WORD[value]}</button>
								{/if}
							{/each}
							or
						{/if}
						<button type="button" class="press" onclick={() => revise(entry, null)}>take it back</button>
					</p>
				{/each}
			{/if}
			{#if change && !accepted}
				{#key change.text}<p class="change"><span class="dot" aria-hidden="true"></span><span>{change.text}</span></p>{/key}
			{/if}
		</div>
	{/if}
</section>

<style>
	.question {
		display: grid;
		gap: 1.25rem;
	}

	.question:focus-visible {
		outline: none;
	}

	.ask {
		display: grid;
		gap: 1rem;
		padding: 1.25rem 1.5rem 0.75rem;
		border: 1px solid transparent;
		border-radius: var(--radius-inner);
		background: var(--card);
		--gray: color-mix(in srgb, var(--ink) 68%, var(--card));
		--mark: color-mix(in srgb, var(--ink) 46%, var(--card));
		box-shadow: var(--lift);
	}

	@media (width >= 60em) {
		.ask {
			padding: 0;
			border-radius: 0;
			background: none;
			box-shadow: none;
			--gray: inherit;
			--mark: inherit;
		}
	}

	.done .here {
		background: var(--ink);
	}

	.whyline {
		font-size: 0.875rem;
		color: var(--gray);
	}

	@media (width >= 60em) {
		.whyline,
		.why {
			display: none;
		}
	}

	.lede {
		text-wrap: pretty;
	}

	.export-warning { border-inline-start: 3px solid var(--accent); padding-inline-start: 0.75rem; }
	.export-note { font-size: 0.9375rem; color: var(--gray); }
	.export-note summary { cursor: pointer; padding-block: 0.35rem; }
	.links {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin-block-start: -0.25rem;
		color: var(--gray);
		font-size: 0.875rem;
		cursor: pointer;
	}

	.links input {
		inline-size: 1rem;
		block-size: 1rem;
		margin: 0;
		accent-color: var(--ink);
	}

	.count {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin-block-end: -0.25rem;
	}

	.here {
		inline-size: 0.5rem;
		block-size: 0.5rem;
		background: var(--accent);
	}

	.asked {
		display: flex;
		gap: 1rem;
		align-items: start;
		justify-content: space-between;
		--picture: 3rem;
		--picture-radius: 0.5rem;
	}

	.words {
		display: grid;
		gap: 0.25rem;
		min-inline-size: 0;
	}

	.asked.hidden {
		opacity: 0;
		translate: 0 var(--shift);
	}

	.asked.lead {
		--picture: 4.5rem;
		--picture-radius: 0.75rem;
	}

	.asked.lead h2 {
		margin-block-end: 0.375rem;
		font-size: var(--large);
		font-weight: var(--display-weight);
		line-height: 1.1;
		letter-spacing: -0.03em;
	}

	.about {
		color: var(--ink);
	}

	.why {
		color: var(--gray);
		font-size: 0.9375rem;
	}

	@media (prefers-reduced-motion: no-preference) {
		.asked {
			transition:
				opacity var(--in) cubic-bezier(0.2, 0.9, 0.3, 1),
				translate var(--in) cubic-bezier(0.2, 0.9, 0.3, 1);
		}

		.asked.hidden {
			transition:
				opacity var(--out) cubic-bezier(0.4, 0, 1, 1),
				translate var(--out) cubic-bezier(0.4, 0, 1, 1);
		}

		.answers button {
			transition:
				scale 160ms var(--ease-out),
				opacity 120ms var(--ease-out),
				background-color 140ms var(--ease-out),
				color 140ms var(--ease-out);
		}
	}

	h2 {
		font-weight: var(--medium);
		text-wrap: balance;
	}

	.thing {
		display: inline-block;
	}

	.answers {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		align-items: center;
	}

	.answers button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 0.5rem;
		min-inline-size: 5.5rem;
		min-block-size: 2.75rem;
		padding: 0.5rem 1.25rem;
		border: 1px solid var(--ink);
		border-radius: calc(infinity * 1px);
		background: var(--ink);
		color: var(--paper);
		font-weight: var(--medium);
	}

	@media (hover: hover) {
		.answers button:hover {
			background: color-mix(in oklab, var(--ink) 84%, var(--card));
		}

		.answers button.second:hover,
		.answers button.quiet:hover {
			background: var(--wash);
			color: var(--ink);
		}
	}

	.answers button:focus-visible {
		border-radius: calc(infinity * 1px);
	}

	.answers button.second {
		background: none;
		color: var(--ink);
		border-color: var(--mark);
	}

	.ways {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem 1.5rem;
		font-size: 0.9375rem;
	}

	.answers.closing,
	.answers.exports {
		display: grid;
		grid-template-columns: 1fr 1fr;
	}

	.answers.closing button,
	.answers.exports button {
		min-inline-size: 0;
		padding-inline: 0.625rem;
		white-space: nowrap;
	}

	.answers.closing button:not(:first-child),
	.answers.exports button:not(:first-child) {
		font-size: 0.9375rem;
	}

	.answers.closing button:first-child,
	.answers.exports button:first-child {
		grid-column: 1 / -1;
	}

	.answers button.quiet {
		min-inline-size: 0;
		border-color: transparent;
		background: none;
		color: var(--gray);
		font-weight: var(--regular);
	}

	.answers button.dim {
		opacity: 0.55;
	}

	kbd {
		display: none;
		min-inline-size: 1.25rem;
		padding: 0.0625rem 0.3125rem;
		border: 1px solid color-mix(in oklab, currentColor 35%, transparent);
		border-radius: 0.3125rem;
		font-family: var(--mono);
		font-size: 0.6875rem;
		line-height: 1.3;
		text-align: center;
		opacity: 0.8;
	}

	.question:focus-visible kbd,
	.question:has(:focus-visible) kbd {
		display: inline-block;
	}

	@media (pointer: coarse) {
		.question kbd {
			display: none !important;
		}
	}

	.will {
		min-block-size: 1.45em;
		margin-block-start: -0.5rem;
		color: var(--gray);
		font-size: 0.875rem;
		line-height: 1.45;
	}

	.will.stack {
		display: grid;
		pointer-events: none;
	}

	.will.stack > span {
		grid-area: 1 / 1;
		visibility: hidden;
	}

	.will.stack > span.on {
		visibility: visible;
	}

	@media (width >= 60em) {
		.will.stack.thing {
			display: none;
		}
	}

	.waiting > :not(.working) {
		visibility: hidden;
	}

	.working {
		position: absolute;
		place-self: center;
	}

	.after {
		display: grid;
		gap: 0.5rem;
		padding-inline: 0.25rem;
		font-size: 0.9375rem;
	}

	.past {
		display: flex;
		flex-wrap: wrap;
		gap: 0.125rem 1rem;
		color: var(--gray);
	}

	.past li {
		display: inline-block;
	}

	.past .press {
		color: var(--gray);
		text-decoration-style: dotted;
		text-decoration-color: color-mix(in srgb, currentColor 55%, transparent);
	}

	@media (hover: hover) {
		.past .press:hover {
			color: var(--ink);
		}
	}

	.edit .press {
		margin-inline-end: 0.25em;
	}

	.change {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
	}

	@media (prefers-reduced-motion: no-preference) {
		.change {
			transition:
				opacity 200ms var(--ease-out),
				translate 200ms var(--ease-out);

			@starting-style {
				opacity: 0;
				translate: 0 4px;
			}
		}
	}

	.dot {
		flex: none;
		inline-size: 0.375rem;
		block-size: 0.375rem;
		border-radius: 50%;
		background: var(--ink);
		translate: 0 -0.15em;
	}

	@media (width < 60em) and (height >= 40em) {
		.ask:not(.done) {
			position: fixed;
			grid-template-rows: auto minmax(0, 1fr);
			max-block-size: 60dvh;
			overflow-y: auto;
			z-index: 2;
			inset-inline: 0;
			inset-block-end: 0;
			gap: 0.75rem;
			padding: 1rem var(--edge, 1rem) calc(0.75rem + env(safe-area-inset-bottom));
			border-radius: var(--radius-card) var(--radius-card) 0 0;
			box-shadow:
				var(--shadow-border),
				0 -10px 28px -12px rgb(0 0 0 / 0.55);
		}

		.asked,
		.asked.lead {
			--picture: 3.5rem;
		}

		.asked.lead {
			overflow-y: auto;
		}

		.asked.lead h2 {
			font-size: 1.5rem;
		}

		/* Grow the hint above the buttons so it can't move its own hover target. */
		.ask:not(.done) .answers {
			order: 1;
		}

		.answers {
			display: grid;
			grid-template-columns: 1fr 1fr;
			max-inline-size: 30rem;
		}

		.answers button {
			min-block-size: 3rem;
			padding-inline: 0.5rem;
			text-align: center;
		}

		.answers button.quiet,
		.answers.closing button:first-child {
			grid-column: 1 / -1;
		}

		.answers button.quiet {
			min-block-size: 2rem;
			padding-block: 0.125rem;
			justify-self: center;
		}

		.will:empty,
		.will.stack:not(:has(.on)) {
			display: none;
		}
	}

	@media (forced-colors: active) {
		.answers button {
			border-color: ButtonText;
		}
		.dot,
		.here {
			background: CanvasText;
		}
		.ask {
			border-color: CanvasText;
		}
	}
</style>
