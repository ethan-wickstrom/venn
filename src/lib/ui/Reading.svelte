<script lang="ts">
	/* ─────────────────────────────────────────────────────────
	 * READING STORYBOARD
	 *
	 * Keep the circles moving between answers. A change of examples starts a fresh drawing so an outgoing
	 * circle never surrounds an example that wasn't part of the old guess.
	 *
	 *   naming    your first thing sits in the middle, alone; the line asks for a second
	 *   reading   your things sit in the middle under a breathing halo; as I find likely lists their circles open
	 *             around them, sized by rank until the chances arrive; the work log runs under the drawing
	 *   asking    circles sized by chance, the asked thing in its region; point at a circle for its whole name and
	 *             its rows in the table; choose it to hold that view and say "This is my list"
	 *   done      the finale: the other circles close, the winner holds everything, the list's rows fill it, and
	 *             the line says how many questions it took
	 * ───────────────────────────────────────────────────────── */
	import { untrack } from 'svelte';
	import { fade } from 'svelte/transition';
	import { prefersReducedMotion } from 'svelte/motion';
	import type { Page } from '#lib/page.svelte.ts';
	import { accepted } from '#lib/view.ts';
	import { listQualifier, membershipText, phrase, sentenceCase } from '#lib/words.ts';
	import type { List } from '#lib/contract.ts';
	import Diagram from './Diagram.svelte';
	import { unfold } from './unfold.ts';

	const POINT = 150; // ms a pointer rests on a circle before the table previews its list
	const DRAWN = 3; // lists drawn as circles; the rest are one press away

	let { page, open = $bindable(false) }: { page: Page; open?: boolean } = $props();

	const still = $derived(prefersReducedMotion.current);
	let selected = $state<string | null>(null);
	let pointed = $state<string | null>(null);
	let timer: ReturnType<typeof setTimeout> | undefined;

	const phase = $derived(page.view.status.phase);
	const reading = $derived(phase === 'reading');
	const done = $derived(accepted(page.view));

	const ranked = $derived.by(() => {
		const all = [...page.view.lists];
		if (all.every((list) => list.chance === 0)) return all.map((list, index) => ({ ...list, chance: 1 / (index + 1) }));
		return all.sort((a, b) => b.chance - a.chance);
	});
	const real = $derived(done ? ranked.filter((list) => list.key === page.view.guess) : ranked.filter((list, index) => index === 0 || list.chance >= 0.04));
	const top = $derived(real.slice(0, DRAWN));
	function named(list: List) {
		const source = listQualifier(list, page.view.lists);
		return source ? `${source}: ${list.size.toLocaleString('en')} ${phrase(list.title)}` : phrase(list.title);
	}
	const lists = $derived(top.map((list) => ({ key: list.key, title: named(list), chance: list.chance, inside: list.inside ?? [] })));
	const closing = $derived(page.view.question?.kind === 'closing');
	const options = $derived(closing ? ranked.filter((list) => list.key !== page.view.guess) : ranked);
	const more = $derived(closing ? options.length : ranked.length - top.length);

	const pictureOf = (id: string): string | undefined =>
		page.named.find((thing) => thing.id === id)?.image ?? page.view.table.rows.find((row) => row.id === id)?.image;
	const yours = $derived([
		...page.named.map((thing) => ({ id: thing.id, label: thing.label, image: thing.image })),
		...page.past.flatMap((entry) =>
			entry.command.t === 'answer' && entry.command.value === 'yes'
				? [{ id: entry.command.thing, label: entry.label, image: pictureOf(entry.command.thing) }]
				: []
		)
	]);
	const refused = $derived(
		page.past.flatMap((entry) =>
			entry.command.t === 'answer' && entry.command.value === 'no'
				? [{ id: entry.command.thing, label: entry.label, image: pictureOf(entry.command.thing) }]
				: []
		)
	);
	const question = $derived(!page.pending && page.view.question?.kind === 'thing' ? page.view.question : null);
	const asked = $derived(
		question?.on
			? { id: question.thing.id, label: question.thing.label, image: question.thing.image, on: question.on }
			: null
	);
	const confirmed = $derived(done ? (page.guess?.size ?? 0) : 0);
	const interactive = $derived(!page.pending && !reading && !done && lists.length > 0);

	$effect(() => {
		const keys = lists.map((list) => list.key);
		untrack(() => {
			if (selected && !keys.includes(selected)) selected = null;
		});
	});

	$effect(() => {
		const key = interactive ? (pointed ?? selected) : null;
		untrack(() => page.peek(key));
	});

	function point(key: string | null) {
		clearTimeout(timer);
		if (key === null) pointed = null;
		else timer = setTimeout(() => (pointed = key), POINT);
	}

	function choose(key: string) {
		selected = selected === key ? null : key;
	}

	function mine(key: string) {
		selected = null;
		pointed = null;
		open = false;
		page.lean(key);
	}

	const focus = $derived(interactive ? (pointed ?? selected) : null);
	const looked = $derived(focus ? page.view.lists.find((list) => list.key === focus) : null);

	const caption = $derived.by(() => {
		if (done) return '';
		if (reading || page.pending) return '';
		if (page.named.length === 1 && lists.length === 0) return 'Name a second thing on the same list.';
		if (looked && !page.aim) {
			const title = named(looked);
			if (title !== phrase(looked.title)) return `${title}.`;
			return `${sentenceCase(title)}: ${looked.size.toLocaleString('en')} ${looked.size === 1 ? 'thing' : 'things'}.`;
		}
		if (asked) return membershipText(asked.label, top, asked.on, !!page.view.status.partial, page.view.lists);
		if (question) return question.why;
		if (page.view.question?.kind === 'closing' && page.guess) {
			if (page.view.status.partial) return 'Check the rows below for anything missing.';
			return 'Check the rows below for anything missing or out of place.';
		}
		return lists.length > 1 ? 'Choose a circle to look at its list.' : '';
	});

	const label = $derived(`The lists I’m weighing: ${lists.map((list) => list.title).join('; ')}.`);
