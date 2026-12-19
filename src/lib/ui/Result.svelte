<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { Page } from '#lib/page.svelte.ts';
	import type { FactSource } from '#lib/contract.ts';
	import { kept } from '#lib/view.ts';
	import { coverage, sentenceCase, series } from '#lib/words.ts';
	import { statementReader, type Read } from '#lib/statements.ts';

	let { page }: { page: Page } = $props();
	const view = $derived(page.view);
	const rows = $derived(kept(view.table.rows));
	const counts = $derived.by(() => {
		const totals = new Map<string, number>();
		for (const row of rows) {
			const group = page.groups!.get(row.id)!;
			totals.set(group, (totals.get(group) ?? 0) + 1);
		}
		return [...totals];
	});
	const facts = $derived(view.shared.filter(f => f.source).slice(0, 3));
	const life = new AbortController();
	onDestroy(() => life.abort());
	const check = statementReader(life.signal);
	let reads = $state<Record<string, Promise<Read>[]>>({});
	function inspect(source: FactSource) {
		reads[`${source.property}:${source.value}`] ??= view.named.slice(0, 3).map(item => check(item.id, source));
	}
</script>

<section class="result" aria-label="List summary">
	<h2>{rows.length.toLocaleString('en')} {rows.length === 1 ? 'entry' : 'entries'} in your table</h2>
	<div class="breakdown">
		{#each counts as [label, count]}
			<p>{label} <strong>{count}</strong></p>
		{/each}
	</div>
	<p class="scope" class:warning={!!coverage(view.status) || view.table.more > 0}>
		{coverage(view.status) || 'The sources may not list every match.'}
		{#if view.table.more}Another {view.table.more} entries are outside this table.{/if}
	</p>
	{#if view.shared.length}
		<details class="examples">
			<summary>What your {view.named.length} examples have in common</summary>
			<p>This comparison covers only {series(view.named.map(item => item.label))}. The list title tells you what qualifies.</p>
			{#if facts.length}
				<p class="note">Open a detail to compare matching statements on Wikidata. Records may have changed since the list was made. A missing citation doesn’t tell us whether a statement is true.</p>
				{#each facts as fact}
					{@const source = fact.source!}
					{@const key = `${source.property}:${source.value}`}
					<details class="fact" ontoggle={e => { if (e.currentTarget.open) inspect(source); }}>
						<summary>{sentenceCase(fact.label)}</summary>
						{#each view.named as item, index}
							{@const url = `https://www.wikidata.org/wiki/${item.id}`}
							<div class="entry">
								<a href="{url}#{source.property}" target="_blank" rel="noreferrer">{item.label}</a>
								<div role="status">
									{#if index >= 3}Open Wikidata to check this example.
									{:else if reads[key]}
										{#await reads[key][index]}
											Checking Wikidata…
										{:then read}
											{#if read.kind === 'unavailable'}
												Couldn’t load this detail. Open {item.label} above to check the record.
											{:else if !read.claims.length}
												No direct match found now. The connection may be indirect or the record may have changed.
											{:else}
												{#each read.claims as claim, i}
													<p>
														{#each claim.context as field}{sentenceCase(read.labels.get(field.key) ?? field.key)}: {read.labels.get(field.value) ?? field.value}<br />{:else}No conditions listed<br />{/each}
														{#if !claim.best}{claim.rank === 'deprecated' ? 'Deprecated' : 'Another value is preferred'} · {/if}
														{claim.references.length || 'No'} {claim.references.length === 1 ? 'reference' : 'references'} listed ·
														<a href="{url}#{encodeURIComponent(claim.id)}" target="_blank" rel="noreferrer" aria-label="{item.label}, statement {i+1}, {claim.rank} rank">Statement {i+1}</a>
													</p>
												{/each}
											{/if}
										{/await}
									{/if}
								</div>
							</div>
						{/each}
					</details>
				{/each}
			{/if}
			{#if facts.length < view.shared.length}
				<details class="other">
					<summary>Other shared details</summary>
					<ul>{#each view.shared.filter(f => !facts.includes(f)) as fact}<li>{sentenceCase(fact.label)}</li>{/each}</ul>
					{#each view.named as item}<a href="https://www.wikidata.org/wiki/{item.id}" target="_blank" rel="noreferrer">{item.label}</a>{' '}{/each}
				</details>
			{/if}
		</details>
	{/if}
</section>

<style>
	.result { margin-block-end: 1.25rem; overflow-wrap: anywhere; }
	h2 { font-size: var(--large); font-weight: var(--display-weight); line-height: 1.15; letter-spacing: -0.025em; }
	.breakdown { display: flex; flex-wrap: wrap; gap: 0.35rem 1.5rem; margin-block: 1rem 0.65rem; color: var(--ink-soft); }
	strong { font-weight: var(--strong); color: var(--ink); margin-inline-start: 0.25rem; }
	.scope, .note { color: var(--gray); font-size: 0.9375rem; }
	.warning { padding-inline-start: 0.75rem; border-inline-start: 3px solid var(--accent); color: var(--ink); }
	.examples { margin-top: 1rem; border-block: var(--hair) solid var(--line-strong); }
	summary { cursor: pointer; padding-block: 0.75rem; font-weight: var(--medium); }
	summary::marker { color: var(--gray); }
	summary:hover { text-decoration: underline; text-underline-offset: 0.2em; }
	.examples > p { margin-bottom: 0.75rem; max-inline-size: 58ch; }
	.fact, .other { border-top: var(--hair) solid var(--rule); }
	.entry { display: grid; gap: 0.25rem 1rem; padding: 0.75rem 1rem; background: var(--wash); border-radius: var(--radius); margin-bottom: 0.625rem; }
	.entry > a { justify-self: start; align-self: start; }
	.entry div { color: var(--ink-soft); font-size: 0.9375rem; }
	.entry p + p { margin-top: 0.75rem; }
	.other[open] { padding-bottom: 1rem; }
	ul { margin: 0 0 1rem; padding-inline-start: 1.25rem; }
	@container list (inline-size >= 32rem) { .entry { grid-template-columns: 30% 1fr; } }
</style>
