<script lang="ts">
	/* ─────────────────────────────────────────────────────────
	 * COUNT STORYBOARD
	 *
	 *    0ms   the value changes, and each digit rolls toward the new one (600ms)
	 *          up when the number rose, down when it fell
	 *
	 * NumberFlow reads the reduced motion setting itself and then swaps the digits at once.
	 * ───────────────────────────────────────────────────────── */
	import NumberFlow from '@number-flow/svelte';
	import { SETTLE, TIMING } from './storyboard.ts';

	/* The rolling digits */
	const DIGITS = {
		/* digits and their box */
		roll: { duration: 600, delay: TIMING.numbers, easing: SETTLE },
		/* digits that appear or leave */
		fade: { duration: 240, delay: TIMING.numbers, easing: SETTLE }
	};

	let { value, animated = true }: { value: number; animated?: boolean } = $props();
</script>

<NumberFlow {value} {animated} locales="en" transformTiming={DIGITS.roll} spinTiming={DIGITS.roll} opacityTiming={DIGITS.fade} />

<style>
	/* NumberFlow pads its box above and below for the digits' roll, which would make the line holding a count taller
	   than the others. Negative margins give that room back, so every line of a sentence keeps one leading. */
	:global(number-flow-svelte) {
		margin-block: -0.19em;
		vertical-align: baseline;
		font-variant-numeric: tabular-nums;
	}
</style>
