<script lang="ts">
	/* ─────────────────────────────────────────────────────────
	 * TABLE STORYBOARD
	 *
	 * `at` is ms after a new View lands.
	 *
	 *    0ms   the counts above the table roll to their new values (Count)
	 *    0ms   rows move to their new places, 2ms per pixel, 150 to 270ms. A row that became sure travels from
	 *          Maybe up into Sure, and the group headers move with their groups
	 *    0ms   a row's square swaps: hollow for maybe, filled for sure (300ms, Jakub Krehel's icon swap)
	 *    0ms   rows the answer ruled out fade and fold to nothing (200ms)
	 *  200ms   rows that became sure flash once (400ms)
	 *  280ms   the folded rows are taken off the page
	 *   any    a new View starts the rows from where they are on screen
	 *
	 * An answer from the keyboard moves no row: they take their places at once, and only the squares swap. With
	 * reduced motion ruled-out rows are gone at once, nothing moves and nothing flashes. The squares, the words
	 * read aloud on each changed row and the change line say what happened.
	 * ───────────────────────────────────────────────────────── */
	import { flip } from 'svelte/animate';
	import { prefersReducedMotion } from 'svelte/motion';
	import { easeInOut, moveMs, reveal, swap } from '#lib/motion.ts';
	import { tick, untrack } from 'svelte';
	import type { Column, Zone } from '#lib/contract.ts';
	import type { Page, ShownRow } from '#lib/page.svelte.ts';
	import { author, filePage } from '#lib/view.ts';
	import { display, groupLabel, nameHead, phrase, sentenceCase } from '#lib/words.ts';
	import Count from './Count.svelte';
	import { composing } from './keys.ts';
	import { Notice, type Outside } from './notice.svelte.ts';
	import Picture from './Picture.svelte';
	import { TIMING as ANSWER } from './storyboard.ts';
	import { unfold } from './unfold.ts';

	const TIMING = {
		rowsMove: ANSWER.rowsMove, // rows start to move, and leaving rows start to fold
		flash: ANSWER.flash, // rows that became sure start their flash
		sweep: ANSWER.sweep // folded rows are removed
	};

	/* A row */
	const ROW = {
		fold: 200, // ms for a leaving row to fade and fold
		flash: 400 // ms for the flash on a row that became sure
	};

	let { page, outside, summary = '' }: { page: Page; outside: Outside; summary?: string } = $props();

	const id = $props.id();
	let body: HTMLTableSectionElement | undefined = $state();
	let adding = $state(false);
	let find = $state('');
	let opened = $state<string | null>(null);
	let deeper = $state<'query' | 'sources' | 'credits' | 'how' | null>(null);
	const notice = new Notice(() => outside);

	const moving = $derived(!prefersReducedMotion.current);
	const view = $derived(page.view);
	const columns = $derived(view.table.columns);
	const lastCommand = $derived(page.commands.at(-1));
	const rows = $derived(moving ? page.rows : page.rows.filter((row) => !row.leaving));
	const live = $derived(page.rows.filter((row) => !row.leaving && row.zone !== 'out'));
	const ORDER: Record<Zone, number> = { yours: 0, sure: 1, doubt: 2, out: 3 };
	type Item =
		| { kind: 'group'; key: string; label: string; zone: Zone; count: number }
		| { kind: 'row'; key: string; row: ShownRow }
		| { kind: 'more'; key: string; count: number; first: string };
	const MAYBE = { shown: 8 };
	let allMaybe = $state(false);
	const group = (row: ShownRow) => page.groups?.get(row.id) ?? groupLabel(row.zone, view.status.partial);
	const items = $derived.by(() => {
		const list: Item[] = [];
		let previous = '';
		let inGroup = 0;
		let more: Extract<Item, { kind: 'more' }> | undefined;
		const buckets = new Map<string, ShownRow[]>();
		for (const row of [...rows].sort((a, b) => ORDER[a.zone] - ORDER[b.zone])) {
			const label = group(row);
			if (!buckets.has(label)) buckets.set(label, []);
			buckets.get(label)!.push(row);
		}
		const sorted = [...buckets.values()].flat();
		sorted.forEach((row, index) => {
			const label = group(row);
			if (label !== previous) {
				previous = label;
				inGroup = 0;
				const count = buckets.get(label)!.filter((entry) => !entry.leaving).length;
				list.push({ kind: 'group', key: `group-${label}`, zone: row.zone, label, count });
			}
			const keep = row.zone !== 'doubt' || allMaybe || row.leaving || inGroup < MAYBE.shown || row.id === asked || page.fresh.has(row.id);
			if (keep) list.push({ kind: 'row', key: row.id, row });
			else {
				more ??= { kind: 'more', key: 'more-doubt', count: 0, first: row.id };
				more.count += 1;
			}
			if (!row.leaving) inGroup += 1;
			const last = index === sorted.length - 1 || group(sorted[index + 1]) !== label;
			if (last && row.zone === 'doubt' && more) list.push(more);
		});
		return list;
	});
	const asked = $derived(!page.pending && view.question?.kind === 'thing' ? view.question.thing.id : null);
	const pictured = $derived(live.filter((row) => row.image).length * 2 >= live.length && live.length > 0);
	const offered = $derived(view.table.offered.filter((column) => column.property));
	const found = $derived(
		find.trim()
			? offered.filter((column) => `${column.label} ${column.note ?? ''}`.toLowerCase().includes(find.trim().toLowerCase()))
			: offered.filter((column) => !column.searchOnly).slice(0, 6)
	);
	const sources = $derived([...new Set(live.flatMap((row) => row.cells.map((cell) => cell.source)))]);
	const credited = $derived(live.filter((row) => row.image));
	const left = $derived(view.change?.left.length ?? 0);

	$effect(() => {
		void page.beat;
		const fresh = untrack(() => page.fresh);
		if (!moving) {
			untrack(() => page.sweep());
			return;
		}
		let cancelled = false;
		void tick().then(() => {
			if (cancelled || !body) return;
			const wash = getComputedStyle(body).getPropertyValue('--wash-strong');
			for (const row of body.rows) {
				if (!fresh.has(row.dataset.id as never)) continue;
				row.animate([{ backgroundColor: wash }, { backgroundColor: 'transparent' }], {
					duration: ROW.flash,
					delay: TIMING.flash,
					easing: 'ease-out',
					fill: 'backwards'
				});
			}
		});
		const sweep = setTimeout(() => page.sweep(), TIMING.sweep);
		return () => {
			cancelled = true;
			clearTimeout(sweep);
		};
	});

	async function showMore(event: MouseEvent, first: string) {
		allMaybe = true;
		if (event.detail !== 0) return;
		await tick();
		body?.querySelector<HTMLAnchorElement>(`tr[data-id="${first}"] th a`)?.focus();
	}

	function addColumn(column: Column | undefined) {
		if (!column?.property) return;
		adding = false;
		find = '';
		page.column(column.property);
	}

	function addDetail(event: KeyboardEvent, row: ShownRow) {
		if (event.key !== 'Enter' || composing(event)) return;
		const input = event.currentTarget as HTMLInputElement;
		if (input.value.trim() === '') return;
		page.detail(row.id, input.value);
		input.value = '';
	}

	function markOf(row: ShownRow): 'asked' | 'maybe' | 'out' | 'sure' {
		if (asked === row.id) return 'asked';
		if (row.zone === 'doubt') return 'maybe';
		return row.zone === 'out' || row.exception === 'dropped' ? 'out' : 'sure';
	}

	const EXCEPTION = { dropped: 'you removed it', added: 'you added it' } satisfies Record<NonNullable<ShownRow['exception']>, string>;
	const ONLY = { wikidata: 'only in Wikidata', wikipedia: 'only in Wikipedia’s category' } satisfies Record<NonNullable<ShownRow['only']>, string>;

	const mark = (row: ShownRow): string => (row.exception ? EXCEPTION[row.exception] : row.only ? ONLY[row.only] : '');
