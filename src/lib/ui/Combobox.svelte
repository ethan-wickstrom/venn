<script lang="ts">
	/* ─────────────────────────────────────────────────────────
	 * TYPED EXAMPLE STORYBOARD
	 *
	 * `at` is ms after an example is pressed. Naming.svelte plays one of these per thing.
	 *
	 *    0ms   the text is typed into the input, one character every 100ms
	 *  120ms   after the name is typed, the suggestions are asked for, while the details are still being typed
	 *   end    the wanted suggestion is marked for 400ms, then picked
	 *   any    a key from the person stops the example and leaves the text as it is
	 *
	 * With reduced motion Naming.svelte names the things in one step and this never runs.
	 * ───────────────────────────────────────────────────────── */

	import * as Match from 'effect/Match';
	import { Live } from '#lib/machine.svelte.ts';
	import { arrowStep, combobox, queryOf, shown } from './combobox.ts';
	import type { Suggestion } from '#lib/contract.ts';
	import Initial from './Initial.svelte';

	/* ms without typing before the page asks for suggestions */
	const WAIT = 120;

	/* The typed example. It types as a person would, so the person sees what to do. */
	const DEMO = {
		/* ms between typed characters */
		key: 100,
		/* ms the suggestions stay up before the pick */
		look: 400,
		/* ms to wait for suggestions before picking without them */
		patience: 4000
	};

	let {
		label,
		placeholder,
		search,
		onpick,
		anchor
	}: {
		label: string;
		placeholder: string;
		search: (text: string, items: (items: ReadonlyArray<Suggestion>) => void, failed: () => void) => void;
		onpick: (item: Suggestion, cells: Array<string>) => void;
		anchor: `--${string}`;
	} = $props();

	const id = $props.id();
	let input: HTMLInputElement | undefined = $state();
	let listbox: HTMLUListElement | undefined = $state();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let generation = 0;

	const live = new Live(combobox<Suggestion>(), (effect, send) => {
		Match.value(effect).pipe(
			Match.tag('search', (effect) => {
				const request = ++generation;
				clearTimeout(timer);
				timer = setTimeout(() => search(effect.query,
					(items) => { if (request === generation) send({ _tag: 'found', query: effect.query, items }); },
					() => { if (request === generation) send({ _tag: 'failed', query: effect.query }); }), WAIT);
			}),
			Match.tag('unsearch', () => {
				generation++;
				clearTimeout(timer);
			}),
			Match.tag('reveal', (effect) => {
				listbox?.children[effect.at]?.scrollIntoView({ block: 'nearest' });
			}),
			Match.tag('pick', (effect) => {
				onpick(effect.item, effect.cells);
			}),
			Match.exhaustive
		);
	});
	const send = live.send;
	const box = $derived(live.state);

	const query = $derived(queryOf(box.text));
	const list = $derived(shown(box));
	const marked = $derived(list?.items[box.markedAt]);

	const fresh = (item: Suggestion): Array<string> =>
		item.shared.filter((fact) => !item.description.toLowerCase().includes(fact.toLowerCase()));

	export function focus(): void {
		input?.focus();
	}
	export function isEmpty(): boolean {
		return box.text === '';
	}
	export function holdsFocus(): boolean {
		return document.activeElement === input;
	}

	let demo = 0;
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
		generation++;
		demo++;
		clearTimeout(timer);
		cancelSleep();
	});

	export async function type(typed: string, wanted: Suggestion): Promise<boolean> {
		if (destroyed) return false;
		const mine = ++demo;
		cancelSleep();
		input?.focus();
		send({ _tag: 'typed', text: '' });
		for (const character of typed) {
			send({ _tag: 'typed', text: box.text + character });
			await sleep(DEMO.key);
			if (mine !== demo) return false;
		}
		for (let waited = 0; box.answer?.query !== query && waited < DEMO.patience; waited += 50) {
			await sleep(50);
			if (mine !== demo) return false;
		}
		generation++;
		const items = list?.items ?? [];
		let at = items.findIndex((item) => item.id === wanted.id);
		if (at < 0) {
			send({ _tag: 'found', query, items: [wanted, ...items] });
			at = 0;
		}
		send({ _tag: 'pointed', at });
		await sleep(DEMO.look);
		if (mine !== demo) return false;
		const item = list?.items.find((item) => item.id === wanted.id);
		if (!item) return false;
		send({ _tag: 'picked', item });
		return true;
	}

	function onkeydown(event: KeyboardEvent) {
		demo += 1;
		cancelSleep();
		if (event.isComposing) return;
		const arrow = arrowStep(event, !!list);
		if (event.key === 'Escape') send({ _tag: 'dismissed' });
		else if (arrow) {
			if (arrow.cancel) event.preventDefault();
			send({ _tag: 'stepped', by: arrow.by });
		}
	}

	function submit(event: SubmitEvent) {
		event.preventDefault();
		if (!query) return;
		if (marked) send({ _tag: 'picked', item: marked });
		else send({ _tag: 'retry' });
	}
