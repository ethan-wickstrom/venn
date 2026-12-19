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
	function title(fact: typeof view.shared[number]) {
		const source = fact.source;
		if (source?.property === 'P364') return `Original language: ${source.valueLabel || source.value}`;
		if (source?.property === 'P495') return `Country of origin: ${source.valueLabel || source.value}`;
		if (source?.property === 'P750') return `Distributor: ${source.valueLabel || source.value}`;
		return sentenceCase(fact.label);
	}
	const facts = $derived(view.shared.filter(f => f.source).slice(0, 3));
	const life = new AbortController();
	onDestroy(() => life.abort());
	let paused = $state(false);
	const check = statementReader(life.signal, fetch, () => { paused = true; });
	let reads = $state<Record<string, { result: Promise<Read>; retried: boolean }[]>>({});
	function inspect(source: FactSource) {
		reads[`${source.property}:${source.value}`] ??= view.named.slice(0, 3).map(item => ({result:check(item.id, source), retried:false}));
	}
</script>

<section class="result" aria-label="List summary">
	<h2>{rows.length.toLocaleString('en')} {rows.length === 1 ? 'entry' : 'entries'} in your table</h2>
	<p class="scope" class:warning={!!coverage(view.status) || view.table.more > 0}>
		{coverage(view.status) || 'The sources may not list every match.'}
		{#if view.table.more}Another {view.table.more} entries are outside this table.{/if}
	</p>
	{#if view.shared.length}
		<details class="examples">
			<summary>What your {view.named.length} examples have in common</summary>
			<p>This comparison covers only {series(view.named.map(item => item.label))}. The list title tells you what qualifies.</p>
			{#if facts.length}
				<p class="note">Open a detail to check Wikidata now. Records may have changed. A reference isn’t proof, and a missing reference doesn’t make a statement false.</p>
				{#each facts as fact}
					{@const source = fact.source!}
					{@const key = `${source.property}:${source.value}`}
					<details class="fact" ontoggle={e => { if (e.currentTarget.open) inspect(source); }}>
						<summary>{title(fact)}</summary>
						<p class="note">Direct statement lookup · {source.property} → {source.value}</p>
						{#each view.named as item, index}
							{@const url = `https://www.wikidata.org/wiki/${item.id}`}
							<div class="entry">
								<a href="{url}#{source.property}" target="_blank" rel="noreferrer">{item.label} · {item.id}</a>
								<div role="status" aria-label="{item.label}: {title(fact)}">
									{#if source.indirect?.includes(item.id)}<p>The original comparison didn’t show this value directly. The connection may be indirect.</p>{/if}
									{#if index >= 3}Open Wikidata to check this example.
									{:else if reads[key]}
										{@const attempt = reads[key][index]}
										{#await attempt.result}
											Checking Wikidata…
										{:then read}
											{#if read.kind === 'unavailable'}
												{read.paused ? 'Detail requests paused.' : 'Couldn’t load this detail.'} Open {item.label} to check the record.
												{#if !read.paused && !attempt.retried}
													<button type="button" class="press" aria-disabled={paused} onclick={e => {
														if (attempt.retried || paused) return;
														e.currentTarget.closest('.entry')?.querySelector('a')?.focus();
														attempt.retried = true;
														attempt.result = check(item.id, source);
													}}>{paused ? 'Retries paused' : `Retry ${item.label}`}</button>
												{/if}
											{:else if !read.claims.length}
												No direct match found now. This doesn’t rule out an indirect connection or a change to the record.
											{:else}
												{#each read.claims as claim, i}
													<p>
														{#each claim.context as field}{sentenceCase(read.labels.get(field.key) ?? field.key)}: {read.labels.get(field.value) ?? field.value}<br />{/each}
														{sentenceCase(claim.rank)} rank{!claim.best && claim.rank === 'normal' ? ' (another statement has preferred rank)' : ''} ·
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
					<ul>{#each view.shared.filter(f => !facts.includes(f)) as fact}<li>{title(fact)}</li>{/each}</ul>
					{#each view.named as item}<a href="https://www.wikidata.org/wiki/{item.id}" target="_blank" rel="noreferrer">{item.label}</a>{' '}{/each}
				</details>
			{/if}
		</details>
	{/if}
</section>

<style>
	.result { margin-block-end: 1.25rem; overflow-wrap: anywhere; }
	h2 { font-size: var(--large); font-weight: var(--display-weight); line-height: 1.15; letter-spacing: -0.025em; }
	.scope { margin-block-start: 0.75rem; }
	.fact .note { margin-bottom: 0.75rem; }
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