</script>

{#snippet cellsOf(row: ShownRow)}
					<th scope="row" class="name">
		<div class="fold">
			<div class="in">
				{#key markOf(row)}<span class="mark" data-mark={markOf(row)} aria-hidden="true" in:swap></span>{/key}
				{#if asked === row.id}
					<span class="sr-only">I’m asking about this one.</span>
				{:else if page.fresh.has(row.id)}
					<span class="sr-only">Changed by your last answer.</span>
				{/if}
				{#if pictured}<Picture thing={row} keep />{/if}
				<span class="label">
					<a href="https://www.wikidata.org/wiki/{row.id}" target="_blank" rel="noreferrer" title="{row.description}. Open its Wikidata item."
						>{display(row.label)}</a
					>
					{#if columns.length === 1 && row.description}<span class="about gray">{row.description}</span>{/if}
					<span class="sr-only">{group(row)}.</span>
					{#if mark(row)}<span class="only">{mark(row)}</span>{/if}
				</span>
			</div>
		</div>
	</th>
	{#each row.cells as cell, index (columns[index + 1]?.key ?? index)}
		<td class:none={cell.text === ''}>
			<div class="fold">
				<div class="in" data-label={sentenceCase(columns[index + 1]?.label ?? '')}>
					{#if cell.text === ''}
						<span class="sr-only">No value</span>
					{:else if cell.url}
						<a href={cell.url} target="_blank" rel="noreferrer" title="From {cell.source}">{cell.text}</a>
					{:else}
						{cell.text}
					{/if}
				</div>
			</div>
		</td>
	{/each}
	<td class="end">
		<div class="fold">
			<div class="in acts">
				{#if row.exception === 'dropped'}
					<button
						type="button"
						class="act"
						aria-label="Put back {row.label}"
						onclick={(event) => (event.stopPropagation(), page.undrop(row.id))}>Put back</button
					>
				{:else if row.zone === 'yours'}
					<input
						type="text"
						class="detail"
						placeholder="Add a detail"
				autocorrect="off"
				autocapitalize="none"
						aria-label="Add a detail about {row.label}, like its year. I’ll fill that column for every row."
						autocomplete="off"
						enterkeyhint="done"
						onclick={(event) => event.stopPropagation()}
						onkeydown={(event) => addDetail(event, row)}
					/>
				{:else}
					{#if row.zone === 'doubt'}
						<button
							type="button"
							class="icon"
							aria-label="{row.label} is on my list"
							title="On my list"
							onclick={(event) => (event.stopPropagation(), page.confirm(row))}
						>
							<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg>
						</button>
					{/if}
					<button
						type="button"
						class="icon"
						aria-label="Remove {row.label}"
						title="Remove"
						onclick={(event) => (event.stopPropagation(), page.drop(row))}
					>
						<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M4 4l8 8m0-8l-8 8" /></svg>
					</button>
				{/if}
			</div>
		</div>
	</td>
{/snippet}


<section
	{@attach reveal({ index: 2 })}
	class="sheet"
	class:result={!!page.groups}
	style:--fold="{ROW.fold}ms"
	style:--fold-at="{TIMING.rowsMove}ms"
	aria-labelledby="{id}-count"
>
	<h2 class="sr-only">The table</h2>

	<div class="card">
	<div class="top">
		<p class="count caption" class:sr-only={page.groups && !page.pending} id="{id}-count">
			{#if page.pending && lastCommand?.t !== 'column'}
				Updating rows and counts…
			{:else if page.preview}
				{live.filter((row) => page.preview?.ids.has(row.id)).length} of these {live.length} rows are on that list
			{:else if view.status.phase === 'asking'}
				{#if view.table.more > 0}Showing{/if}
				<Count value={live.length} />
				{#if view.table.more > 0}of {(live.length + view.table.more).toLocaleString('en')}{/if}
				{live.length + view.table.more === 1 ? 'entry' : 'entries'} across possible lists
			{:else}
				<Count value={live.length} />
				{live.length === 1 ? 'row' : 'rows'}
			{/if}
		</p>
		<span class="gray notice" class:on={notice.text !== ''} aria-hidden="true">{notice.text}</span>
		{#if offered.length > 0}
			<button type="button" class="press gray narrow" aria-expanded={adding} onclick={() => (adding = !adding)}>Add a column</button>
		{/if}
	</div>

	{#if page.pending && lastCommand?.t === 'column'}
		{@const property = lastCommand.property}
		<p role="status">Loading {[...offered, ...columns].find((column) => column.property === property)?.label ?? 'column values'}…</p>
	{/if}
	{#if adding && offered.length > 0}
		<div class="adding" transition:unfold>
			<label class="sr-only" for="{id}-find">Find a detail to add as a column</label>
			<input
				id="{id}-find"
				type="text"
				placeholder="Find a detail, e.g. year"
				autocomplete="off"
				autocorrect="off"
				autocapitalize="none"
				spellcheck="false"
				enterkeyhint="done"
				bind:value={find}
				onkeydown={(event) => {
					if (event.key === 'Enter' && !composing(event)) addColumn(found[0]);
					else if (event.key === 'Escape') adding = false;
				}}
				{@attach (node) => node.focus()}
			/>
			{#if found.length > 0}
				<ul>
					{#each found as column (column.key)}
						<li><button type="button" class="press" onclick={() => addColumn(column)}>{sentenceCase(column.label)}</button></li>
					{/each}
				</ul>
			{:else if !find.trim()}
				<p>Type a detail to search available columns.</p>
			{:else}
				<p class="gray">I have no column like that to offer. Type a value in your own row, e.g. a year, and I look for the column that holds it.</p>
			{/if}
		</div>
	{/if}

	<table class:solo={columns.length === 1}>
		<caption class="sr-only">{page.guess ? page.guess.title : 'My guess'}</caption>
		<thead>
			<tr>
				{#each columns as column, index (column.key)}
					<th scope="col" class:name={index === 0} title={column.note ? `From Wikidata’s “${column.note}”` : undefined}>
						<span class="head"
							><span class="caption">{index === 0 ? nameHead(page.guess?.title, sentenceCase(column.label)) : sentenceCase(column.label)}</span>{#if column.property}<button
									type="button"
									class="unadd"
									aria-label="Remove the {sentenceCase(column.label)} column"
									onclick={() => column.property && page.uncolumn(column.property)}
								>
									<svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><path d="M2.5 2.5l7 7m0-7l-7 7" /></svg>
								</button>{/if}</span
						>
					</th>
				{/each}
				<th scope="col" class="end">
					<span class="sr-only">What you can do with the row</span>
					{#if offered.length > 0}
						<button type="button" class="plus" aria-expanded={adding} aria-label="Add a column" onclick={() => (adding = !adding)}>
							<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M6 1.5v9m-4.5-4.5h9" /></svg>
						</button>
					{/if}
				</th>
			</tr>
		</thead>
		<tbody bind:this={body}>
			{#each items as item (item.key)}
				<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
				<tr
					data-id={item.kind === 'row' ? item.row.id : undefined}
					class={item.kind === 'row' ? item.row.zone : item.kind === 'more' ? 'group more' : 'group'}
					class:leaving={item.kind === 'row' && item.row.leaving}
					class:open={item.kind === 'row' && opened === item.row.id}
					class:off={item.kind === 'row' && page.preview !== null && !page.preview.ids.has(item.row.id)}
					inert={item.kind === 'row' && item.row.leaving}
					animate:flip={{ delay: TIMING.rowsMove, duration: moving ? moveMs : 0, easing: easeInOut }}
					onclick={() => item.kind === 'row' && (opened = opened === item.row.id ? null : item.row.id)}
				>
					{#if item.kind === 'group'}
						<th colspan={columns.length + 1}>
							<span class="caption">{item.label}<span class="tally"><Count value={item.count} /></span></span>
							{#if item.zone === 'doubt'}<span class="hint">Mark the ones on your list</span>{/if}
						</th>
					{:else if item.kind === 'more'}
						<td colspan={columns.length + 1}>
							<button type="button" class="showmore tap" onclick={(event) => showMore(event, item.first)}
								>Show {item.count.toLocaleString('en')} more<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"
									><path d="M3 4.5l3 3 3-3" /></svg
								></button
							>
						</td>
					{:else}
						{@render cellsOf(item.row)}
					{/if}
				</tr>
			{/each}
		</tbody>
	</table>
	</div>

	<div class="under gray">
		{#if view.table.more > 0}
			<p><span class="meta">{view.table.more.toLocaleString('en')}</span> more rows aren’t shown.</p>
		{/if}
		{#if left > 0}
			<p><span class="meta">{left.toLocaleString('en')}</span> {left === 1 ? 'row' : 'rows'} left the table after your last answer.</p>
		{/if}

		<p class="links">
			{#if view.query}
				<button type="button" class="press" aria-expanded={deeper === 'query'} onclick={() => (deeper = deeper === 'query' ? null : 'query')}
					>Show the query</button
				>
			{/if}
			<button type="button" class="press" aria-expanded={deeper === 'sources'} onclick={() => (deeper = deeper === 'sources' ? null : 'sources')}
				>Sources</button
			>
			{#if credited.length > 0}
				<button type="button" class="press" aria-expanded={deeper === 'credits'} onclick={() => (deeper = deeper === 'credits' ? null : 'credits')}
					>Credits</button
				>
			{/if}
			<button type="button" class="press" aria-expanded={deeper === 'how'} onclick={() => (deeper = deeper === 'how' ? null : 'how')}
				>How it works</button
			>
		</p>

		{#if deeper === 'query' && view.query}
			<div class="panel" transition:unfold>
				<pre class="meta">{view.query.sparql}</pre>
				<p>
					<a href={view.query.url} target="_blank" rel="noreferrer">Open in the Wikidata Query Service</a>
					<button type="button" class="press" onclick={() => view.query && notice.copy(view.query.sparql, 'Copied the query.')}>Copy the query</button>
				</p>
			</div>
		{:else if deeper === 'sources'}
			<div class="panel" transition:unfold>
				{#if page.guess}
					<p>
						I found {page.guess.size.toLocaleString('en')} {phrase(page.guess.title)}.
						{#if page.guess.source?.size !== undefined}
							<a href={page.guess.source.url} target="_blank" rel="noreferrer">{page.guess.source.label}</a> holds
							{page.guess.source.size.toLocaleString('en')}.
						{:else if page.guess.source}
							It matches <a href={page.guess.source.url} target="_blank" rel="noreferrer">{page.guess.source.label}</a>.
						{/if}
						Sources can omit entries or use different definitions.
					</p>
				{/if}
				<p>
					{#if sources.length > 0}The values come from {sources.join(' and ')}.{/if}
					{#each columns.filter((column) => column.note) as column (column.key)}
						{sentenceCase(column.label)} is Wikidata’s “{column.note}”.
					{/each}
					Names open Wikidata entries. Detail links can lead to a section with several values.
					Check the references under the value you need. Some values have none.
				</p>
			</div>
		{:else if deeper === 'credits'}
			<div class="panel" transition:unfold>
				<p>The pictures come from Wikimedia Commons.</p>
				<ul class="credits">
					{#each credited as row (row.id)}
						<li>
							{row.label}:
							{#if row.credit}
								<a href={row.credit.url} target="_blank" rel="noreferrer">{author(row.credit.author)}</a>, {row.credit.license}
							{:else if row.image && filePage(row.image)}
								<a href={filePage(row.image)} target="_blank" rel="noreferrer">author and license on its Commons page</a>
							{/if}
						</li>
					{/each}
				</ul>
			</div>
		{:else if deeper === 'how'}
			<div class="panel" transition:unfold>
				{#if summary}<p class="meta">{summary}.</p>{/if}
				<p>
					I read what Wikidata records about the things you name, and which Wikipedia categories they share, because
					editors make categories for the lists people look for. Every set of shared facts defines a list, and each list
					gets a chance of being yours. Lists that editors have made, and small lists that explain your examples well,
					start higher.
				</p>
				<p>
					I ask about the thing whose answer best tells apart the lists that would give you different tables. Your answer
					moves every chance, and one wrong answer doesn’t rule a list out. When no question would change the table, I ask
					whether the table is your whole list.
				</p>
				<p>
					Your browser reads Wikidata, Wikipedia and Wikimedia Commons. It may also use a copy of Wikidata at qlever.dev.
					A shared link saves your examples and answers. The list can change when it’s looked up again.
				</p>
			</div>
		{/if}
	</div>
</section>

<style>
	.sheet {
		container-type: inline-size;
		display: grid;
		gap: 0.75rem;
		min-inline-size: 0;
		--wash-strong: var(--rule);
		--gutter: 1.25rem;
	}

	.card {
		display: grid;
		gap: 0.75rem;
		min-inline-size: 0;
	}

	.top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1rem;
		min-block-size: 1.5rem;
	}

	.count {
		display: flex;
		flex-wrap: wrap;
		gap: 0 0.25em;
		align-items: baseline;
		margin-inline-end: auto;
	}

	.notice {
		opacity: 0;

		@media (prefers-reduced-motion: no-preference) {
			transition: opacity 160ms ease-out;
		}
	}

	.notice.on {
		opacity: 1;
	}

	.narrow {
		display: none;
	}

	.adding {
		display: grid;
		gap: 0.625rem;
		max-inline-size: 30rem;
	}

	.adding input {
		min-block-size: 2.75rem;
		padding: 0.5rem 0.875rem;
		border: 1px solid var(--mark);
		border-radius: 0.75rem;
		background: var(--card);
		font-size: max(1rem, 1em);
	}

	.adding input::placeholder {
		color: var(--gray);
		opacity: 1;
	}

	.adding input:focus-visible {
		outline: none;
		border-color: var(--ink);
		box-shadow: 0 0 0 1px var(--ink);
	}

	.adding ul {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem 1.25rem;
	}

	table {
		inline-size: 100%;
		overflow-wrap: anywhere;
		border-collapse: separate;
		border-spacing: 0;
		table-layout: fixed;
	}

	thead {
		position: sticky;
		inset-block-start: var(--stick, 0px);
		z-index: 1;
	}

	thead th {
		padding: 0.625rem 0.75rem 0.5rem 0;
		background: color-mix(in srgb, var(--card) 86%, transparent);
		-webkit-backdrop-filter: blur(10px);
		backdrop-filter: blur(10px);
		border-block-end: 1px solid var(--line-strong);
		font-weight: var(--regular);
		text-align: start;
		vertical-align: bottom;
	}

	.head {
		display: flex;
		align-items: center;
		gap: 0.25rem;
		min-block-size: 1.25rem;
	}

	thead th.name {
		padding-inline-start: var(--gutter);
	}

	th.name {
		inline-size: 38%;
	}

	.solo th.name {
		inline-size: auto;
	}

	th.end,
	td.end {
		inline-size: 7.5rem;
		text-align: end;
		padding-inline-end: 0;
	}

	.plus,
	.unadd {
		display: inline-grid;
		place-items: center;
		inline-size: 1.5rem;
		block-size: 1.5rem;
		margin-block: -0.125rem;
		border-radius: 0.375rem;
		color: var(--gray);
	}

	@media (hover: hover) {
		.plus:hover,
		.unadd:hover {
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

	tbody tr {
		scroll-margin-block-start: 3rem;
	}

	tbody th,
	tbody td {
		padding: 0;
		border-block-end: var(--hair) solid var(--line);
		font-weight: var(--regular);
		text-align: start;
		vertical-align: top;
	}

	.in {
		padding: 0.5625rem 0.75rem 0.5625rem 0;
	}

	td.end .in {
		padding-inline-end: 0;
	}

	.fold {
		display: grid;
		grid-template-rows: 1fr;
	}

	.fold > .in {
		min-block-size: 0;
	}

	.leaving .in {
		overflow: hidden;
	}

	.leaving .fold {
		animation: fold var(--fold) ease-in var(--fold-at) forwards;
	}

	.leaving > * {
		animation: unrule var(--fold) ease-in var(--fold-at) forwards;
	}

	.leaving .in {
		animation: unpad var(--fold) ease-in var(--fold-at) forwards;
	}

	@keyframes fold {
		to {
			grid-template-rows: 0fr;
			opacity: 0;
		}
	}

	@keyframes unrule {
		to {
			border-block-end-width: 0;
		}
	}

	@keyframes unpad {
		to {
			padding-block: 0;
		}
	}

	.yours .label {
		font-weight: var(--medium);
	}

	.doubt,
	.doubt a {
		color: var(--ink-soft);
	}

	.out,
	.out a {
		color: var(--gray);
	}

	.out .label a,
	.off .label,
	.off td:not(.end) {
		text-decoration: line-through;
		text-decoration-color: var(--mark);
		color: var(--gray);
	}

	th.name .in {
		position: relative;
		display: flex;
		gap: 0.6875rem;
		align-items: start;
		--picture: 1.5rem;
	}

	.mark {
		flex: none;
		inline-size: 0.5625rem;
		block-size: 0.5625rem;
		margin-block-start: calc((1lh - 0.5625rem) / 2);
		border: 1.5px solid var(--ink);
		background: var(--ink);
	}

	.mark[data-mark='maybe'] {
		border-color: var(--mark);
		background: none;
	}

	.mark[data-mark='asked'] {
		border-color: var(--accent);
		background: var(--accent);
	}

	.mark[data-mark='out'] {
		border-color: var(--mark);
		background: none;
		opacity: 0.6;
	}

	th.name .in :global(.picture) {
		margin-block: -0.125rem;
	}

	.about {
		margin-inline-start: 0.5rem;
		font-weight: var(--regular);
	}

	.only {
		margin-inline-start: 0.5rem;
		font-family: var(--mono);
		font-size: var(--caption);
		letter-spacing: 0.01em;
		color: var(--gray);
	}

	tr.group th {
		padding: 1.75rem 0 0.5rem;
		border-block-end: var(--hair) solid var(--line);
		font-weight: var(--regular);
	}
	.result tr.group .caption { color: var(--ink-soft); font-size: 0.9375rem; }

	tr.group:first-child th {
		padding-block-start: 1rem;
	}

	.tally {
		margin-inline-start: 0.5rem;
		color: var(--ink);
	}

	.hint {
		margin-inline-start: 1rem;
		color: var(--gray);
		font-size: 0.875rem;
	}

	tr.more td {
		padding-block: 0.5rem;
		border-block-end: 0;
	}

	.showmore {
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
		min-block-size: 2.25rem;
		margin-inline-start: calc(var(--gutter) - 0.75rem);
		padding: 0.25rem 0.75rem;
		border-radius: calc(infinity * 1px);
		color: var(--gray);
		transition:
			scale 160ms var(--ease-out),
			background-color 140ms var(--ease-out),
			color 140ms var(--ease-out);
	}

	@media (hover: hover) {
		.showmore:hover {
			background: var(--wash);
			color: var(--ink);
		}
	}

	.showmore:focus-visible {
		border-radius: calc(infinity * 1px);
	}

	tbody a {
		text-decoration-color: transparent;
	}

	tbody a:focus-visible {
		text-decoration-color: var(--mark);
	}

	@media (hover: hover) {
		tbody a:hover {
			text-decoration-color: currentColor;
		}

		tbody tr:not(.group):not(.more):hover > * {
			background-color: color-mix(in oklab, var(--ink) 3%, transparent);
		}
	}

	.acts {
		display: flex;
		justify-content: end;
		align-items: center;
		gap: 0.125rem;
	}

	td.end .in.acts:has(.icon) {
		padding-block: 0.25rem;
	}

	.icon {
		display: grid;
		place-items: center;
		inline-size: 2rem;
		block-size: 2rem;
		border-radius: 0.5rem;
		color: var(--mark);
		transition:
			opacity 140ms var(--ease-out),
			color 140ms var(--ease-out),
			background-color 140ms var(--ease-out);
	}

	tr:focus-within .icon {
		color: var(--ink);
	}

	@media (hover: hover) {
		tr:hover .icon {
			color: var(--ink);
		}
	}

	.icon:focus-visible {
		background: var(--wash);
	}

	@media (hover: hover) {
		.icon:hover {
			background: var(--wash);
		}
	}

	@media (hover: hover) and (pointer: fine) {
		tbody tr:not(:hover):not(:focus-within) .icon,
		tbody tr:not(:hover):not(:focus-within) .detail:placeholder-shown {
			opacity: 0;
		}
	}

	.act {
		color: var(--gray);
		white-space: nowrap;
	}

	.act:focus-visible {
		color: var(--ink);
		text-decoration: underline;
		text-decoration-thickness: 1px;
		text-underline-offset: 0.2em;
	}

	@media (hover: hover) {
		.act:hover {
			color: var(--ink);
			text-decoration: underline;
			text-decoration-thickness: 1px;
			text-underline-offset: 0.2em;
		}
	}

	.unadd {
		opacity: 0;
	}

	.unadd:focus-visible {
		opacity: 1;
	}

	@media (hover: hover) {
		th:hover .unadd {
			opacity: 1;
		}
	}

	@media (hover: none) {
		.unadd {
			opacity: 1;
		}
	}

	.detail {
		inline-size: 100%;
		min-inline-size: 0;
		padding: 0;
		border: 0;
		border-block-end: 1px solid transparent;
		background: none;
		text-align: end;
	}

	.detail::placeholder {
		color: var(--gray);
		opacity: 1;
	}

	.detail:focus {
		border-block-end-color: var(--mark);
	}

	@media (hover: hover) {
		.detail:hover {
			border-block-end-color: var(--mark);
		}
	}

	.detail:focus-visible {
		outline: none;
		border-block-end-color: var(--ink);
		box-shadow: 0 1px 0 var(--ink);
		text-align: start;
	}

	.under {
		display: grid;
		gap: 0.5rem;
	}

	.links {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem 1.25rem;
		margin-block-start: 0.75rem;
	}

	.panel {
		display: grid;
		gap: 0.75rem;
		max-inline-size: 42rem;
		color: var(--ink);
	}

	.panel .press {
		margin-inline-start: 1rem;
	}

	pre {
		margin: 0;
		padding: 0.75rem;
		max-block-size: 16rem;
		overflow: auto;
		border-radius: var(--radius);
		background: var(--wash);
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}

	.credits {
		columns: 2 14rem;
		column-gap: 1.5rem;
		color: var(--gray);
	}

	.credits li {
		break-inside: avoid;
	}

	@container (width < 30rem) {
		.narrow {
			display: inline;
		}

		table,
		tbody,
		tr,
		tbody th,
		td {
			display: block;
		}

		thead {
			display: none;
		}

		th.name,
		td.end {
			inline-size: auto;
		}

		tbody tr {
			padding-block: 0.5rem;
			border-block-end: var(--hair) solid var(--line);
		}

		tbody tr.group {
			padding-block: 1rem 0.375rem;
		}

		tr.group th,
		tr.group:first-child th {
			padding: 0;
		}

		.hint {
			display: block;
			margin-inline-start: 0;
		}

		.about {
			display: block;
			margin-inline-start: 0;
		}

		tbody th,
		tbody td {
			border: 0;
		}

		.in {
			padding: 0.0625rem 0;
		}

		.in[data-label]::before {
			content: attr(data-label) ': ';
			color: var(--gray);
		}

		td.none {
			display: none;
		}

		tbody tr {
			position: relative;
		}

		tr:not(.yours):not(.out) th.name .in {
			padding-inline-end: 4.5rem;
		}

		tr:not(.yours):not(.out) td.end {
			position: absolute;
			inset-block-start: 0.25rem;
			inset-inline-end: 0;
		}

		td.end {
			text-align: start;
		}

		tr.yours .acts,
		tr.out .acts {
			justify-content: start;
		}

		.detail {
			text-align: start;
		}

		.leaving {
			animation: unpad var(--fold) ease-in var(--fold-at) forwards;
		}

	}

	@media (forced-colors: active) {
		.adding input:focus-visible,
		.detail:focus-visible {
			outline: 2px solid Highlight;
			outline-offset: 1px;
		}

		.mark {
			border-color: CanvasText;
			background: CanvasText;
		}
		.mark[data-mark='maybe'],
		.mark[data-mark='out'] {
			background: none;
		}
		.mark[data-mark='asked'] {
			border-color: Highlight;
			background: Highlight;
		}
	}
</style>