</script>

<search>
	<form onsubmit={submit}>
		<label for="{id}-input" class="sr-only">{label}</label>
		<input
			bind:this={input}
			id="{id}-input"
			type="text"
			role="combobox"
			aria-expanded={!!list?.items.length}
			aria-controls={list?.items.length ? `${id}-list` : undefined}
			aria-autocomplete="list"
			aria-activedescendant={marked ? `${id}-${marked.id}` : undefined}
			autocomplete="off"
			autocorrect="off"
			autocapitalize="none"
			spellcheck="false"
			enterkeyhint="done"
			{placeholder}
			value={box.text}
			oninput={(event) => { demo++; cancelSleep(); send({ _tag: 'typed', text: event.currentTarget.value }); }}
			{onkeydown}
			onblur={() => send({ _tag: 'blurred' })}
			onfocus={() => send({ _tag: 'focused' })}
		/>
	</form>
	{#if query && !box.closed}
		<div
			class="popup"
			popover={CSS.supports('position-area', 'block-end') ? 'manual' : null}
			style:position-anchor={anchor}
			{@attach (popup) => {
				if (popup.popover) popup.showPopover();
			}}
		>
			{#if list && list.items.length > 0}
				<ul bind:this={listbox} id="{id}-list" role="listbox" aria-label="Suggestions">
					{#each list.items as item, at (item.id)}
						<!-- svelte-ignore a11y_click_events_have_key_events -->
						<li
							id="{id}-{item.id}"
							role="option"
							aria-selected={at === box.markedAt}
							onmousedown={(event) => event.preventDefault()}
							onpointermove={() => send({ _tag: 'pointed', at })}
							onclick={() => send({ _tag: 'picked', item })}
						>
							<Initial label={item.label} />
							<span class="words">
								<span class="name">{item.label}</span>
								{#if item.description}<span class="gray">{item.description}</span>{/if}
								{#if fresh(item).length > 0}
									<span class="shared">{fresh(item).join(', ')}</span>
								{/if}
							</span>
						</li>
					{/each}
				</ul>
			{/if}
			<p class="gray foot" role="status">
				{#if !box.answer}
					Searching for “{query}”…
				{:else if box.answer._tag === 'failed'}
					Search failed. Press Enter to retry or change the name.
				{:else if box.answer.items.length === 0}
					No new matches for “{query}”. Try another spelling or a shorter name.
				{:else}
					These match “{query}”.
				{/if}
			</p>
		</div>
	{/if}
</search>

<style>
	input {
		inline-size: 100%;
		min-block-size: 2.25rem;
		padding: 0.25rem 0.5rem;
		border: 0;
		background: none;
		font-size: max(1rem, 1em); /* at 16px or more, iOS does not zoom the page on focus */
	}

	input::placeholder {
		color: var(--gray);
		opacity: 1;
	}

	.popup {
		max-block-size: min(26rem, 60dvh);
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 0.375rem;
		border: 1px solid transparent;
		border-radius: 0.875rem;
		background: var(--card);
		box-shadow: var(--lift);
		transform-origin: top center;
	}

	.popup:popover-open {
		inset: auto;
		position-area: block-end;
		position-try-fallbacks: flip-block;
		inline-size: anchor-size(inline);
		max-block-size: min(26rem, 60dvh, max(100%, (100svh - anchor-size(block)) / 2) - 1rem);
		margin: 0.5rem 0;
		color: inherit;
	}

	.popup:not([popover]) {
		position: absolute;
		z-index: 3;
		inset-inline: 0;
		inset-block-start: calc(100% + 0.5rem);
	}

	@media (prefers-reduced-motion: no-preference) {
		.popup {
			animation: pop 180ms var(--ease-out) both;
		}
	}

	@keyframes pop {
		from {
			opacity: 0;
			scale: 0.97;
		}
	}

	li {
		display: flex;
		gap: 0.75rem;
		align-items: start;
		padding: 0.5rem 0.625rem;
		border-radius: 0.5rem;
		cursor: pointer;
		--disc: 2.25rem;
	}

	li[aria-selected='true'] {
		background: var(--wash);
	}

	.words {
		min-inline-size: 0;
	}

	.name {
		font-weight: var(--medium);
	}

	.name + .gray {
		margin-inline-start: 0.375rem;
	}

	.shared {
		display: block;
		font-size: 0.875rem;
	}

	.foot {
		margin: 0.375rem -0.375rem -0.375rem;
		padding: 0.5rem 1rem;
		border-block-start: var(--hair) solid var(--line);
		font-size: 0.875rem;
	}

	@media (forced-colors: active) {
		li[aria-selected='true'] {
			outline: 2px solid Highlight;
			outline-offset: -2px;
		}
		.popup {
			border-color: CanvasText;
		}
	}
</style>
