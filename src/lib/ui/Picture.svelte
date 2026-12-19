<script lang="ts">
	import type { Thing } from '#lib/contract.ts';
	import { author, thumbnail } from '#lib/view.ts';

	let { thing, keep = false, large = false, eager = false }: { thing: Thing; keep?: boolean; large?: boolean; eager?: boolean } = $props();

	let failed = $state<string | null>(null);
	let loaded = $state<string | null>(null);
	const src = $derived(thing.image && thing.image !== failed ? thing.image : null);
	const title = $derived(
		thing.credit ? `Picture by ${author(thing.credit.author)}, ${thing.credit.license}` : 'Picture from Wikimedia Commons'
	);
</script>

{#if src}
	<img
		class="picture"
		src={thumbnail(src, large ? 120 : 60)}
		srcset="{thumbnail(src, large ? 120 : 60)} 1x, {thumbnail(src, large ? 250 : 120)} 2x"
		width={large ? 120 : 60}
		height={large ? 120 : 60}
		alt=""
		{title}
		loading={large || eager ? 'eager' : 'lazy'}
		fetchpriority={large ? 'high' : undefined}
		decoding="async"
		class:in={loaded === src}
		onload={() => (loaded = src)}
		onerror={() => (failed = src)}
	/>
{:else if keep}
	<span class="picture blank"></span>
{/if}

<style>
	.picture {
		flex: none;
		display: block;
		inline-size: var(--picture, 2rem);
		block-size: var(--picture, 2rem);
		border-radius: var(--picture-radius, 0.25rem);
		object-fit: cover;
		background: var(--wash);
		outline: 1px solid oklch(1 0 0 / 0.1);
		outline-offset: -1px;
	}

	img.picture {
		opacity: 0;
	}

	img.picture.in {
		opacity: 1;
	}

	@media (prefers-reduced-motion: no-preference) {
		img.picture {
			transition: opacity 200ms var(--ease-out);
		}
	}

	.blank {
		background: none;
		outline: none;
	}
</style>
