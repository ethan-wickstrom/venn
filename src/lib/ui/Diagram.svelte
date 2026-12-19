<script lang="ts">
	/* ─────────────────────────────────────────────────────────
	 * DIAGRAM STORYBOARD
	 *
	 * Lists drawn as circles that overlap where they agree. Your examples sit in the middle, where every list meets;
	 * the thing being asked about sits in the region of exactly the lists that hold it.
	 *
	 *    0ms   circles open from nothing (520ms); a list that drops out closes; sizes follow chances
	 *    0ms   a thing you said yes to springs into the middle and loses its accent ring (560ms)
	 *    0ms   a thing you said no to drops out: it falls 14px and fades (240ms)
	 *  200ms   the next thing asked pops in from 60% of its size, with a small overshoot (420ms)
	 *   any    pointing at Yes or No previews the answer: the lists it would rule out fade back, and the thing leans
	 *          toward the middle or away from it (220ms)
	 *   any    while I read, three rings breathe out from your examples, the light passing outward (1600ms a breath);
	 *          when the first lists are drawn the outer two fade (300ms) and the inner one breathes on
	 *
	 * The finale, when you confirm your list (`at` is ms after the confirming answer lands):
	 *
	 *    0ms   the other circles close (200ms); the winner grows to hold everything (520ms)
	 *  250ms   the rest of the list fills the circle as small squares, from the middle outward, 6ms apart (each 260ms)
	 *
	 * With reduced motion every change is immediate.
	 * ───────────────────────────────────────────────────────── */
	import { fade } from 'svelte/transition';
	import { ASKED, AVATAR, BOX, circles, cluster, common, fill, placeFor, type Shape, type Thing } from '#lib/reading.ts';
	import { thumbnail } from '#lib/view.ts';
	import { TUNE } from '#lib/tune.svelte.ts';
	import Ring from './Ring.svelte';

	let {
		lists,
		guess,
		yours,
		asked = null,
		aim = null,
		selected = null,
		still,
		interactive = false,
		showOdds = false,
		label = '',
		thinking = false,
		rows = 0,
		refused = [],
		onchoose,
		onpoint
	}: {
		lists: Shape[];
		guess: string | null;
		yours: Thing[];
		asked?: (Thing & { on: string[] }) | null;
		aim?: 'yes' | 'no' | null;
		selected?: string | null;
		still: boolean;
		interactive?: boolean;
		showOdds?: boolean;
		label?: string;
		thinking?: boolean;
		rows?: number;
		refused?: Thing[];
		onchoose?: (key: string) => void;
		onpoint?: (key: string | null) => void;
	} = $props();

	const id = $props.id();
	const MOST = 9; // examples drawn in the middle

	const HALO = [
		{ out: 0, weight: 1 },
		{ out: 26, weight: 0.62 },
		{ out: 56, weight: 0.34 }
	];

	const FINALE = {
		most: 160 // rows drawn at most; a longer list fills the circle as densely
	};

	const shown = $derived(circles(lists, guess));
	const middle = $derived(common(shown));
	const block = $derived(cluster(Math.min(yours.length, MOST), middle));
	const spot = $derived.by(() => {
		if (!asked) return null;
		const point = placeFor(shown, new Set(asked.on), Math.ceil(Math.min(yours.length, MOST) / 3), middle);
		const lean = aim === 'yes' ? 0.22 : aim === 'no' ? -0.14 : 0;
		return { x: point.x + (middle.x - point.x) * lean, y: point.y + (middle.y - point.y) * lean };
	});
	const ruledOut = $derived.by(() => {
		if (!asked || !aim) return new Set<string>();
		const on = new Set(asked.on);
		return new Set(shown.filter((circle) => (aim === 'yes' ? !on.has(circle.key) : on.has(circle.key))).map((circle) => circle.key));
	});

	const filled = $derived.by(() => {
		if (rows <= 0 || shown.length !== 1) return [];
		const avoid = block.map((point) => ({ ...point, r: AVATAR + 9 }));
		return fill(shown[0], Math.min(FINALE.most, Math.max(0, rows - yours.length)), avoid);
	});
	const settle = (_node: Element, { index }: { index: number }) =>
		still
			? { duration: 0 }
			: {
					delay: TUNE.finale.rowsAt + index * TUNE.finale.rowStep,
					duration: TUNE.finale.rowEach,
					css: (t: number) => `opacity: ${t}; scale: ${0.2 + 0.8 * springy(t)}`
				};

	const OUTSIDE = [Math.PI, 0, Math.PI - 0.34, 0.34, Math.PI + 0.34, -0.34];
	const outside = $derived.by(() => {
		if (shown.length !== 1) return [];
		const circle = shown[0];
		const held = new Set([...yours.map((thing) => thing.id), asked?.id]);
		return refused
			.filter((thing) => !held.has(thing.id))
			.slice(0, OUTSIDE.length)
			.map((thing, index) => {
				const reach = circle.r + AVATAR + 9;
				return { ...thing, x: circle.x + Math.cos(OUTSIDE[index]) * reach, y: circle.y + Math.sin(OUTSIDE[index]) * reach };
			});
	});

	const things = $derived([
		...yours.slice(0, MOST).map((thing, index) => ({ ...thing, x: block[index].x, y: block[index].y, asked: false, refused: false })),
		...(asked && spot && !yours.some((thing) => thing.id === asked.id) ? [{ ...asked, ...spot, asked: true, refused: false }] : []),
		...outside.map((thing) => ({ ...thing, asked: false, refused: true }))
	]);

	const pop = (_node: Element) =>
		still ? { duration: 0 } : { delay: 200, duration: 420, css: (t: number) => `opacity: ${Math.min(1, t * 2)}; scale: ${0.6 + 0.4 * springy(t)}` };
	const drop = (_node: Element) =>
		still ? { duration: 0 } : { duration: 240, css: (t: number, u: number) => `opacity: ${t}; translate: 0 ${u * 14}px` };
	const springy = (t: number) => 1 - Math.cos(t * Math.PI * 2.2) * Math.exp(-6 * t);
	const initial = (label: string) => (label.replace(/^(the|a|an)\s+/i, '').match(/[\p{L}\p{N}]/u)?.[0] ?? '·').toUpperCase();
