<script lang="ts">
	/* ─────────────────────────────────────────────────────────
	 * WORK STORYBOARD
	 *
	 * While the site reads, one line says what it is doing now and a short log says what it has done, with counts
	 * and times. `at` is ms after a reading step changes.
	 *
	 *    0ms   the finished step joins the log in the past tense, with its time (rises 3px, 250ms)
	 *    0ms   the live line changes immediately, at full contrast
	 *   loop   the three working dots pulse, one after another (1200ms)
	 *
	 * When reading ends, the log folds into one line that says how much was checked and how long it took.
	 * With reduced motion the dots hold still and lines change at once.
	 * ───────────────────────────────────────────────────────── */
	import * as Match from 'effect/Match';
	import { untrack } from 'svelte';
	import { Live } from '#lib/machine.svelte.ts';
	import { series } from '#lib/words.ts';
	import type { ReadStage, Status } from '#lib/contract.ts';
	import { work } from './work.ts';

	/* A line entering */
	const LINE = {
		/* px a new line rises from */
		rise: 3,
		/* ms to fade in and rise */
		enter: 250
	};

	let {
		status,
		examples,
		summary = $bindable('')
	}: {
		status: Status;
		examples: Array<string>;
		summary?: string;
	} = $props();
	const names = $derived(series(examples));

	const reader = new Live(work, (effect) => (summary = effect.text));
	const reading = $derived(reader.state._tag === 'reading' ? reader.state : null);

	$effect(() => {
		const stage = status.phase === 'reading' ? (status.read?.stage ?? 'start') : null;
		const things = Math.max(0, (status.read?.things ?? 0) - examples.length);
		const facts = status.read?.facts ?? 0;
		untrack(() => reader.send({ _tag: 'status', stage, things, now: performance.now(), names, facts }));
	});

	const began = $derived(reading?.began);
	let elapsed = $state(0);
	$effect(() => {
		const start = began;
		elapsed = 0;
		if (start === undefined) return;
		const timer = setInterval(() => (elapsed = Math.floor((performance.now() - start) / 1000)), 1000);
		return () => clearInterval(timer);
	});

	function doing(step: ReadStage): string {
		return Match.value(step).pipe(
			Match.when('start', () => `Looking up ${names}`),
			Match.when('things', () => 'Finding what they have in common'),
			Match.when('shared', () => 'Checking how common those similarities are'),
			Match.when('loading', () => 'Gathering possible matches'),
			Match.when('testing', () => reader.state.things === 0 ? 'Checking your examples' : `Checking ${reader.state.things.toLocaleString('en')} possible ${reader.state.things === 1 ? 'match' : 'matches'}`),
			Match.exhaustive
		);
	}

	const live = $derived(reading ? doing(reading.stage) : '');
	const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
</script>

{#if reading}
	<div class="work" style:--rise="{LINE.rise}px" style:--enter="{LINE.enter}ms">
		<div role="status">
			<p class="live"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span>{live}</span></p>
		</div>
		{#if reading.log.length}
			<details>
				<summary>Steps so far{#if elapsed >= 10}<span class="time" role="timer">&nbsp;· {elapsed} s elapsed</span>{/if}</summary>
				<ol class="log" aria-label="Steps so far">
					{#each reading.log as entry (entry.key)}
						<li><span>{entry.text}</span>{#if entry.ms >= 50}<span class="time">at {seconds(entry.ms)}</span>{/if}</li>
					{/each}
				</ol>
			</details>
		{:else if elapsed >= 10}
			<p class="time" role="timer">Waiting for information · {elapsed} s elapsed</p>
		{/if}
	</div>
{/if}

<style>
	.work {
		display: grid;
		gap: 0.5rem;
		font-size: 1rem;
		line-height: 1.5;
		color: var(--ink);
		overflow-wrap: anywhere;
	}

	.log {
		display: grid;
		gap: 0.5rem;
	}

	.log li,
	.live {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
	}

	.live {
		align-items: flex-start;
		font-size: 1.25rem;
		font-weight: 500;
		line-height: 1.35;
	}

	.log li {
		padding-inline-start: calc(0.875rem + 0.5rem);
		color: color-mix(in srgb, var(--ink) 65%, var(--gray));
	}

	.log .time {
		margin-inline-start: auto;
	}

	.time {
		font-family: var(--mono);
		font-size: 0.875rem;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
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

	summary {
		cursor: pointer;
		padding-block: 0.625rem;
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

		.log li {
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
