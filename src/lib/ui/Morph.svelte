<script lang="ts">
	/* ─────────────────────────────────────────────────────────
	 * MORPH STORYBOARD
	 *
	 * A sentence that changes by its words, not as a whole: words the old and new sentences share stay where they
	 * are and slide to their new places; words that left close up; words that arrived open in. The sentence says
	 * exactly what changed. ("the 4 Galilean moons" → "the 88 moons of Jupiter": "the" and "moons" stay, "Galilean"
	 * closes, "of Jupiter" opens; the count rolls on its own.)
	 *
	 *    0ms   leaving words fade and blur 3px, then close their width, both fast at first (240ms)
	 *   60ms   arriving words open their width, then fade in, sharpening from 4px of blur and rising 4px (380ms)
	 *          no word is ever seen cut off by its own width
	 *
	 * Words are matched by their longest common run (an LCS over the words), so order is kept. With reduced motion
	 * the new sentence is there at once.
	 * ───────────────────────────────────────────────────────── */
	import { onMount } from 'svelte';
	import { cubicIn, cubicOut } from 'svelte/easing';
	import { TUNE } from '#lib/tune.svelte.ts';

	export interface Part {
		text: string;
		tone?: string;
	}

	let { parts, end = '', still }: { parts: Part[]; end?: string; still: boolean } = $props();

	interface Word {
		id: number;
		text: string;
		tone: string;
	}

	let next = 0;
	let previous: Word[] = [];

	const split = (list: Part[]) =>
		list.flatMap((part) => part.text.split(/\s+/).filter((value) => Boolean(value)).map((text) => ({ text, tone: part.tone ?? '' })));

	const words = $derived.by(() => {
		const fresh = split(parts);
		const old = previous;
		const n = old.length;
		const m = fresh.length;
		const table = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
		for (let i = n - 1; i >= 0; i--)
			for (let j = m - 1; j >= 0; j--)
				table[i][j] = old[i].text === fresh[j].text && old[i].tone === fresh[j].tone ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
		const kept = new Map<number, number>();
		for (let i = 0, j = 0; i < n && j < m; ) {
			if (old[i].text === fresh[j].text && old[i].tone === fresh[j].tone) kept.set(j++, old[i++].id);
			else if (table[i + 1][j] >= table[i][j + 1]) i++;
			else j++;
		}
		previous = fresh.map((word, index) => ({ ...word, id: kept.get(index) ?? next++ }));
		return previous;
	});

	const share = (t: number, from: number, to: number) => Math.min(1, Math.max(0, (t - from) / (to - from)));
	const part = (t: number, from: number, to: number) => cubicOut(share(t, from, to));
	// A leaving word's t runs from 1 down to 0, so an ease-in on t is an ease-out in time: it changes fast at first.
	const partLeaving = (t: number, from: number, to: number) => cubicIn(share(t, from, to));

	const SPACE = 0.3; // em, the width of a space in Host Grotesk (measured: 0.307)
	const gap = (node: HTMLElement) => (node.classList.contains('spaced') ? SPACE : 0);

	const widthOf = (node: HTMLElement) => node.getBoundingClientRect().width / parseFloat(getComputedStyle(node).fontSize);

	function arrive(node: HTMLElement) {
		if (still || first) return { duration: 0 };
		const width = widthOf(node);
		return {
			delay: TUNE.morph.arriveAt,
			duration: TUNE.morph.arrive,
			css: (t: number) => {
				const room = part(t, 0, 0.3);
				const seen = part(t, 0.3, 1);
				return `max-width: ${room * width}em; margin-inline-end: ${room * gap(node)}em; opacity: ${seen}; filter: blur(${(1 - seen) * TUNE.morph.blur}px); translate: 0 ${(1 - seen) * 4}px`;
			}
		};
	}

	function leave(node: HTMLElement) {
		if (still) return { duration: 0 };
		const width = widthOf(node);
		return {
			duration: TUNE.morph.leave,
			css: (t: number) => {
				const seen = partLeaving(t, 0.55, 1);
				const room = partLeaving(t, 0, 0.7);
				return `max-width: ${room * width}em; margin-inline-end: ${room * gap(node)}em; opacity: ${seen}; filter: blur(${(1 - seen) * 3}px)`;
			}
		};
	}

	let first = true;
	onMount(() => queueMicrotask(() => (first = false)));
</script>

<span class="morph"
	>{#each words as word, index (word.id)}<span class="word {word.tone}" class:spaced={index < words.length - 1} in:arrive out:leave
			>{word.text}{#if index === words.length - 1}{end}{/if}</span
		>{/each}</span
>

<style>
	.word {
		display: inline-block;
		white-space: nowrap;
		vertical-align: baseline;
	}

	.word.spaced {
		margin-inline-end: 0.3em;
	}
</style>
