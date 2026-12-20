<script lang="ts">
	import * as Effect from 'effect/Effect';
	import { mount, onMount, tick, unmount, untrack } from 'svelte';
	import { startBrowserHost } from '#lib/browser.ts';
	import { still } from '#lib/motion.ts';
	import { Page, type Address } from '#lib/page.svelte.ts';
	import { opening } from '#lib/source.ts';
	import { closedConnection, type RunningPageHost } from '#lib/start.ts';
	import Guess from '#lib/ui/Guess.svelte';
	import Naming from '#lib/ui/Naming.svelte';
	import Preview from '#lib/ui/Preview.svelte';
	import Aura from '#lib/ui/Aura.svelte';
	import { accepted } from '#lib/view.ts';
	import type { Outside } from '#lib/ui/notice.svelte.ts';
	import Question from '#lib/ui/Question.svelte';
	import Shared from '#lib/ui/Shared.svelte';
	import Reading from '#lib/ui/Reading.svelte';
	import Table from '#lib/ui/Table.svelte';
	import Work from '#lib/ui/Work.svelte';
	import { announcement } from '#lib/words.ts';

	let host: RunningPageHost | undefined;

	const address: Address = {
		read: () => host?.address.read() ?? '',
		write: (fragment) => { host?.address.write(fragment); },
		href: () => host?.address.href() ?? ''
	};

	const page = new Page(() => (host === undefined ? closedConnection() : host.connect()), address);

	let naming: Naming | undefined = $state();
	let question: Question | undefined = $state();
	let others = $state(false);
	let missing = $state(false);
	let notQuite = $state(false);
	let summary = $state('');
	let spoken = $state('');
	let lastSpoken = '';

	const ready = $derived(page.guess !== undefined && page.view.status.phase !== 'reading');
	let entered = $state(untrack(() => ready));
	const started = $derived(ready && entered);
	$effect(() => {
		const next = ready;
		untrack(() => {
			if (next === entered) return;
			const swap = async () => {
				entered = ready;
				if (import.meta.env.DEV) performance.mark('question-entry', { detail: { entered, hidden: document.hidden } });
				await tick();
			};
			if (!next || !document.startViewTransition || still() || document.hidden) return void swap();
			const transition = document.startViewTransition(swap);
			void transition.ready.catch((error: unknown) => {
				// A hidden tab can skip the animation, but the update must still succeed.
				if (document.hidden && error instanceof DOMException && error.name === 'InvalidStateError')
					return transition.updateCallbackDone;
				throw error;
			});
		});
	});
	const blank = $derived(page.named.length === 0 && !started);
	let slow = $state(false);
	$effect(() => {
		if (!page.pending) {
			slow = false;
			return;
		}
		const timer = setTimeout(() => (slow = true), 400);
		return () => clearTimeout(timer);
	});
	const thinking = $derived(page.view.status.phase === 'reading' || slow);

	onMount(() => {
		const running = startBrowserHost();
		host = running;
		running.run(
			opening(running.address.read()).pipe(
				Effect.flatMap((how) => Effect.interruptible(Effect.sync(() => { page.start(how); })))
			)
		);
		if (import.meta.env.DEV) {
			window.listPage = page;
			running.run(
				Effect.scoped(Effect.gen(function*() {
					const { default: Dials } = yield* Effect.tryPromise(() => import('#lib/ui/Dials.svelte'));
					yield* Effect.acquireRelease(
						Effect.sync(() => mount(Dials, { target: document.body })),
						(dials) => Effect.ignore(Effect.tryPromise(() => unmount(dials)))
					);
					yield* Effect.never;
				})).pipe(Effect.ignore)
			);
		}
		return () => {
			page.stop();
			running.close();
			if (host === running) host = undefined;
			if (import.meta.env.DEV && window.listPage === page) delete window.listPage;
		};
	});

	/** One polite live region for the whole page. A repeated message gets a no-break space, or VoiceOver skips it. */
	function say(message: string) {
		spoken = message === lastSpoken ? `${message}\u00A0` : message;
		lastSpoken = spoken;
	}

	const outside: Outside = {
		say,
		run: (slot, effect) => { host?.runNotice(slot, effect); },
		cancel: (slot) => { host?.cancelNotice(slot); },
		save: (filename, csv) => { host?.saveCsv(filename, csv); }
	};

	$effect.pre(() => {
		if (page.pending || page.view.status.phase === 'error') {
			spoken = '';
			lastSpoken = '';
		}
	});

	$effect(() => {
		const beat = page.beat;
		if (beat === 0) return;
		untrack(() => {
			missing = false;
			notQuite = false;
			if (page.view.status.phase === 'error') return;
			const message = page.restarted && page.commands.length === 0 ? RESTARTED : announcement(page.view);
			void tick().then(() => {
				if (page.beat === beat && !page.pending && page.view.status.phase !== 'error') say(message);
				return null;
			});
		});
	});

	let hadQuestion = false;
	$effect(() => {
		// The view transition can mount the card a frame after the engine publishes its question.
		const has = !!question && page.view.question !== null;
		void page.beat;
		untrack(() => {
			if (has && !hadQuestion && page.beat > 0 && naming?.isIdle()) question?.focus();
			hadQuestion = has;
		});
	});

	const RESTARTED = 'Started over. Undo is beside the opening line.';
	function startOver() {
		page.restart();
		void tick().then(() => {
			naming?.focus();
			return null;
		});
	}

	function undo() {
		page.undoRestart();
		say('Your list is back.');
	}

	function askMissing() {
		missing = true;
		naming?.focus();
	}

	function showOthers() {
		others = page.view.lists.some((list) => list.key !== page.view.guess);
		notQuite = true;
	}
