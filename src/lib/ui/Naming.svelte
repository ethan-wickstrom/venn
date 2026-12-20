<script lang="ts">
	/* ─────────────────────────────────────────────────────────
	 * NAMING STORYBOARD
	 *
	 * `at` is ms after the person picks a suggestion.
	 *
	 *    0ms   the thing lands as a chip: it fades in and rises 4px (160ms)
	 *    0ms   chips after a removed chip slide into its place (200ms)
	 *
	 * An example under "Try" plays the same thing by itself. `at` is ms after the press.
	 *
	 *    0ms   "Alien, 1979" is typed into the input, one character every 100ms
	 * 1150ms   the suggestions have answered, and Alien is marked for 400ms
	 * 1550ms   Alien lands as a chip
	 * 1800ms   "Blade Runner, 1982" is typed the same way, and the site starts
	 *
	 * With reduced motion the chips appear at once, and the example names both films in one step.
	 * ───────────────────────────────────────────────────────── */
	import { tick } from 'svelte';
	import { cubicOut } from 'svelte/easing';
	import { prefersReducedMotion } from 'svelte/motion';
	import { fly } from 'svelte/transition';
	import { cellsOf } from './combobox.ts';
	import type { Suggestion } from '#lib/contract.ts';
	import type { Page } from '#lib/page.svelte.ts';
	import { coverage, display, series } from '#lib/words.ts';
	import Combobox from './Combobox.svelte';
	import Initial from './Initial.svelte';

	const TIMING = {
		/* the picked thing appears as a chip */
		chipLands: 0,
		/* the pause between the example's two names */
		nextName: 250
	};

	/* A chip */
	const CHIP = {
		/* px a new chip rises from */
		rise: 4,
		/* ms to fade in and rise */
		land: 160
	};

	const step = (typed: string, id: `Q${number}`, label: string) => ({
		typed,
		thing: { id, label, description: '', shared: [] } satisfies Suggestion
	});
	const EXAMPLES = [
		{
			label: 'Alien and Blade Runner',
			steps: [
				step('Alien, 1979', 'Q103569', 'Alien'),
				step('Blade Runner, 1982', 'Q184843', 'Blade Runner')
			]
		},
		{
			label: 'Io and Europa',
			steps: [step('Io', 'Q3123', 'Io'), step('Europa', 'Q3143', 'Europa')]
		},
		{
			label: 'Lion and tiger',
			steps: [step('Lion', 'Q140', 'lion'), step('Tiger', 'Q19939', 'tiger')]
		}
	];

	let {
		page,
		missing = false,
		folded = false,
		closed = false
	}: { page: Page; missing?: boolean; folded?: boolean; closed?: boolean } = $props();

	let box: Combobox | undefined = $state();
	let open = $state(false);
	const compact = $derived(folded && !open && !missing && box?.isEmpty());

	let refoldTimer: ReturnType<typeof setTimeout> | undefined;
	let exampleRun = 0;
	let destroyed = false;
	let sleepTimer: ReturnType<typeof setTimeout> | undefined;
	let wakeSleep: (() => void) | undefined;

	function cancelSleep() {
		clearTimeout(sleepTimer);
		sleepTimer = undefined;
		const wake = wakeSleep;
		wakeSleep = undefined;
		wake?.();
	}

	async function unfold() {
		clearTimeout(refoldTimer);
		refoldTimer = undefined;
		open = true;
		await tick();
		if (!destroyed) box?.focus();
	}

	function refold(event: FocusEvent & { currentTarget: HTMLElement }) {
		const field = event.currentTarget;
		clearTimeout(refoldTimer);
		refoldTimer = setTimeout(() => {
			refoldTimer = undefined;
			if (!destroyed && !field.contains(document.activeElement) && box?.isEmpty()) open = false;
		}, 0);
	}

	const moving = $derived(!prefersReducedMotion.current);
	const phase = $derived(page.status.phase);
	const count = $derived(page.named.length);

	const placeholder = $derived(
		missing
			? 'Name what’s missing'
			: count === 0
				? 'Alien, 1979'
				: count === 1
					? 'Another thing on the same list'
					: 'Another thing on your list'
	);
	const shared = $derived(page.view.shared);
	const flagged = $derived(shared.some((fact) => fact.kind !== undefined));
	const broad = $derived(shared.find((fact) => (flagged ? fact.kind === true : true) && fact.label.startsWith('are ') && fact.count > 1000));
	const nothingNote = $derived(
		broad && count >= 2
			? `${series(page.named.map((thing) => thing.label))} ${broad.label}, and so are ${(broad.count - count).toLocaleString('en')} others. Name one more thing on your list.`
			: page.status.note
	);
	const sleep = (ms: number) =>
		new Promise<void>((resolve) => {
			cancelSleep();
			wakeSleep = resolve;
			sleepTimer = setTimeout(() => {
				sleepTimer = undefined;
				wakeSleep = undefined;
				resolve();
			}, ms);
		});

	$effect(() => () => {
		destroyed = true;
		exampleRun++;
		clearTimeout(refoldTimer);
		cancelSleep();
	});

	export function focus(): void {
		if (compact) void unfold();
		else box?.focus();
	}
	export function isIdle(): boolean {
		return !open && !!box && box.isEmpty() && (box.holdsFocus() || document.activeElement === document.body);
	}

	async function tryExample(example: (typeof EXAMPLES)[number]) {
		if (destroyed) return;
		const run = ++exampleRun;
		cancelSleep();
		if (!moving || !box) {
			page.begin(example.steps.map((entry) => ({ thing: entry.thing, cells: cellsOf(entry.typed) })));
			return;
		}
		for (const entry of example.steps) {
			if (run !== exampleRun || destroyed || !box) return;
			if (!(await box.type(entry.typed, entry.thing))) return;
			if (run !== exampleRun || destroyed) return;
			await sleep(TIMING.nextName);
			if (run !== exampleRun || destroyed) return;
		}
	}
