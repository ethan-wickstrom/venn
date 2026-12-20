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
	import { BOX, type Shape, type Thing } from '#lib/reading.ts';
	import Diagram from './Diagram.svelte';

	const TIMING = { open: 300, examples: 900, asked: 1700, aim: 2700, answer: 3400, said: 4300 };

	const SCOTT = 'films directed by Ridley Scott';
	const SCIFI = 'science fiction films';
	const ALIEN: Thing = { id: 'alien', label: 'Alien' };
	const BLADE: Thing = { id: 'blade', label: 'Blade Runner' };
	const GLADIATOR: Thing = { id: 'gladiator', label: 'Gladiator' };

	interface Frame {
		lists: Array<Shape>;
		yours: Array<Thing>;
		asked: (Thing & { on: Array<string> }) | null;
		aim: 'yes' | 'no' | null;
		line: string;
		rows?: number;
	}

	const even: Array<Shape> = [
		{ key: 'scott', title: SCOTT, chance: 0.5, inside: [] },
		{ key: 'scifi', title: SCIFI, chance: 0.5, inside: [] }
	];
	const FRAMES: Array<{ at: number; frame: Frame }> = [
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
	const LAST = FRAMES.at(-1)?.frame ?? { lists: [], yours: [], asked: null, aim: null, line: '' };
	const END: Frame = {
		...LAST,
		lists: [{ key: 'scott', title: SCOTT, chance: 1, inside: [] }],
		rows: 30,
		line: `So your list is the ${SCOTT}, and I fill in the rest.`
	};

	let mounted = $state(false);
	onMount(() => { mounted = true; });
	const still = $derived(!mounted || prefersReducedMotion.current);
	const START_FRAME: Frame = FRAMES.at(0)?.frame ?? { lists: [], yours: [], asked: null, aim: null, line: '' };
	let frame = $state<Frame>(START_FRAME);
	const shown = $derived(still ? END : frame);

	let timers: Array<ReturnType<typeof setTimeout>> = [];
	let replay = $state<HTMLButtonElement>();
	let explanation: HTMLParagraphElement;

	function play() {
		timers.forEach((timer) => clearTimeout(timer));
		frame = START_FRAME;
		timers = [...FRAMES.slice(1), { at: TIMING.said, frame: END }].map(({ at, frame: next }) =>
			setTimeout(() => (frame = next), at)
		);
	}

	$effect.pre(() => {
		if (still && replay === document.activeElement) explanation.focus({ preventScroll: true });
	});

	$effect(() => {
		if (!still && document.activeElement === explanation) replay?.focus({ preventScroll: true });
	});

	$effect(() => {
		if (!still) play();
		return () => timers.forEach((timer) => clearTimeout(timer));
	});
</script>

<div class="preview">
	<div class="show" aria-hidden="true">
		<div class="drawing" style:aspect-ratio="{BOX.width} / {BOX.height}">
			<Diagram lists={shown.lists} guess="scott" yours={shown.yours} asked={shown.asked} aim={shown.aim} rows={shown.rows ?? 0} {still} />
		</div>
		{#if !still}
			{#key frame.line}
				<p class="line">{frame.line}</p>
			{/key}
		{/if}
	</div>
	<p bind:this={explanation} class:sr-only={!still} class:line={still} tabindex="-1">
		Alien and Blade Runner are science fiction films directed by Ridley Scott. He also directed Gladiator, which isn’t science fiction. If you say yes to Gladiator, I’ll guess films he directed.
	</p>
	{#if !still}
		<button bind:this={replay} type="button" class="press again" onclick={play}>Replay example</button>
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
		min-block-size: 2rem;
		font-size: 0.875rem;
		color: var(--gray);
	}

	.drawing {
		inline-size: 100%;
		max-inline-size: 26.25rem;
	}

	@container list (inline-size >= 40rem) {
		.drawing,
		.drawing :global(.diagram) {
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
