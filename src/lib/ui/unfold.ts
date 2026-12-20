import { cubicOut } from 'svelte/easing';
import { prefersReducedMotion } from 'svelte/motion';
import type { TransitionConfig } from 'svelte/transition';

/* A panel that opens in place */
export const PANEL = {
	/** ms to open or close */
	open: 160
};

/** Opens or closes a panel by its own height; only the height is read from the node. */
export function unfold(node: Readonly<Pick<HTMLElement, 'offsetHeight'>>): TransitionConfig {
	const height = node.offsetHeight;
	return {
		duration: prefersReducedMotion.current ? 0 : PANEL.open,
		easing: cubicOut,
		css: (t) => `overflow: hidden; block-size: ${t * height}px; opacity: ${t};`
	};
}
