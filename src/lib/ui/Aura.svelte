<script lang="ts">
	/* ─────────────────────────────────────────────────────────
	 * AURA STORYBOARD
	 *
	 * A soft field of color behind the conversation, drawn by Paper's mesh gradient shader. It moves only while I am
	 * thinking, and it takes the colors of the pictures of the things you name.
	 *
	 *    0ms   the field shows the resting colors, still (a CSS gradient until the shader's first frame)
	 *   any    while I read or work out an answer, the field flows; when I am done it slows to rest (900ms)
	 *   any    when the pictures change, the colors move to the new ones (1400ms); the field flows meanwhile
	 *
	 * With reduced motion the field never flows; the colors still change, as a cross-fade of color only.
	 * ───────────────────────────────────────────────────────── */
	import { onMount } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import type { ShaderMount } from '@paper-design/shaders';
	import { css, mix, paletteOf, resting, type Rgb } from '#lib/aura.ts';
	import { TUNE } from '#lib/tune.svelte.ts';

	const FLOW = {
		settle: 900, // ms to slow to rest
		colors: 1400, // ms for the colors to move
		afterColors: 1600 // ms the field keeps flowing after a color change
	};

	let { urls, thinking }: { urls: string[]; thinking: boolean } = $props();

	$effect(() => {
		const shape = { u_distortion: TUNE.field.distortion, u_swirl: TUNE.field.swirl, u_scale: TUNE.field.scale };
		if (ready) mount?.setUniforms(shape);
	});

	let host: HTMLDivElement | undefined = $state();
	let mount: ShaderMount | null = null;
	let shown = $state<Rgb[]>([]);
	let ready = $state(false);
	let custom = $state(false);
	let speed = 0;
	let target = 0;
	let flowUntil = 0;
	let frame = 0;

	const uniforms = (colors: Rgb[]) => ({
		u_colors: colors.map((color) => [...color, 1]),
		u_colorsCount: colors.length,
		u_distortion: TUNE.field.distortion,
		u_swirl: TUNE.field.swirl,
		u_grainMixer: 0,
		u_grainOverlay: 0,
		u_fit: 2,
		u_scale: TUNE.field.scale,
		u_rotation: 0,
		u_offsetX: 0,
		u_offsetY: 0,
		u_originX: 0.5,
		u_originY: 0.5,
		u_worldWidth: 0,
		u_worldHeight: 0
	});

	onMount(() => {
		shown = resting();
		let gone = false;
		void import('@paper-design/shaders')
			.then(({ ShaderMount, meshGradientFragmentShader }) => {
				if (gone || !host) return;
				mount = new ShaderMount(host, meshGradientFragmentShader, uniforms(shown), undefined, 0, 2400, 1, 1920 * 1080);
				steer();
				requestAnimationFrame(() => (ready = true));
			})
			.catch(() => {
				mount = null;
			});
		return () => {
			gone = true;
			cancelAnimationFrame(frame);
			mount?.dispose();
		};
	});

	function steer() {
		cancelAnimationFrame(frame);
		let last = performance.now();
		frame = requestAnimationFrame(function step(now) {
			const flowing = !prefersReducedMotion.current && (thinking || now < flowUntil);
			target = flowing ? TUNE.field.speed : 0;
			const k = Math.min(1, (now - last) / FLOW.settle) * 3;
			last = now;
			speed += (target - speed) * Math.min(1, k);
			if (Math.abs(speed - target) < 0.004) speed = target;
			mount?.setSpeed(speed);
			if (speed !== target || flowing) frame = requestAnimationFrame(step);
		});
	}

	$effect(() => {
		void thinking;
		steer();
	});

	$effect(() => {
		const list = urls;
		let cancelled = false;
		void paletteOf(list).then((next) => {
			if (cancelled) return;
			const same = next.every((color, index) => color.every((channel, k) => Math.abs(channel - (shown[index]?.[k] ?? -1)) < 0.004));
			if (same) return;
			custom = true;
			const from = shown.map((color) => [...color] as Rgb);
			const start = performance.now();
			flowUntil = start + FLOW.colors + FLOW.afterColors;
			steer();
			const tween = (now: number) => {
				if (cancelled) return;
				const t = Math.min(1, (now - start) / FLOW.colors);
				const eased = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
				shown = next.map((color, index) => mix(from[index] ?? color, color, eased));
				const root = document.documentElement.style;
				shown.forEach((color, index) => root.setProperty(`--field-${index + 1}`, css(color)));
				mount?.setUniforms({ u_colors: shown.map((color) => [...color, 1]) });
				if (t < 1) requestAnimationFrame(tween);
			};
			requestAnimationFrame(tween);
		});
		return () => {
			cancelled = true;
		};
	});
</script>

<div
	class="aura"
	class:ready
	aria-hidden="true"
	style:--a={custom ? css(shown[0]) : undefined}
	style:--b={custom ? css(shown[1]) : undefined}
	style:--c={custom ? css(shown[2]) : undefined}
	style:--d={custom ? css(shown[3]) : undefined}
>
	<div class="field" bind:this={host}></div>
</div>

<style>
	.aura {
		--a: var(--aura-1);
		--b: var(--aura-2);
		--c: var(--aura-3);
		--d: var(--aura-4);
		position: absolute;
		inset: -1px;
		overflow: hidden;
		border-radius: inherit;
		background:
			radial-gradient(60% 70% at 15% 20%, var(--a), transparent 70%),
			radial-gradient(55% 60% at 85% 25%, var(--b), transparent 70%),
			radial-gradient(70% 70% at 80% 90%, var(--c), transparent 70%),
			radial-gradient(60% 60% at 20% 85%, var(--d), transparent 70%),
			var(--b);
	}

	.field {
		position: absolute;
		inset: 0;
		opacity: 0;
		transition: opacity 600ms var(--ease-out);
	}

	.ready .field {
		opacity: 1;
	}

	.field :global(canvas) {
		display: block;
		inline-size: 100%;
		block-size: 100%;
	}

	@media (forced-colors: active) {
		.aura {
			display: none;
		}
	}
</style>
