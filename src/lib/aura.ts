import * as Arr from 'effect/Array';
import * as Fn from 'effect/Function';
import * as Str from 'effect/String';

export type Rgb = [number, number, number];

export function resting(): Array<Rgb> {
	const style = getComputedStyle(document.documentElement);
	return Fn.pipe([1, 2, 3, 4], Arr.map((n) => {
		const value = Str.trim(style.getPropertyValue(`--aura-${n}`));
		return hex(value === '' ? '#dccbf4' : value);
	}));
}

function hex(value: string): Rgb {
	const n = Number.parseInt(Str.slice(value, 1), 16);
	return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
