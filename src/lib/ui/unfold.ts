import { cubicOut } from 'svelte/easing';
import { prefersReducedMotion } from 'svelte/motion';
import type { TransitionConfig } from 'svelte/transition';

/* A panel that opens in place */
export const PANEL = {
	open: 160 // ms to open or close
};

export function unfold(node: HTMLElement): TransitionConfig {
	const height = node.offsetHeight;
	return {
		duration: prefersReducedMotion.current ? 0 : PANEL.open,
		easing: cubicOut,
		css: (t) => `overflow: hidden; block-size: ${t * height}px; opacity: ${t};`
	};
}
