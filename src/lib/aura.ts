export type Rgb = [number, number, number];

export function resting(): Rgb[] {
	const style = getComputedStyle(document.documentElement);
	return [1, 2, 3, 4].map((n) => hex(style.getPropertyValue(`--aura-${n}`).trim() || '#dccbf4'));
}

function hex(value: string): Rgb {
	const n = parseInt(value.slice(1), 16);
	return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
