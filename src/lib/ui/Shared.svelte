<script lang="ts">
	import type { Page } from '#lib/page.svelte.ts';
	import { phrase, series } from '#lib/words.ts';
	import { reveal } from '#lib/motion.ts';
	import { unfold } from './unfold.ts';

	const FACTS = {
		first: 3 // how many stay on the line before "and 3 more"
	};

	let { page }: { page: Page } = $props();

	let all = $state(false);

	const phase = $derived(page.status.phase);
	const count = $derived(page.named.length);
	const words = (text: string) =>
		` ${text
			.toLowerCase()
			.replace(/^(are|were|was|is|have|has|had)\s+/, '')
			.replace(/^(part of|members? of|in)\s+/, '')
			.replace(/[^\p{L}\p{N}]+/gu, ' ')
			.trim()} `;
	const named = $derived(page.guess ? words(phrase(page.guess.title)) : '');
	const every = $derived(page.view.shared.filter((fact, index, all) => all.findIndex((other) => other.label === fact.label) === index));
	const shared = $derived(phase === 'reading' || !named ? every : every.filter((fact) => !named.includes(words(fact.label))));
	const also = $derived(shared.length < every.length);
	const NUMBER = ['', '', 'Both', 'All three', 'All four', 'All five', 'All six', 'All seven', 'All eight', 'All nine'];
	const predicate = (label: string) =>
		/^(are|were|was|is|won|have|has|had|belong|come|came|appear|feature|orbit|lie|use|speak|follow|held|married|played|play|took|worked|work|died|didn|share|live|flow|border)\b/.test(label);
	const lead = $derived(
		shared.length > 0 && (shared.some((fact) => fact.kind !== undefined) || shared.every((fact) => predicate(fact.label)))
			? `${NUMBER[count] ?? `All ${count}`} ${also ? 'also ' : ''}`
			: also
				? `${count === 2 ? 'Both' : 'They'} also share: `
				: `What ${count === 2 ? 'both' : 'they'} share: `
	);
	const first = $derived(shared.slice(0, FACTS.first));
	const rest = $derived(shared.slice(FACTS.first));
</script>

{#if count > 1 && shared.length > 0}
	<div class="evidence" {@attach reveal({ index: 1 })}>
		<p class="shared">
			<span class="gray">{lead}</span>{series(first.map((fact) => fact.label))}{#if rest.length > 0 && phase !== 'reading'}{' '}<button
					type="button"
					class="press more gray"
					aria-expanded={all}
					onclick={() => (all = !all)}>{all ? 'show fewer' : `and ${rest.length} more`}</button
				>{:else}.{/if}
		</p>
		{#if all && rest.length > 0}
			<ul class="facts gray" transition:unfold>
				{#each rest as fact (fact.label)}
					<li>{fact.label}{#if fact.count < count}, {fact.count} of {count}{/if}</li>
				{/each}
			</ul>
		{/if}
	</div>
{/if}

<style>
	.evidence {
		display: grid;
		gap: 0.5rem;
	}

	.shared {
		color: var(--ink);
		font-size: 0.9375rem;
		line-height: 1.5;
	}

	.facts {
		columns: 2 12rem;
		column-gap: 1.5rem;
		font-size: 0.9375rem;
	}
</style>
