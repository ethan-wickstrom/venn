<script lang="ts">
	import type { Page } from '#lib/page.svelte.ts';
	import { kept } from '#lib/view.ts';

	let { page }: { page: Page } = $props();
	const rows = $derived(kept(page.view.table.rows));
	const groups = $derived(Map.groupBy(rows, row => page.groups!.get(row.id)!));
</script>

<div class="tally">
	<div class="dial" aria-hidden="true">
		<svg viewBox="-60 -60 120 120">
			{#each rows as row, i}
				<path d="M0 -57V-43" transform="rotate({360*i/rows.length})"
					stroke-width={Math.min(5, 210 / rows.length)} data-group={page.groups!.get(row.id)} />
			{/each}
		</svg>
		<span>{rows.length}<small>{rows.length === 1 ? 'row' : 'rows'}</small></span>
	</div>
	<dl aria-label="Rows in your table">
		{#each groups as [label, entries]}
			<div data-group={label}><dt>{label}</dt><dd>{entries.length}</dd></div>
		{/each}
	</dl>
</div>

<style>
	.tally { display: flex; align-items: center; gap: clamp(0.75rem, 2vw, 2rem); margin-block: auto; }
	.dial { display: grid; place-items: center; width: min(39%, 9rem); flex: none; }
	svg, span { grid-area: 1 / 1; }
	svg { width: 100%; }
	span { text-align: center; font-size: clamp(1.25rem, 2vw, 2rem); line-height: 1.1; letter-spacing: -0.04em; }
	small { display: block; font-size: 0.875rem; letter-spacing: normal; }
	[data-group] { --tone: color-mix(in srgb, var(--ink) 55%, transparent); }
	[data-group='Your examples'] { --tone: var(--ink); }
	[data-group='You confirmed'], [data-group='You added'] { --tone: light-dark(#70419c, #e5b4ff); }
	path { stroke: var(--tone); }
	dl { flex: 1; margin: 0; font-size: 0.9375rem; }
	dl div { display: flex; gap: 0.5rem; align-items: center; padding-block: 0.3rem; }
	dl div::before { content: ''; width: 0.5rem; height: 0.5rem; background: var(--tone); flex: none; }
	dd { margin-inline-start: auto; font-variant-numeric: tabular-nums; font-weight: var(--strong); }
	@media (width < 60em) { .tally { max-width: 25rem; } .dial { width: min(30%, 6rem); } }
</style>
