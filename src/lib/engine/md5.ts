// MD5 of a UTF-8 string, as hex. Wikimedia Commons files live under a path made from the MD5 of their name, so a
// thumbnail address can be built without asking anyone (RFC 1321).

const S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

export function md5(text: string): string {
	const bytes = new TextEncoder().encode(text);
	const length = ((bytes.length + 8) >>> 6) + 1;
	const words = new Uint32Array(length * 16);
	for (let i = 0; i < bytes.length; i++) words[i >> 2] |= bytes[i] << ((i % 4) * 8);
	words[bytes.length >> 2] |= 0x80 << ((bytes.length % 4) * 8);
	words[length * 16 - 2] = (bytes.length * 8) >>> 0;
	words[length * 16 - 1] = Math.floor((bytes.length * 8) / 2 ** 32);
	let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
	for (let block = 0; block < words.length; block += 16) {
		let a = a0, b = b0, c = c0, d = d0;
		for (let i = 0; i < 64; i++) {
			let f, g;
			if (i < 16) { f = (b & c) | (~b & d); g = i; } else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; } else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; } else { f = c ^ (b | ~d); g = (7 * i) % 16; }
			const next = d; d = c; c = b;
			const sum = (a + f + K[i] + words[block + g]) >>> 0;
			b = (b + ((sum << S[i]) | (sum >>> (32 - S[i])))) >>> 0;
			a = next;
		}
		a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
	}
	return [a0, b0, c0, d0].map((x) => [0, 8, 16, 24].map((s) => ((x >>> s) & 255).toString(16).padStart(2, '0')).join('')).join('');
}

/** A Commons thumbnail address at one of the widths Wikimedia serves (20, 40, 60, 120, 250 ...). */
export function thumbnail(fileUrl: string, width = 120) {
	const name = decodeURIComponent(fileUrl.slice(fileUrl.lastIndexOf('/') + 1)).replace(/ /g, '_');
	const hash = md5(name);
	const suffix = /\.svg$/i.test(name) ? '.png' : /\.tiff?$/i.test(name) ? '.jpg' : '';
	const encoded = encodeURIComponent(name).replace(/%2C/g, ',').replace(/%28/g, '(').replace(/%29/g, ')');
	return `https://upload.wikimedia.org/wikipedia/commons/thumb/${hash[0]}/${hash.slice(0, 2)}/${encoded}/${width}px-${encoded}${suffix}`;
}
