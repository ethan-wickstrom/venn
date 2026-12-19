<script lang="ts">
	/* A tuning panel for development only. It is imported behind `import.meta.env.DEV`, so neither it nor DialKit
	 * reaches the production bundle. Its values write into TUNE (lib/tune.svelte.ts); the controller is also on
	 * `window.dial`, so a test script can set values and film the result. Chosen values are copied back into
	 * tune.svelte.ts by hand. */
	import { DialRoot, createDialKitController } from 'dialkit/svelte';
	import { TUNE } from '#lib/tune.svelte.ts';

	const t = TUNE;
	const dial = createDialKitController(
		'Tune',
		{
			finale: {
				rowsAt: [t.finale.rowsAt, 0, 1000, 10],
				rowStep: [t.finale.rowStep, 0, 30, 1],
				rowEach: [t.finale.rowEach, 60, 800, 10],
				rowSize: [t.finale.rowSize, 2, 10, 0.5],
				rowInk: [t.finale.rowInk, 0.1, 1, 0.01],
				landAt: [t.finale.landAt, 0, 1500, 10]
			},
			morph: {
				leave: [t.morph.leave, 0, 800, 10],
				arriveAt: [t.morph.arriveAt, 0, 400, 10],
				arrive: [t.morph.arrive, 0, 900, 10],
				blur: [t.morph.blur, 0, 12, 0.5]
			},
			guess: {
				asking: [t.guess.asking, 16, 40, 1],
				full: [t.guess.full, 20, 48, 1],
				step: [t.guess.step, 0, 800, 10],
				growAt: [t.guess.growAt, 0, 800, 10]
			},
			halo: {
				breath: [t.halo.breath, 600, 4000, 50],
				low: [t.halo.low, 0, 0.5, 0.01],
				high: [t.halo.high, 0, 0.8, 0.01]
			},
			field: {
				speed: [t.field.speed, 0, 2, 0.01],
				distortion: [t.field.distortion, 0, 1, 0.01],
				swirl: [t.field.swirl, 0, 1, 0.01],
				scale: [t.field.scale, 0.5, 3, 0.01]
			}
		},
		{ defaultCollapsed: true }
	);

	$effect(() => {
		const values = dial.values;
		for (const group of Object.keys(values) as (keyof typeof TUNE)[]) Object.assign(TUNE[group], values[group]);
	});

	(window as unknown as { dial: typeof dial }).dial = dial;
</script>

<!-- @ts-expect-error dialkit 3.0.1 declares DialRoot's props with `$props<T>()`, which Svelte 5 removed, so the
     checker takes every prop without a default as required. Its own DialRoot.svelte.d.ts has them all optional. -->
<DialRoot position="bottom-right" theme="dark" />