</script>

<div class="naming" style:view-transition-name="naming">
	<h2 class="sr-only">Your things</h2>
	<!-- The named things and the input are one field, as in a list of recipients. A press on its empty part
	     puts the caret in the input. -->
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
	<div
		class="field"
		class:filled={count > 0}
		class:compact
		onclick={(event) => event.target === event.currentTarget && !compact && box?.focus()}
		onfocusin={() => {
			// Keep a field the user entered while the first question was waiting to mount.
			if (!folded && page.view.question && box?.holdsFocus()) open = true;
		}}
		onfocusout={refold}
	>
		{#if count > 0}
			<ul class="chips">
				{#each page.named as thing (thing.id)}
					<li in:fly={{ y: CHIP.rise, duration: moving ? CHIP.land : 0, delay: TIMING.chipLands, easing: cubicOut }}>
						<Initial label={thing.label} />
						<span class="name">{display(thing.label)}</span>
						<button type="button" class="tap" aria-label="Remove {thing.label}" onclick={() => page.unname(thing.id)}>
							<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M3 3l6 6m0-6l-6 6" /></svg>
						</button>
					</li>
				{/each}
			</ul>
		{/if}
		{#if compact && !closed}
			<button type="button" class="tap add" onclick={unfold}>
				<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M6 2v8M2 6h8" /></svg>Add a thing
			</button>
		{/if}
		<div class="input" hidden={compact}>
			<Combobox
				bind:this={box}
				anchor="--naming-field"
				label="Name a thing on your list"
				{placeholder}
				search={(text, items, failed) => page.search(text, items, failed)}
				onpick={(item, cells) => page.name(item, cells)}
			/>
		</div>
	</div>

	{#if phase === 'empty' && count === 0}
		<p class="try">
			<span class="gray" id="try">Try</span>
			{#each EXAMPLES as example (example.label)}
				<button type="button" class="tap" aria-describedby="try" onclick={() => tryExample(example)}>{example.label}</button>
			{/each}
		</p>
	{:else if phase === 'naming' && count === 1}
		<p class="gray">Name one more thing on the same list as {page.named[0]?.label}.</p>
	{:else if phase === 'nothing'}
		<p>{nothingNote}</p>
	{:else if phase === 'error'}
		<p role="alert">{page.status.note}</p>
	{/if}

	{#if coverage(page.view.status)}
		<p class="warning">{coverage(page.view.status)}</p>
	{/if}
	{#if page.recovered}
		<p role="status">I updated the list with information I couldn’t check earlier.</p>
	{/if}

</div>

<style>
	.warning {
		border-inline-start: 3px solid currentColor;
		padding-inline-start: 0.875rem;
		font-size: 1rem;
		line-height: 1.5;
	}

	.naming {
		display: grid;
		gap: 0.875rem;
	}

	.field {
		position: relative;
		z-index: 1;
		anchor-name: --naming-field;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.375rem;
		min-block-size: 3.5rem;
		padding: 0.5rem;
		border: 1px solid transparent; /* forced colors draw an edge where the shadow was */
		border-radius: var(--radius-inner);
		background: var(--glass);
		-webkit-backdrop-filter: blur(20px) saturate(1.5);
		backdrop-filter: blur(20px) saturate(1.5);
		box-shadow: var(--glass-edge);
		cursor: text;
		transition:
			background-color 180ms var(--ease-out),
			box-shadow 180ms var(--ease-out);
	}

	.input {
		flex: 1 1 13.5rem;
		min-inline-size: min(13.5rem, 100%);
	}

	.input[hidden] {
		display: none;
	}

	.field.compact {
		min-block-size: 0;
		padding: 0;
		background: none;
		-webkit-backdrop-filter: none;
		backdrop-filter: none;
		box-shadow: none;
		cursor: default;
	}

	.add {
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
		min-block-size: 2.375rem;
		padding: 0.25rem 0.875rem 0.25rem 0.75rem;
		border: 1px solid transparent;
		border-radius: calc(infinity * 1px);
		background: color-mix(in srgb, var(--glass) 70%, transparent);
		-webkit-backdrop-filter: blur(12px);
		backdrop-filter: blur(12px);
		box-shadow: var(--glass-edge);
		font-size: 0.9375rem;
		color: var(--gray);
		transition:
			scale 160ms var(--ease-out),
			background-color 140ms var(--ease-out),
			color 140ms var(--ease-out);
	}

	@media (hover: hover) {
		.add:hover {
			background: var(--glass-strong);
			color: var(--ink);
		}
	}

	.add:focus-visible {
		border-radius: calc(infinity * 1px);
	}

	.field:focus-within:not(.compact) {
		background: var(--glass-strong);
		box-shadow:
			var(--glass-edge),
			0 0 0 2px var(--ink);
	}

	.field :global(input:focus-visible) {
		outline: none;
	}

	.chips {
		display: contents;
	}

	.chips li {
		display: flex;
		max-inline-size: 100%;
		overflow-wrap: anywhere;
		align-items: center;
		gap: 0.25rem;
		min-block-size: 2.375rem;
		padding: 0.125rem 0.125rem 0.125rem 0.25rem;
		border-radius: 0.75rem;
		background: var(--card);
		box-shadow: var(--lift-small);
		cursor: default;
		--disc: 1.875rem;
	}

	.name {
		font-weight: var(--medium);
		letter-spacing: -0.01em;
	}

	.chips button {
		flex: none;
		display: grid;
		place-items: center;
		inline-size: 2rem;
		block-size: 2rem;
		border-radius: 0.5rem;
		color: var(--gray);
		cursor: pointer;
		transition:
			scale 160ms var(--ease-out),
			background-color 140ms var(--ease-out),
			color 140ms var(--ease-out);
	}

	@media (hover: hover) {
		.chips button:hover {
			color: var(--ink);
			background: var(--wash);
		}
	}

	svg {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.5;
		stroke-linecap: round;
	}

	.try {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.375rem;
		font-size: 0.875rem;
	}

	.try > span {
		margin-inline-end: 0.25rem;
	}

	.try button {
		min-block-size: 2.25rem;
		padding: 0.25rem 0.875rem;
		border: 1px solid transparent;
		border-radius: calc(infinity * 1px);
		background: color-mix(in srgb, var(--glass) 70%, transparent);
		-webkit-backdrop-filter: blur(12px);
		backdrop-filter: blur(12px);
		box-shadow: var(--glass-edge);
		transition:
			scale 160ms var(--ease-out),
			background-color 140ms var(--ease-out);
	}

	@media (hover: hover) {
		.try button:hover {
			background: var(--glass-strong);
		}
	}

	.try button:focus-visible {
		border-radius: calc(infinity * 1px);
	}

	@media (forced-colors: active) {
		.chips li {
			outline: 1px solid CanvasText;
		}

		.field:focus-within {
			outline: 2px solid Highlight;
			outline-offset: 1px;
		}
	}
</style>