</script>

{#if lists.length > 0 || yours.length > 0}
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div class="reading" class:done onkeydown={(event) => event.key === 'Escape' && (selected = null)}>
		<Diagram
			{lists}
			guess={page.view.guess}
			{yours}
			{refused}
			asked={done ? null : asked}
			aim={page.aim}
			{selected}
			{still}
			{interactive}
			{label}
			thinking={reading}
			rows={confirmed}
			onchoose={choose}
			onpoint={point}
		/>
		{#if !reading && !done}
			<div class="under" aria-live="polite" in:fade={{ delay: still ? 0 : 320, duration: still ? 0 : 200 }}>
				<p class="caption-line">{caption}</p>
				{#if selected && !open}
					<button type="button" class="mine tap" onclick={() => selected && mine(selected)}>This is my list</button>
				{:else if open || more > 0}
					<button type="button" class="press more" aria-expanded={open} onclick={() => (open = !open)}
						>{open ? 'Hide the other lists' : `${more} other ${more === 1 ? 'list' : 'lists'} I considered`}</button
					>
				{/if}
			</div>
			{#if open && options.length > 0}
				<ul class="all" transition:unfold>
					{#each options as list (list.key)}
						<li>
							<span class="name">{sentenceCase(named(list))}</span>
							<button
								type="button"
								class="mine small tap"
								aria-label="This is my list: {named(list)}"
								onpointerenter={() => page.peek(list.key)}
								onpointerleave={() => page.peek(null)}
								onfocus={() => page.peek(list.key)}
								onblur={() => page.peek(null)}
								onclick={() => mine(list.key)}>This is my list</button
							>
						</li>
					{/each}
				</ul>
			{/if}
		{/if}
	</div>
{/if}

<style>
	.reading {
		display: grid;
		gap: 0.5rem;
		justify-items: center;
		inline-size: 100%;
		max-inline-size: 26.25rem;
		view-transition-name: reading;
	}

	.under {
		display: grid;
		justify-items: center;
		gap: 0.625rem;
		min-block-size: 2lh;
	}

	.caption-line {
		max-inline-size: 22rem;
		font-size: 0.9375rem;
		line-height: 1.45;
		text-align: center;
		text-wrap: balance;
		color: var(--gray);
	}

	.mine {
		min-block-size: 2.25rem;
		padding: 0.375rem 1rem;
		border-radius: calc(infinity * 1px);
		background: var(--ink);
		color: var(--card);
		font-size: 0.9375rem;
		font-weight: var(--medium);
		white-space: nowrap;
		transition:
			scale 160ms var(--ease-out),
			background-color 140ms var(--ease-out);
	}

	@media (hover: hover) {
		.mine:hover {
			background: color-mix(in srgb, var(--ink) 86%, var(--card));
		}
	}

	.mine.small {
		min-block-size: 2rem;
		padding: 0.25rem 0.75rem;
	}

	.more {
		font-size: 0.9375rem;
		color: var(--gray);
	}

	.all {
		display: grid;
		inline-size: 100%;
		margin-block-start: 0.25rem;
		font-size: 0.9375rem;
	}

	.all li {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		gap: 0.75rem;
		padding-block: 0.5rem;
		border-block-start: 1px solid var(--line);
	}
</style>
