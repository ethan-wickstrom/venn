<script lang="ts">
	import Count from './Count.svelte';

	let { text }: { text: string } = $props();

	type Part = { kind: 'number'; value: number } | { kind: 'text'; value: string };
	const parts = $derived(
		text.split(/(\b\d{1,3}(?:,\d{3})+\b|\b\d+\b)/).map(
			(part, index): Part =>
				index % 2 === 1 ? { kind: 'number', value: Number(part.replaceAll(',', '')) } : { kind: 'text', value: part }
		)
	);
</script>

{#each parts as part, index (index)}{#if part.kind === 'number'}<Count value={part.value} />{:else}{part.value}{/if}{/each}
