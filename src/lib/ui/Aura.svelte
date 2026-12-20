<script lang="ts">
	import { onMount } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import type { ShaderMount } from '@paper-design/shaders';
	import { resting, type Rgb } from '#lib/aura.ts';
	import { TUNE } from '#lib/tune.svelte.ts';

	let { thinking }: { thinking: boolean } = $props();

	$effect(() => {
		const shape = { u_distortion: TUNE.field.distortion, u_swirl: TUNE.field.swirl, u_scale: TUNE.field.scale };
		if (ready) mount?.setUniforms(shape);
	});

	let host: HTMLDivElement | undefined = $state();
	let mount: ShaderMount | null = null;
	let ready = $state(false);
	let speed = 0;
	let target = 0;
	let frame = 0;

	const uniforms = (colors: Array<Rgb>) => ({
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
		let gone = false;
		let readyFrame = 0;
		void import('@paper-design/shaders')
			.then(({ ShaderMount, meshGradientFragmentShader }) => {
				if (gone || !host) return;
				mount = new ShaderMount(host, meshGradientFragmentShader, uniforms(resting()), undefined, 0, 2400, 1, 1920 * 1080);
				steer();
				readyFrame = requestAnimationFrame(() => {
					readyFrame = 0;
					ready = true;
				});
				return null;
			})
			.catch(() => {
				mount = null;
			});
		return () => {
			gone = true;
			cancelAnimationFrame(readyFrame);
			cancelAnimationFrame(frame);
			mount?.dispose();
		};
	});

	function steer() {
		cancelAnimationFrame(frame);
		let last = performance.now();
		frame = requestAnimationFrame(function step(now) {
			const flowing = !prefersReducedMotion.current && thinking;
			target = flowing ? TUNE.field.speed : 0;
			const k = Math.min(1, (now - last) / 900) * 3;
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
</script>

<div
	class="aura"
	class:ready
	aria-hidden="true"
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
