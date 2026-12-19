export type Bits = Uint32Array;

export const empty = (n: number): Bits => new Uint32Array(Math.ceil(n / 32) || 1);

export const and = (a: Bits, b: Bits): Bits => {
	const out = new Uint32Array(a.length);
	for (let i = 0; i < a.length; i++) out[i] = a[i] & b[i];
	return out;
};

export const subset = (a: Bits, b: Bits) => {
	for (let i = 0; i < a.length; i++) if ((a[i] & ~b[i]) !== 0) return false;
	return true;
};

export const same = (a: Bits, b: Bits) => {
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
};

export const setBit = (bits: Bits, i: number) => { bits[i >>> 5] |= 1 << (i & 31); };

export const getBit = (bits: Bits, i: number): 0 | 1 => ((bits[i >>> 5] >>> (i & 31)) & 1) as 0 | 1;

export const sizeOf = (bits: Bits) => {
	let n = 0;
	for (let w of bits) { w -= (w >>> 1) & 0x55555555; w = (w & 0x33333333) + ((w >>> 2) & 0x33333333); n += (((w + (w >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; }
	return n;
};

/** The positions of the set bits, in order. */
export const members = (bits: Bits): number[] => {
	const out = [];
	for (let w = 0; w < bits.length; w++) {
		let word = bits[w];
		while (word !== 0) {
			const low = word & -word;
			out.push(w * 32 + 31 - Math.clz32(low));
			word ^= low;
		}
	}
	return out;
};

export const hash = (bits: Bits) => {
	let h = 2166136261;
	for (const w of bits) { h ^= w; h = Math.imul(h, 16777619); }
	return h >>> 0;
};

export const grow = (bits: Bits, n: number) => {
	const out = empty(n);
	out.set(bits.subarray(0, Math.min(bits.length, out.length)));
	return out;
};
