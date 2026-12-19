<script lang="ts">
	/* ─────────────────────────────────────────────────────────
	 * PREVIEW STORYBOARD
	 *
	 * The empty list card plays, once, the whole idea in the drawing the page will use: two things that fit two
	 * lists, one question that tells the lists apart, one answer. About four and a half seconds, then it rests.
	 * With reduced motion it shows the last frame from the start.
	 *
	 *  300ms   two circles open: films directed by Ridley Scott, and science fiction films
	 *  900ms   Alien and Blade Runner land where the circles meet
	 * 1700ms   Gladiator pops into the Ridley Scott circle only
	 * 2700ms   the answer Yes is previewed: science fiction fades back, Gladiator leans in
	 * 3400ms   Yes: Gladiator springs into the middle, the Ridley Scott circle grows, the other shrinks
	 * 4300ms   the science fiction circle closes, the rest of the list fills the Ridley Scott circle as small squares
	 *          (the page's own finale), and the line says what the list is
	 * ───────────────────────────────────────────────────────── */
	import { onMount } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import type { Shape, Thing } from '#lib/reading.ts';
	import Diagram from './Diagram.svelte';

	const TIMING = { open: 300, examples: 900, asked: 1700, aim: 2700, answer: 3400, said: 4300 };

	const SCOTT = 'films directed by Ridley Scott';
	const SCIFI = 'science fiction films';
	const ALIEN: Thing = { id: 'alien', label: 'Alien' };
	const BLADE: Thing = { id: 'blade', label: 'Blade Runner' };
	const GLADIATOR: Thing = { id: 'gladiator', label: 'Gladiator' };

	interface Frame {
		lists: Shape[];
		yours: Thing[];
		asked: (Thing & { on: string[] }) | null;
		aim: 'yes' | 'no' | null;
		line: string;
		rows?: number;
	}

	const even: Shape[] = [
		{ key: 'scott', title: SCOTT, chance: 0.5, inside: [] },
		{ key: 'scifi', title: SCIFI, chance: 0.5, inside: [] }
	];
	const FRAMES: { at: number; frame: Frame }[] = [
		{ at: 0, frame: { lists: [], yours: [], asked: null, aim: null, line: '' } },
		{ at: TIMING.open, frame: { lists: even, yours: [], asked: null, aim: null, line: '' } },
		{ at: TIMING.examples, frame: { lists: even, yours: [ALIEN, BLADE], asked: null, aim: null, line: 'Alien and Blade Runner are on both lists.' } },
		{
			at: TIMING.asked,
			frame: { lists: even, yours: [ALIEN, BLADE], asked: { ...GLADIATOR, on: ['scott'] }, aim: null, line: 'Gladiator is on only one of them, so I ask about it.' }
		},
		{
			at: TIMING.aim,
			frame: { lists: even, yours: [ALIEN, BLADE], asked: { ...GLADIATOR, on: ['scott'] }, aim: 'yes', line: `Yes keeps ${SCOTT}.` }
		},
		{
			at: TIMING.answer,
			frame: {
				lists: [
					{ key: 'scott', title: SCOTT, chance: 0.92, inside: [] },
					{ key: 'scifi', title: SCIFI, chance: 0.08, inside: [] }
				],
				yours: [ALIEN, BLADE, GLADIATOR],
				asked: null,
				aim: null,
				line: `Yes keeps ${SCOTT}.`
			}
		}
	];
	const LAST = FRAMES[FRAMES.length - 1].frame;
	const END: Frame = {
		...LAST,
		lists: [{ key: 'scott', title: SCOTT, chance: 1, inside: [] }],
		rows: 30,
		line: `So your list is the ${SCOTT}, and I fill in the rest.`
	};

	const still = $derived(prefersReducedMotion.current);
	let frame = $state<Frame>(prefersReducedMotion.current ? END : FRAMES[0].frame);

	let timers: ReturnType<typeof setTimeout>[] = [];
	let played = $state(prefersReducedMotion.current);

	function play() {
		timers.forEach(clearTimeout);
		played = false;
		frame = FRAMES[0].frame;
		timers = [...FRAMES.slice(1), { at: TIMING.said, frame: END }].map(({ at, frame: next }) =>
			setTimeout(() => (frame = next), at)
		);
		timers.push(setTimeout(() => (played = true), TIMING.said + 400));
	}

	onMount(() => {
		if (!prefersReducedMotion.current) play();
		return () => timers.forEach(clearTimeout);
	});
</script>

<div class="preview">
	<div class="show" aria-hidden="true">
		<Diagram lists={frame.lists} guess="scott" yours={frame.yours} asked={frame.asked} aim={frame.aim} rows={frame.rows ?? 0} {still} />
		{#key frame.line}
			<p class="line">{frame.line}</p>
		{/key}
	</div>
	{#if !still}
		<button type="button" class="press again" class:shown={played} tabindex={played ? 0 : -1} aria-hidden={!played} onclick={play}
			>Watch it again</button
		>
	{/if}
</div>

<style>
	.preview {
		display: grid;
		justify-items: center;
		align-content: center;
		gap: 0.75rem;
		block-size: 100%;
		min-block-size: 24rem;
	}

	.show {
		display: grid;
		justify-items: center;
		gap: 0.75rem;
		inline-size: 100%;
	}

	.again {
		font-size: 0.875rem;
		color: var(--gray);
		opacity: 0;
		pointer-events: none;
		transition: opacity 300ms var(--ease-out);
	}

	.again.shown {
		opacity: 1;
		pointer-events: auto;
	}

	.preview :global(.diagram) {
		max-inline-size: 26.25rem;
	}

	@container list (inline-size >= 40rem) {
		.preview :global(.diagram) {
			max-inline-size: 35rem;
		}
	}

	.line {
		min-block-size: 2lh;
		max-inline-size: 22rem;
		font-size: 0.9375rem;
		line-height: 1.45;
		text-align: center;
		text-wrap: balance;
		color: var(--gray);
	}

	@media (prefers-reduced-motion: no-preference) {
		.line {
			animation: line-in 320ms var(--ease-out) both;
		}
	}

	@keyframes line-in {
		from {
			opacity: 0;
			translate: 0 4px;
		}
	}
</style>
