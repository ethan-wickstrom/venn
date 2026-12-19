<script lang="ts">
	import { untrack } from 'svelte';
	import { Tween } from 'svelte/motion';
	import { cubicOut } from 'svelte/easing';
	import { LETTER, arcPath, type Circle } from '#lib/reading.ts';
	import { inTen } from '#lib/words.ts';

	const MOVE = 520; // ms for a circle to take its new size and place

	let {
		circle,
		id,
		still,
		tint,
		interactive = false,
		showOdds,
		dim = false,
		picked = false,
		onchoose,
		onpoint
	}: {
		circle: Circle;
		id: string;
		still: boolean;
		tint: number;
		interactive?: boolean;
		showOdds: boolean;
		dim?: boolean;
		picked?: boolean;
		onchoose?: (key: string) => void;
		onpoint?: (key: string | null) => void;
	} = $props();

	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			onchoose?.(circle.key);
		}
	}

	const shape = new Tween(untrack(() => ({ x: circle.x, y: circle.y, r: 0 })), { duration: MOVE, easing: cubicOut });

	$effect(() => {
		const target = { x: circle.x, y: circle.y, r: circle.r };
		void shape.set(target, still ? { duration: 0 } : undefined);
	});

	const grown = $derived(circle.r > 0 ? Math.min(1, Math.max(0, (shape.current.r / circle.r - 0.7) / 0.3)) : 1);

	const restPath = $derived(
		circle.rest
			? arcPath(shape.current.x, shape.current.y, Math.max(1, shape.current.r), Math.PI / 2, circle.rest.length * LETTER * circle.scale, circle.cap)
			: ''
	);

	const path = $derived(
		arcPath(shape.current.x, shape.current.y, Math.max(1, shape.current.r), circle.angle, circle.label.length * LETTER * circle.scale, circle.cap)
	);
</script>

{#if interactive}
	<g
		class="ring interactive"
		class:lead={circle.lead}
		class:dim
		class:picked
		style:--tint="var(--field-{tint}, var(--aura-{tint}))"
		role="button"
		tabindex="0"
		aria-pressed={picked}
		aria-label={showOdds ? `${circle.full}, ${inTen(circle.chance)}` : circle.full}
		onclick={() => onchoose?.(circle.key)}
		{onkeydown}
		onpointerenter={() => onpoint?.(circle.key)}
		onpointerleave={() => onpoint?.(null)}
		onfocus={() => onpoint?.(circle.key)}
		onblur={() => onpoint?.(null)}
	>
		{@render body()}
	</g>
{:else}
	<g class="ring" class:lead={circle.lead} class:dim style:--tint="var(--field-{tint}, var(--aura-{tint}))">
		{@render body()}
	</g>
{/if}

{#snippet body()}
	<circle cx={shape.current.x} cy={shape.current.y} r={Math.max(0, shape.current.r)} />
	<path id="{id}-{circle.key}" d={path} fill="none" stroke="none" />
	<text aria-hidden="true" style:font-size="{12.5 * circle.scale}px" opacity={grown}><textPath href="#{id}-{circle.key}" startOffset="50%" text-anchor="middle">{circle.label}</textPath></text>
	{#if circle.rest}
		<path id="{id}-{circle.key}-rest" d={restPath} fill="none" stroke="none" />
		<text aria-hidden="true" style:font-size="{12.5 * circle.scale}px" opacity={grown}><textPath href="#{id}-{circle.key}-rest" startOffset="50%" text-anchor="middle">{' '}{circle.rest}</textPath></text>
	{/if}
{/snippet}

<style>
	circle {
		fill: color-mix(in oklab, var(--tint) 75%, transparent);
		fill: oklch(from var(--tint) calc(l + 0.12) calc(c * 1.3) h / 0.62);
		stroke: oklch(1 0 0 / 0.08);
		stroke-width: 1;
		mix-blend-mode: screen;
		transition:
			fill 300ms var(--ease-out),
			stroke 300ms var(--ease-out);
	}

	.lead circle {
		stroke: oklch(1 0 0 / 0.16);
	}

	.ring {
		transition: opacity 220ms var(--ease-out);
	}

	.dim {
		opacity: 0.28;
	}

	.interactive {
		cursor: pointer;
		outline: none;
	}

	@media (hover: hover) {
		.interactive:hover circle {
			stroke: oklch(1 0 0 / 0.3);
		}
	}

	.picked circle {
		stroke: oklch(1 0 0 / 0.3);
		stroke-width: 1.25;
	}

	/* Keyboard focus draws on the circle itself, since an outline around an SVG group is not drawn everywhere. */
	.interactive:focus-visible circle {
		stroke: var(--ink);
		stroke-width: 2;
	}

	text {
		font-size: 12.5px;
		letter-spacing: 0.01em;
		fill: var(--gray);
		transition: fill 300ms var(--ease-out);
	}

	.lead text {
		fill: var(--ink);
	}

	@media (forced-colors: active) {
		circle {
			fill: none;
			stroke: CanvasText;
		}

		text {
			fill: CanvasText;
		}
	}
</style>
