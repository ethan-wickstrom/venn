import * as Num from 'effect/Number';
import * as Str from 'effect/String';
import { prefersReducedMotion } from 'svelte/motion';

function bezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
	const cx = 3 * x1;
	const bx = 3 * (x2 - x1) - cx;
	const ax = 1 - cx - bx;
	const cy = 3 * y1;
	const by = 3 * (y2 - y1) - cy;
	const ay = 1 - cy - by;
	const x = (s: number) => ((ax * s + bx) * s + cx) * s;
	const y = (s: number) => ((ay * s + by) * s + cy) * s;
	const dx = (s: number) => (3 * ax * s + 2 * bx) * s + cx;
	return (t) => {
		if (t <= 0) return 0;
		if (t >= 1) return 1;
		let s = t;
		for (let i = 0; i < 8; i++) {
			const error = x(s) - t;
			if (Math.abs(error) < 1e-6) return y(s);
			const slope = dx(s);
			if (Math.abs(slope) < 1e-6) break;
			s -= error / slope;
		}
		let low = 0;
		let high = 1;
		s = t;
		while (high - low > 1e-7) {
			if (x(s) < t) low = s;
			else high = s;
			s = (low + high) / 2;
		}
		return y(s);
	};
}

export const EASE_OUT_CSS = 'cubic-bezier(0.23, 1, 0.32, 1)';

export const easeInOut = bezier(0.77, 0, 0.175, 1);

let input: 'pointer' | 'keyboard' = 'pointer';
export function noteInput(event: Readonly<Pick<KeyboardEvent | PointerEvent, 'type'>>): void {
	input = Str.startsWith(event.type, 'key') ? 'keyboard' : 'pointer';
}
export const fromKeyboard = (): boolean => input === 'keyboard';
export const still = (): boolean => prefersReducedMotion.current;

export function moveMs(distance: number): number {
	if (still() || fromKeyboard()) return 0;
	return Num.clamp(2 * distance, { minimum: 150, maximum: 270 });
}

/** The reveal when the first guess lands, Superlogical's: each part rises 12px and sharpens from 3px of blur over
 *  600ms, 40ms after the one before. It is the one long motion on the page, because it happens once. */
export const REVEAL = { rise: 12, blur: 3, duration: 600, step: 40, most: 8 };
const EASE_REVEAL_CSS = 'cubic-bezier(0.22, 1, 0.36, 1)';
export const revealDelay = (index: number): number => Math.min(index, REVEAL.most) * REVEAL.step;

export function reveal({ index = 0, flat = false }: { readonly index?: number; readonly flat?: boolean } = {}) {
	return (node: unknown): (() => void) => {
		if (still() || !(node instanceof HTMLElement)) return () => {};
		node.style.opacity = '0';
		let frame = requestAnimationFrame(() => {
			frame = requestAnimationFrame(() => {
				node.style.opacity = '';
				const from = flat ? { opacity: 0 } : { opacity: 0, translate: `0 ${REVEAL.rise}px`, filter: `blur(${REVEAL.blur}px)` };
				const to = flat ? { opacity: 1 } : { opacity: 1, translate: '0 0', filter: 'blur(0)' };
				node.animate([from, to], { duration: REVEAL.duration, delay: revealDelay(index), easing: EASE_REVEAL_CSS, fill: 'backwards' });
			});
		});
		return () => {
			cancelAnimationFrame(frame);
			node.style.opacity = '';
		};
	};
}

/** Jakub Krehel's icon swap: the new mark grows from a quarter of its size and sharpens from 4px of blur, 300ms.
 *  Under reduced motion it only fades. */
const swapEase = bezier(0.2, 0, 0, 1);
export function swap(_node?: unknown) {
	if (still()) return { duration: 150, css: (t: number) => `opacity: ${t}` };
	return {
		duration: 300,
		easing: swapEase,
		css: (t: number, u: number) =>
			`opacity: ${t}; scale: ${0.25 + 0.75 * t}; filter: ${u > 0.001 ? `blur(${u * 4}px)` : 'none'}`
	};
}

