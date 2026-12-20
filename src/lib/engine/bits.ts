import * as Function from 'effect/Function';

/** A set of positions, one bit each, 32 to a word. */
export type Bits = Readonly<Uint32Array>;
/** Bits that are read and not written. */
export type ReadBits = Bits;

/** A mutable builder for a bit set, finalized without copying. */
export interface BitWriter {
	readonly set: (i: number) => void;
	readonly bits: () => Bits;
}

export const builder = (n: number): BitWriter => {
	const words = Math.ceil(n / 32);
	const raw = new Uint32Array(words > 0 ? words : 1);
	return {
		set: (i: number) => {
			const w = i >>> 5;
			raw[w] = (raw[w] ?? 0) | (1 << (i & 31));
		},
		bits: () => raw
	};
};

/** The word at `w`. A word past the end holds no bits, as bitwise operators read a missing element. */
const wordAt = (bits: ReadBits, w: number): number => bits[w] ?? 0;

export const empty = (n: number): Bits => {
	const words = Math.ceil(n / 32);
	return new Uint32Array(words > 0 ? words : 1);
};

export const and: {
	(b: ReadBits): (a: ReadBits) => Bits;
	(a: ReadBits, b: ReadBits): Bits;
} = Function.dual(2, (a: ReadBits, b: ReadBits): Bits => {
	const out = new Uint32Array(a.length);
	for (let w = 0; w < a.length; w++) out[w] = wordAt(a, w) & wordAt(b, w);
	return out;
});

export const subset: {
	(b: ReadBits): (a: ReadBits) => boolean;
	(a: ReadBits, b: ReadBits): boolean;
} = Function.dual(2, (a: ReadBits, b: ReadBits): boolean => {
	for (let w = 0; w < a.length; w++) if ((wordAt(a, w) & ~wordAt(b, w)) !== 0) return false;
	return true;
});

export const same: {
	(b: ReadBits): (a: ReadBits) => boolean;
	(a: ReadBits, b: ReadBits): boolean;
} = Function.dual(2, (a: ReadBits, b: ReadBits): boolean => {
	for (let w = 0; w < a.length; w++) if (a[w] !== b[w]) return false;
	return true;
});

export const getBit: {
	(i: number): (bits: ReadBits) => 0 | 1;
	(bits: ReadBits, i: number): 0 | 1;
} = Function.dual(2, (bits: ReadBits, i: number): 0 | 1 => ((wordAt(bits, i >>> 5) >>> (i & 31)) & 1) === 1 ? 1 : 0);

export const sizeOf = (bits: ReadBits): number => {
	let n = 0;
	for (let w of bits) { w -= (w >>> 1) & 0x55555555; w = (w & 0x33333333) + ((w >>> 2) & 0x33333333); n += (((w + (w >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; }
	return n;
};

/** The positions of the set bits, in order. */
export const members = (bits: ReadBits): Array<number> => {
	const out: Array<number> = [];
	for (let w = 0; w < bits.length; w++) {
		let word = wordAt(bits, w);
		while (word !== 0) {
			const low = word & -word;
			out.push(w * 32 + 31 - Math.clz32(low));
			word ^= low;
		}
	}
	return out;
};

export const hash = (bits: ReadBits): number => {
	let h = 2166136261;
	for (const w of bits) { h ^= w; h = Math.imul(h, 16777619); }
	return h >>> 0;
};

export const grow: {
	(n: number): (bits: ReadBits) => Bits;
	(bits: ReadBits, n: number): Bits;
} = Function.dual(2, (bits: ReadBits, n: number): Bits => {
	const out = empty(n);
	out.set(bits.subarray(0, Math.min(bits.length, out.length)));
	return out;
});
