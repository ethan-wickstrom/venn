<script lang="ts">
	/* ─────────────────────────────────────────────────────────
	 * WORK STORYBOARD
	 *
	 * While the site reads, one line says what it is doing now and a short log says what it has done, with counts
	 * and times. `at` is ms after a reading step changes.
	 *
	 *    0ms   the finished step joins the log in the past tense, with its time (rises 3px, 250ms)
	 *    0ms   the live line changes to the next step (the same rise)
	 *   loop   the three working dots pulse, one after another (1200ms)
	 *
	 * When reading ends, the log folds into one line that says how much was checked and how long it took.
	 * With reduced motion the dots hold still and lines change at once.
	 * ───────────────────────────────────────────────────────── */
	import { untrack } from 'svelte';
	import { Live } from '#lib/machine.svelte.ts';
	import type { ReadStage, Status } from '#lib/contract.ts';
	import { work } from './work.ts';

	/* A line entering */
	const LINE = {
		rise: 3, // px a new line rises from
		enter: 250 // ms to fade in and rise
	};

	let {
		status,
		names,
		facts,
		summary = $bindable('')
	}: {
		status: Status;
		names: string;
		facts: number;
		summary?: string;
	} = $props();

	const reader = new Live(work, (effect) => (summary = effect.text));
	const reading = $derived(reader.state.t === 'reading' ? reader.state : null);

	$effect(() => {
		const stage = status.phase === 'reading' ? (status.read?.stage ?? 'start') : null;
		const things = status.read?.things ?? 0;
		untrack(() => reader.send({ t: 'status', stage, things, now: performance.now(), names, facts }));
	});

	function doing(step: ReadStage): string {
		switch (step) {
			case 'start':
				return `Reading what Wikidata records about ${names}`;
			case 'things':
				return 'Finding what they have in common';
			case 'shared':
				return `Counting the things that share each of ${facts === 1 ? 'the fact' : `the ${facts} facts`}`;
			case 'loading':
				return 'Gathering the things on the likeliest lists';
			case 'testing':
				return `Checking ${(status.read?.things || reader.state.things).toLocaleString('en')} things against what they share`;
		}
	}

	const live = $derived(reading ? doing(reading.stage) : '');
	const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
</script>

{#if reading}
	<div class="work" role="status" style:--rise="{LINE.rise}px" style:--enter="{LINE.enter}ms">
		<ol class="log" aria-label="Steps so far">
			{#each reading.log as entry (entry.key)}
				<li><span>{entry.text}</span>{#if entry.ms >= 50}<span class="time">{seconds(entry.ms)}</span>{/if}</li>
			{/each}
		</ol>
		{#key live}
			<p class="live"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span>{live}</span></p>
		{/key}
		{#if status.slow}<p class="slow">{status.slow}</p>{/if}
	</div>
{/if}

<style>
	.work {
		display: grid;
		gap: 0.25rem;
		font-size: 0.875rem;
		line-height: 1.45;
	}

	.log {
		display: grid;
		gap: 0.25rem;
	}

	.log li,
	.live {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
	}

	.live {
		align-items: flex-start;
	}

	.log li {
		padding-inline-start: calc(0.875rem + 0.5rem);
		color: var(--gray);
	}

	.time {
		margin-inline-start: auto;
		padding-inline-start: 1rem;
		font-family: var(--mono);
		font-size: 0.75rem;
		font-variant-numeric: tabular-nums;
		color: var(--gray);
		white-space: nowrap;
	}

	.live {
		color: var(--ink);
	}

	.dots {
		display: inline-flex;
		gap: 2px;
		align-self: flex-start;
		margin-block-start: calc((1lh - 3.5px) / 2);
		inline-size: 0.875rem;
		flex: none;
	}

	.dots i {
		inline-size: 3.5px;
		block-size: 3.5px;
		border-radius: 50%;
		background: var(--accent);
		opacity: 0.7;
	}

	.slow {
		margin-block-start: 0.5rem;
		font-size: 1rem;
		font-weight: 500;
	}

	@media (prefers-reduced-motion: no-preference) {
		.dots i {
			animation: lit 1200ms infinite;
		}

		.dots i:nth-child(2) {
			animation-delay: 200ms;
		}

		.dots i:nth-child(3) {
			animation-delay: 400ms;
		}

		.log li,
		.live {
			animation: enter var(--enter) var(--ease-out) both;
		}
	}

	@keyframes lit {
		0%,
		50%,
		100% {
			opacity: 0.3;
			animation-timing-function: cubic-bezier(0.33, 0, 0.67, 1);
		}
		25% {
			opacity: 0.85;
			animation-timing-function: cubic-bezier(0.33, 0, 0.67, 1);
		}
	}

	@keyframes enter {
		from {
			opacity: 0;
			translate: 0 var(--rise);
		}
	}

	@media (forced-colors: active) {
		.dots i {
			background: CanvasText;
		}
	}
</style>
