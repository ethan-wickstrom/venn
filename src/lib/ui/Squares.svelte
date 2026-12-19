<script lang="ts">
	/* ─────────────────────────────────────────────────────────
	 * SQUARES STORYBOARD
	 *
	 *    0ms   each square that changes kind changes its fill (200ms)
	 *    0ms   when the person confirms the list, the squares fill one after another, 30ms apart, left to right
	 *
	 * Only color changes, so reduced motion keeps it, without the stagger.
	 * ───────────────────────────────────────────────────────── */
	import type { Square } from '#lib/words.ts';
	import { TIMING } from './storyboard.ts';

	/* The ten squares */
	const SQUARE = {
		fill: 200, // ms for a square to change its fill
		delay: TIMING.numbers,
		step: 30 // ms between squares when the list is confirmed
	};

	let { marks }: { marks: Square[] } = $props();
	const full = $derived(marks.every((mark) => mark === 'guess'));
</script>

<span
	class="squares"
	class:full
	aria-hidden="true"
	style:--fill="{SQUARE.fill}ms"
	style:--delay="{SQUARE.delay}ms"
	style:--step="{SQUARE.step}ms"
>
	{#each marks as mark, index (index)}<span data-kind={mark} style:--i={index}></span>{/each}
</span>

<style>
	.squares {
		display: inline-flex;
		gap: 0.1875rem;
		vertical-align: -0.0625em;
	}

	.squares > span {
		inline-size: 0.6875rem;
		block-size: 0.6875rem;
		border: 1.5px solid var(--mark);

		transition:
			background-color var(--fill) var(--ease-out) var(--delay),
			border-color var(--fill) var(--ease-out) var(--delay);
	}

	@media (prefers-reduced-motion: no-preference) {
		.full > span {
			transition-delay: calc(var(--delay) + var(--i) * var(--step));
		}
	}

	[data-kind='guess'] {
		background: var(--ink);
		border-color: var(--ink);
	}

	[data-kind='next'] {
		background: var(--mark);
	}

	@media (forced-colors: active) {
		[data-kind='guess'] {
			background: CanvasText;
		}
		[data-kind='next'] {
			background: none;
			border-width: 4px;
		}
	}
</style>
