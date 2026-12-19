<script lang="ts">
	/* ─────────────────────────────────────────────────────────
	 * GUESS STORYBOARD
	 *
	 * `at` is ms after a new View lands.
	 *
	 *    0ms   the first guess arrives: it rises 12px and sharpens from 3px of blur (600ms)
	 *    0ms   when the guess changes, its words morph: shared words stay, others close or open (Morph, 400ms)
	 *    0ms   the count rolls to its new value (Count, 600ms)
	 *    0ms   a question opens: the sentence steps down from 32px to 24px in one step and settles (320ms)
	 *    0ms   the squares change their fill (Squares)
	 *
	 * The finale, when you confirm the list:
	 *
	 *    0ms   the lead becomes "Your list is" (Morph)
	 *  200ms   the sentence steps up from 24px to 32px in one step, settling in from 55% and 3px below (180ms), as
	 *          "Your" fades in
	 *          the count stays: the rows filling the circle beside it are the list made whole (Diagram)
	 *  450ms   the squares sweep full, left to right, and as the last one fills "Got it in N questions." fades in
	 *          beside them (from about 790ms, 320ms)
	 *
	 * With reduced motion every change is immediate.
	 * ───────────────────────────────────────────────────────── */
	import type { Page } from '#lib/page.svelte.ts';
	import { prefersReducedMotion } from 'svelte/motion';
	import { reveal } from '#lib/motion.ts';
	import { TUNE } from '#lib/tune.svelte.ts';
	import Morph from './Morph.svelte';
	import { accepted as acceptedIn } from '#lib/view.ts';
	import { gotIt, inTen, phrase, squares, tenths } from '#lib/words.ts';
	import { fade } from 'svelte/transition';
	import { untrack } from 'svelte';
	import Count from './Count.svelte';
	import Squares from './Squares.svelte';

	let { page }: { page: Page } = $props();

	const still = $derived(prefersReducedMotion.current);
	const guess = $derived(page.guess);
	const partial = $derived(page.view.status.partial);
	const accepted = $derived(acceptedIn(page.view));
	const asking = $derived(page.view.question !== null);
	const n = $derived(guess ? tenths(guess.chance) : 0);
	const lead = $derived(
		partial ? 'I found' : accepted ? 'Your list is' : n >= 9 ? 'I’m nearly sure your list is' : n >= 5 ? 'I think your list is' : 'Maybe your list is'
	);

	let landed = $state(true);
	let wasAccepted: boolean | undefined;
	$effect(() => {
		const now = accepted;
		const finale = wasAccepted === false && now && !still;
		wasAccepted = now;
		if (!finale) {
			landed = true;
			return;
		}
		landed = false;
		const timer = setTimeout(() => (landed = true), TUNE.finale.landAt);
		return () => clearTimeout(timer);
	});
	const marks = $derived(squares(page.view));
	let shownMarks = $state(untrack(() => squares(page.view)));
	$effect(() => {
		const next = marks;
		if (landed) shownMarks = next;
	});

	const GOT = { after: 340 };

	let settling = $state(false);
	let wasAsking: boolean | undefined;
	$effect(() => {
		const now = asking;
		if (wasAsking === undefined || wasAsking === now || still) {
			wasAsking = now;
			return;
		}
		wasAsking = now;
		settling = false;
		const frame = requestAnimationFrame(() => (settling = true));
		const timer = setTimeout(() => (settling = false), TUNE.guess.growAt + TUNE.guess.step + 50);
		return () => {
			cancelAnimationFrame(frame);
			clearTimeout(timer);
		};
	});
</script>

{#if guess}
	<div class="guess" class:done={accepted} {@attach reveal({ index: 0 })}>
		<h2 class="sr-only">My guess</h2>
		<p
			class="sentence"
			class:asking
			class:settling
			style:--asking="{TUNE.guess.asking / 16}rem"
			style:--full="{TUNE.guess.full / 16}rem"
			style:--step="{TUNE.guess.step}ms"
			style:--grow-at="{TUNE.guess.growAt}ms"
		>
			<span aria-hidden="true"
				><Morph parts={[{ text: lead, tone: 'lead' }]} {still} /> <span class="together">{partial ? '' : 'the '}<Count value={guess.size} /></span>
				<Morph parts={[{ text: phrase(guess.title) }]} end="." {still} /></span
			>
			<span class="sr-only">{lead} {partial ? '' : 'the '}{guess.size.toLocaleString('en')} {phrase(guess.title)}.</span>
		</p>
		{#if !partial}
			<p class="sure">
				<Squares marks={shownMarks} />
				{#if accepted}
					{#if landed}<span class="got" in:fade={{ delay: still ? 0 : GOT.after, duration: still ? 0 : 320 }}>{gotIt(page.asked)}</span
						>{/if}
				{:else}
					<span class="sr-only">{n >= 1 && n <= 9 ? `About ${n} in 10` : inTen(guess.chance)}</span>
				{/if}
			</p>
		{/if}
	</div>
{/if}

<style>
	.guess {
		display: grid;
		gap: 0.625rem;
	}

	.sentence {
		font-size: var(--full, 2rem);
		font-weight: var(--display-weight);
		line-height: 1.15;
		letter-spacing: -0.02em;
		text-wrap: balance;
	}

	.sentence.asking {
		font-size: var(--asking, 1.5rem);
	}

	@media (prefers-reduced-motion: no-preference) {
		.sentence:not(.asking) {
			transition: font-size 0s linear var(--grow-at, 200ms);
		}

		.sentence.settling {
			animation: settle var(--step, 320ms) var(--ease-out) var(--grow-at, 200ms);
		}

		.sentence.asking.settling {
			animation-delay: 0ms;
		}
	}

	@keyframes settle {
		from {
			opacity: 0.55;
			translate: 0 3px;
		}
	}

	@media (width < 30em) {
		.sentence {
			font-size: 1.625rem;
		}

		.sentence.asking {
			font-size: 1.375rem;
		}
	}

	.sentence :global(.lead) {
		color: var(--gray-large);
	}

	.together {
		white-space: nowrap;
	}

	.got {
		color: var(--ink);
		font-weight: var(--medium);
	}

	.sure {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		column-gap: 0.75rem;
		row-gap: 0.25rem;
		font-size: 0.9375rem;
		color: var(--gray);
	}
</style>
