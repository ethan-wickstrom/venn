<script lang="ts">
	import Count from './Count.svelte';

	let { text }: { text: string } = $props();

	type Part = { _tag: 'number'; value: number } | { _tag: 'text'; value: string };
	const parts = $derived(
		text.split(/(\b\d{1,3}(?:,\d{3})+\b|\b\d+\b)/u).map(
			(part, index): Part =>
				index % 2 === 1 ? { _tag: 'number', value: Number(part.replaceAll(',', '')) } : { _tag: 'text', value: part }
		)
	);
</script>

{#each parts as part, index (index)}{#if part._tag === 'number'}<Count value={part.value} />{:else}{part.value}{/if}{/each}
