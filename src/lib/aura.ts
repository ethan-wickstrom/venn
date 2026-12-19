export type Rgb = [number, number, number];

export function resting(): Rgb[] {
	const style = getComputedStyle(document.documentElement);
	return [1, 2, 3, 4].map((n) => hex(style.getPropertyValue(`--aura-${n}`).trim() || '#dccbf4'));
}

const TONE = { lightness: [0.3, 0.38], chroma: 0.075 };

const SAMPLE = 24; // px per side when a picture is read

function hex(value: string): Rgb {
	const n = parseInt(value.slice(1), 16);
	return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function toOklch([r, g, b]: Rgb): [number, number, number] {
	const [lr, lg, lb] = [toLinear(r), toLinear(g), toLinear(b)];
	const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
	const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
	const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
	const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
	const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
	const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
	return [L, Math.hypot(A, B), Math.atan2(B, A)];
}

function fromOklch([L, C, h]: [number, number, number]): Rgb {
	const A = C * Math.cos(h);
	const B = C * Math.sin(h);
	const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
	const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
	const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
	const rgb = [
		4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
		-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
		-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
	];
	return rgb.map((c) => Math.min(1, Math.max(0, toGamma(c)))) as Rgb;
}

export function soften(color: Rgb, index = 0): Rgb {
	const [L, C, h] = toOklch(color);
	const { lightness, chroma } = TONE;
	const lift = lightness[0] + (lightness[1] - lightness[0]) * Math.min(1, Math.max(0, L));
	const colorful = C < 0.02 ? 0.012 : Math.min(chroma, C * 0.9 + 0.02);
	return fromOklch([lift, colorful, h + (index % 2 === 0 ? 0 : 0.35)]);
}

const cache = new Map<string, Promise<Rgb | null>>();

export function colorOf(url: string): Promise<Rgb | null> {
	const known = cache.get(url);
	if (known) return known;
	const promise = new Promise<Rgb | null>((resolve) => {
		const image = new Image();
		image.crossOrigin = 'anonymous';
		image.decoding = 'async';
		image.onload = () => {
			try {
				const canvas = document.createElement('canvas');
				canvas.width = SAMPLE;
				canvas.height = SAMPLE;
				const context = canvas.getContext('2d', { willReadFrequently: true });
				if (!context) return resolve(null);
				context.drawImage(image, 0, 0, SAMPLE, SAMPLE);
				const data = context.getImageData(0, 0, SAMPLE, SAMPLE).data;
				const BINS = 12;
				const bins = Array.from({ length: BINS }, () => ({ weight: 0, sum: [0, 0, 0] as Rgb }));
				for (let i = 0; i < data.length; i += 4) {
					if (data[i + 3] < 128) continue;
					const x = ((i / 4) % SAMPLE) / (SAMPLE - 1) - 0.5;
					const y = Math.floor(i / 4 / SAMPLE) / (SAMPLE - 1) - 0.5;
					const middle = Math.exp(-(x * x + y * y) / 0.05);
					const [r, g, b] = [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255];
					const high = Math.max(r, g, b);
					const chroma = high - Math.min(r, g, b);
					if (chroma < 0.06) continue;
					const hue = high === r ? ((g - b) / chroma + 6) % 6 : high === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
					const bin = bins[Math.floor((hue / 6) * BINS) % BINS];
					const weight = chroma * middle;
					bin.weight += weight;
					bin.sum = [bin.sum[0] + r * weight, bin.sum[1] + g * weight, bin.sum[2] + b * weight];
				}
				const best = bins.reduce((top, bin) => (bin.weight > top.weight ? bin : top));
				if (best.weight === 0) return resolve(null);
				resolve([best.sum[0] / best.weight, best.sum[1] / best.weight, best.sum[2] / best.weight]);
			} catch {
				resolve(null);
			}
		};
		image.onerror = () => resolve(null);
		image.src = url;
	});
	cache.set(url, promise);
	return promise;
}

export async function paletteOf(urls: string[]): Promise<Rgb[]> {
	const colors = (await Promise.all(urls.slice(0, 4).map(colorOf))).filter((color): color is Rgb => color !== null);
	if (colors.length === 0) return resting();
	return Array.from({ length: 4 }, (_, index) => soften(colors[index % colors.length], Math.floor(index / colors.length)));
}

export const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

export const css = ([r, g, b]: Rgb) => `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})`;
