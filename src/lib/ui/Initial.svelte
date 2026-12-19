<script lang="ts">
	import { initial } from '#lib/view.ts';
	let { label }: { label: string } = $props();
</script>

<span class="initial" aria-hidden="true">{initial(label)}</span>

<style>
	.initial {
		display: grid;
		place-items: center;
		flex: none;
		inline-size: var(--disc);
		block-size: var(--disc);
		border-radius: 50%;
		background: var(--wash);
		color: var(--ink);
		font-size: calc(var(--disc) * 0.52);
		font-weight: var(--medium);
		line-height: 1;
	}
</style>