</script>

<main class:started>
	<div class="cards">
		<section class="stage" aria-label="Your list and my questions">
			<Aura {thinking} />
			<div class="talk">
				<header>
					<h1>
						Think of a list anyone could look up.
						<span class="then">Name two things on it, and I’ll guess the rest.</span>
					</h1>
					{#if page.commands.length > 0}
						<button type="button" class="press restart" onclick={startOver}>Start over</button>
					{:else if page.restarted}
						<p class="restart">Started over. <button type="button" class="press" onclick={undo}>Undo</button></p>
					{/if}
				</header>

				{#if page.unread}
					<p>I couldn’t read the list saved in this page’s address, so I started a new one.</p>
				{/if}

				<Naming
					bind:this={naming}
					{page}
					{missing}
					folded={started}
					closed={accepted(page.view)}
				/>
				{#if started}
					<Question bind:this={question} {page} onmissing={askMissing} onnotquite={showOthers} {outside} />
				{/if}
			</div>
		</section>

		<section class="list" class:waiting={blank} class:one={!started && page.named.length === 1 && page.view.status.phase !== 'reading'} class:started>
			{#if blank}
				<Preview />
			{:else}
				<div class="head" class:split={started}>
					{#if started}
						<div class="said">
							<Guess {page} />
							<Shared {page} />
							{#if notQuite}
								<p role="status">{page.view.lists.length === 1 ? 'I found no other lists. Add an example or change an answer.' : 'You can also remove rows that don’t belong.'}</p>
							{/if}
						</div>
					{/if}
					<div class="draw">
						{#key page.named.map((thing) => thing.id).join()}
							<Reading {page} bind:open={others} />
							<Work status={page.status} examples={page.named.map((thing) => thing.label)} bind:summary />
						{/key}
					</div>
				</div>
				{#if started}
					<Table {page} {outside} {summary} />
				{/if}
			{/if}
		</section>
	</div>

	<footer class="gray">
		<span>Based on <a href="https://www.wikidata.org/" target="_blank" rel="noreferrer">Wikidata</a> and
			<a href="https://en.wikipedia.org/" target="_blank" rel="noreferrer">Wikipedia</a>.</span>
	</footer>

	<p class="sr-only" role="status">{page.pending ? '' : spoken}</p>
</main>

<style>
	main {
		display: grid;
		gap: 1rem;
		align-content: start;
		min-block-size: 100dvh;
		--edge: clamp(0.5rem, 3vw, 4rem);
		--top: clamp(0.5rem, 3.5vh, 2rem);
		max-inline-size: 96rem;
		margin-inline: auto;
		padding: var(--top) var(--edge) calc(1rem + var(--stuck-bottom, 0px));
	}

	.cards {
		display: grid;
		gap: 6px;
		min-inline-size: 0;
	}

	.cards {
		--pad: clamp(1.25rem, 3vw, 2.25rem);
	}

	.stage,
	.list {
		position: relative;
		min-inline-size: 0;
		border: 1px solid transparent; /* forced colors draw an edge where the ring was */
		border-radius: var(--radius-card);
		box-shadow: var(--shadow-border);
	}

	.stage {
		z-index: 1;
		--gray: color-mix(in srgb, var(--ink) 80%, transparent);
		--mark: color-mix(in srgb, var(--ink) 64%, transparent);
	}

	.talk {
		position: relative;
		display: grid;
		gap: 1.5rem;
		align-content: start;
		min-inline-size: 0;
		padding: var(--pad);
	}

	.list {
		padding: var(--pad);
		background: var(--card);
	}

	.list {
		container: list / inline-size;
	}

	.head {
		display: grid;
		gap: 1.5rem;
		margin-block-end: clamp(1.5rem, 3vw, 2.25rem);
	}

	.draw {
		display: grid;
		justify-items: center;
		gap: 1rem;
		min-inline-size: 0;
	}

	.list:not(.started) {
		display: grid;
	}

	.head:not(.split) {
		align-self: center;
		margin-block-end: 0;
	}

	.head:not(.split) :global(.reading) {
		max-inline-size: 30rem;
	}

	.head:not(.split) :global(.work) {
		justify-self: center;
		inline-size: min(100%, 26rem);
	}

	.said {
		display: grid;
		gap: 1rem;
		align-content: start;
		max-inline-size: 40rem;
	}

	@container list (inline-size >= 38rem) {
		.head.split {
			grid-template-columns: minmax(18rem, 1fr) minmax(0, min(50%, 26.25rem));
			align-items: start;
		}
	}

	header {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: 0.25rem 1.5rem;
	}

	h1 {
		view-transition-name: stage-title;
		max-inline-size: 16em;
		font-size: var(--display);
		font-weight: var(--display-weight);
		line-height: 1.1;
		letter-spacing: -0.025em;
		text-wrap: balance;
	}

	.then {
		color: var(--gray-large);
	}

	.started h1 {
		max-inline-size: none;
		font-size: 0.9375rem;
		font-weight: var(--regular);
		line-height: 1.5;
		letter-spacing: 0;
		color: var(--gray);
	}

	.started .then {
		position: absolute;
		inline-size: 1px;
		block-size: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	.restart {
		font-size: 0.9375rem;
		color: var(--gray);
	}

	footer {
		display: flex;
		align-items: center;
		gap: 1rem;
		padding-inline: 0.5rem;
		font-size: 0.875rem;
	}

	@media (width >= 60em) {
		.cards {
			grid-template-columns: minmax(0, clamp(24rem, 36vw, 32rem)) minmax(0, 1fr);
			align-items: start;
		}

		.stage {
			position: sticky;
			inset-block-start: var(--top);
			block-size: calc(100dvh - 2 * var(--top) - 2.5rem);
			min-block-size: 32rem;
		}

		.talk {
			block-size: 100%;
			max-block-size: 100%;
			overflow-y: auto;
			overscroll-behavior: contain;
		}

		.started .talk {
			display: flex;
			flex-direction: column;
		}

		.started .talk > :global(.naming) {
			margin-block-start: auto;
		}

		.list {
			block-size: calc(100dvh - 2 * var(--top) - 2.5rem);
			min-block-size: 32rem;
			overflow-y: auto;
			overscroll-behavior: contain;
		}
	}

	@media (width >= 60em) and (prefers-reduced-motion: no-preference) {
		@supports (animation-timeline: scroll()) {
			.talk {
				--fade-size: 2.5rem;
				scroll-padding-block: var(--fade-size);
				mask:
					linear-gradient(black, black) no-clip subtract,
					linear-gradient(to bottom, black, transparent) 0 0 / 100% var(--fade-start) no-repeat no-clip,
					linear-gradient(to bottom, transparent, black) 0 100% / 100% var(--fade-end) no-repeat no-clip;
				animation:
					reveal-fade-start linear both,
					hide-fade-end linear both;
				animation-timeline: scroll(self block);
				animation-range:
					0 var(--fade-size),
					calc(100% - var(--fade-size)) 100%;
			}

			.list {
				--fade-size: 3rem;
				scroll-padding-block-end: var(--fade-size);
				mask:
					linear-gradient(black, black) no-clip subtract,
					linear-gradient(to bottom, transparent, black) 0 100% / 100% var(--fade-end) no-repeat no-clip;
				animation: hide-fade-end linear both;
				animation-timeline: scroll(self block);
				animation-range: calc(100% - var(--fade-size)) 100%;
			}
		}
	}

	@keyframes reveal-fade-start {
		to {
			--fade-start: var(--fade-size);
		}
	}

	@keyframes hide-fade-end {
		from {
			--fade-end: var(--fade-size);
		}
	}

	@media (width < 60em) {
		.list.one {
			display: none;
		}

		main:not(.started) .stage {
			min-block-size: 22rem;
		}
	}

	@media (width < 50em) {
		.stage,
		.list {
			border-radius: calc(var(--radius-inner) + var(--pad));
		}
	}
</style>