</script>

{#if shown.length > 0 || yours.length > 0}
	<figure class="diagram" class:interactive role={interactive ? 'group' : 'img'} aria-label={label || undefined}>
		<svg viewBox="0 0 {BOX.width} {BOX.height}" aria-hidden={interactive ? undefined : 'true'}>
			{#each shown as circle, index (circle.key)}
				<g out:fade={{ duration: still ? 0 : 200 }}>
					<Ring
						{circle}
						{id}
						{still}
						tint={index + 1}
						{interactive}
						{showOdds}
						dim={ruledOut.has(circle.key) || (selected !== null && selected !== circle.key)}
						picked={selected === circle.key}
						{onchoose}
						{onpoint}
					/>
				</g>
			{/each}
			<defs>
				<clipPath id="{id}-round" clipPathUnits="objectBoundingBox"><circle cx="0.5" cy="0.5" r="0.5" /></clipPath>
			</defs>
			{#if thinking && yours.length > 0}
				<g class="halo" style:--breath="{TUNE.halo.breath}ms" style:--low={TUNE.halo.low} style:--high={TUNE.halo.high} aria-hidden="true">
					{#each shown.length === 0 ? HALO : HALO.slice(0, 1) as ring, index (index)}
						<circle
							cx={middle.x}
							cy={middle.y}
							r={AVATAR * 2 + 7 * Math.min(3, yours.length) + ring.out}
							style:--weight={ring.weight}
							style:animation-delay="{index * TUNE.halo.breath * 0.16}ms"
							out:fade={{ duration: still ? 0 : 300 }}
						/>
					{/each}
				</g>
			{/if}
			<g class="rows" aria-hidden="true">
				{#each filled as point, index (index)}
					<rect class="row" x={point.x - TUNE.finale.rowSize / 2} y={point.y - TUNE.finale.rowSize / 2} width={TUNE.finale.rowSize} height={TUNE.finale.rowSize} fill-opacity={TUNE.finale.rowInk} in:settle={{ index }} />
				{/each}
			</g>
			<g class="things" aria-hidden="true">
				{#each things as thing (thing.id)}
					{@const size = thing.asked ? ASKED : AVATAR}
					<g class="thing" class:asked={thing.asked} class:refused={thing.refused} class:still class:aiming={thing.asked && aim !== null} style:transform="translate({thing.x}px, {thing.y}px)">
						<g in:pop out:drop>
							<circle class="disc" r={size} />
							{#if !thing.image}
								<text class="initial" dy="0.35em" text-anchor="middle" font-size={size * 1.05}>{initial(thing.label)}</text>
							{:else}
								<image
									href={thumbnail(thing.image, 60)}
									x={-size}
									y={-size}
									width={size * 2}
									height={size * 2}
									preserveAspectRatio="xMidYMid slice"
									clip-path="url(#{id}-round)"
								/>
							{/if}
							<circle class="ring-mark" r={size + 2.5} />
							{#if thing.asked}
								<text class="name" y={size + 17} text-anchor="middle">{thing.label}?</text>
							{:else if thing.refused}
								<text class="name quiet" y={size + 15} text-anchor="middle">{thing.label}</text>
							{/if}
						</g>
					</g>
				{/each}
			</g>
		</svg>
	</figure>
{/if}

<style>
	.diagram {
		margin: 0;
		inline-size: 100%;
		max-inline-size: 26.25rem;
	}

	svg {
		display: block;
		inline-size: 100%;
		block-size: auto;
		overflow: visible;
		isolation: isolate;
	}

	.disc {
		fill: var(--ink);
	}

	.ring-mark {
		fill: none;
		stroke: color-mix(in srgb, var(--ink) 85%, transparent);
		stroke-width: 1.5;
		transition: stroke 300ms var(--ease-out);
	}

	.asked .ring-mark {
		stroke: var(--accent);
		stroke-width: 2.5;
	}

	.asked .disc {
		fill: var(--accent);
	}

	.initial {
		font-weight: var(--medium);
		fill: var(--card);
		pointer-events: none;
	}

	.refused .disc {
		fill: var(--card);
	}

	.refused .initial {
		fill: var(--gray);
	}

	.refused image {
		opacity: 0.45;
		filter: grayscale(1);
	}

	.refused .ring-mark {
		stroke: color-mix(in srgb, var(--ink) 30%, transparent);
		stroke-dasharray: 2 2.5;
	}

	@media (prefers-reduced-motion: no-preference) {
		.thing:not(.still) {
			transition: transform 560ms var(--ease-out);
			transition: transform 560ms linear(0, 0.45 15%, 1.06 35%, 0.98 55%, 1.01 75%, 1);
		}

		.thing.aiming:not(.still) {
			transition: transform 220ms var(--ease-out);
		}
	}

	.halo circle {
		fill: none;
		stroke: oklch(1 0 0 / 0.14);
		stroke-width: 1;
		animation: breathe var(--breath, 1600ms) ease-in-out infinite backwards;
	}

	@keyframes breathe {
		0%,
		100% {
			stroke: oklch(1 0 0 / calc(var(--low, 0.06) * var(--weight, 1)));
		}
		50% {
			stroke: oklch(1 0 0 / calc(var(--high, 0.22) * var(--weight, 1)));
		}
	}

	.row {
		fill: var(--ink);
		transform-box: fill-box;
		transform-origin: center;
	}

	.things {
		pointer-events: none;
	}

	.name {
		font-size: 12.5px;
		font-weight: var(--medium);
		fill: var(--ink);
		paint-order: stroke;
		stroke: color-mix(in srgb, var(--card) 85%, transparent);
		stroke-width: 4px;
		stroke-linejoin: round;
	}

	.name.quiet {
		font-size: 11.5px;
		font-weight: var(--regular);
		fill: var(--gray);
	}

	@media (forced-colors: active) {
		.disc,
		.ring-mark {
			fill: none;
			stroke: CanvasText;
		}

		.asked .ring-mark {
			stroke: Highlight;
		}

		.name {
			fill: CanvasText;
		}
	}
</style>
