export const BOX = { width: 420, height: 300 };
const CENTER = { x: 210, y: 150 };

const LARGEST = [0, 104, 98, 80];
const SMALLEST = [0, 104, 50, 42];
const SPREAD = 0.55; // each circle's center lies this share of its radius from the middle, so the middle is in all

const PLACES: Record<number, [number, number][]> = {
	1: [[0, 0]],
	2: [
		[-1, 0],
		[1, 0]
	],
	3: [
		[0, -1],
		[-0.866, 0.5],
		[0.866, 0.5]
	]
};

const LABEL_ANGLES: Record<number, number[]> = {
	1: [-Math.PI / 2],
	2: [-Math.PI / 2 - 1.15, -Math.PI / 2 + 1.15],
	3: [-Math.PI / 2, Math.PI / 2 + 0.9, Math.PI / 2 - 0.9]
};

export const LETTER = 6.6; // average width of a letter of the label, in the drawing's units, at its 12.5 size
const MOST_SPAN = 1.7; // the widest a label's arc may be, in radians either side of its center
const SIDE_SPAN = 1.3; // the widest for circles side by side, whose names are set 1.15 radians off the top
const SMALLER = 11 / 12.5; // the one smaller size a long name may take
const ALONE_SPAN = 1.2; // a circle alone keeps its name over its top and under its bottom, off the steep sides

export interface Shape {
	key: string;
	title: string;
	chance: number;
	inside: string[];
}

export interface Thing {
	id: string;
	label: string;
	image?: string;
}

export interface Circle {
	key: string;
	x: number;
	y: number;
	r: number;
	label: string;
	full: string;
	path: string;
	angle: number;
	scale: number;
	cap: number;
	rest: string;
	chance: number;
	lead: boolean;
}

export function circles(lists: Shape[], guess: string | null): Circle[] {
	const n = Math.min(3, lists.length);
	if (n === 0) return [];
	const shown = lists.slice(0, n);
	const top = Math.max(...shown.map((list) => list.chance), 1e-6);
	const lead = shown[0].title;
	const own = (list: Shape, count: number) => {
		const share = Math.sqrt(Math.max(0, list.chance) / top);
		return count === 1 ? LARGEST[1] : SMALLEST[count] + (LARGEST[count] - SMALLEST[count]) * share;
	};
	const free = shown.filter((list) => !list.inside.some((key) => shown.some((other) => other.key === key)));
	const nestedIn = (list: Shape) => shown.filter((inner) => inner.inside.includes(list.key));
	const placed = new Map<string, { x: number; y: number; r: number }>();
	free.forEach((list, index) => {
		const holds = nestedIn(list).map((inner) => own(inner, free.length) * 1.5);
		const r = Math.min(LARGEST[free.length] + 12, Math.max(own(list, free.length), ...holds));
		const [dx, dy] = PLACES[free.length][index];
		placed.set(list.key, { x: CENTER.x + dx * r * SPREAD, y: CENTER.y + dy * r * SPREAD, r });
	});
	shown
		.filter((list) => !placed.has(list.key))
		.forEach((list, index) => {
			const outer = list.inside.map((key) => placed.get(key)).find(Boolean) ?? { x: CENTER.x, y: CENTER.y, r: LARGEST[1] };
			const r = Math.max(outer.r * 0.42, Math.min(own(list, free.length), outer.r * 0.66));
			const angle = index === 0 ? Math.PI * 0.15 : Math.PI * 0.85;
			const reach = outer.r - r - 12;
			placed.set(list.key, { x: outer.x + Math.cos(angle) * reach, y: outer.y + Math.sin(angle) * reach, r });
		});
	return shown.map((list) => {
		const { x, y, r } = placed.get(list.key)!;
		const nested = !free.includes(list);
		const angle = nested ? Math.PI / 2 : labelAngle(free.length, free.indexOf(list));
		const title = shortTitle(list.title, list.key === shown[0].key ? '' : lead);
		if (shown.length === 1) {
			const [top, rest] = split(title, fits(r, angle, ALONE_SPAN), fits(r, Math.PI / 2, ALONE_SPAN));
			const { path, label, scale } = arc(x, y, r, angle, top, ALONE_SPAN);
			const under = rest ? arc(x, y, r, Math.PI / 2, rest, ALONE_SPAN).label : '';
			return { key: list.key, x, y, r, label, rest: under, full: list.title, path, angle, scale, cap: ALONE_SPAN, chance: list.chance, lead: list.key === guess };
		}
		const cap = nested || free.length === 1 ? MOST_SPAN : SIDE_SPAN;
		const { path, label, scale } = arc(x, y, r, angle, title, cap);
		return { key: list.key, x, y, r, label, rest: '', full: list.title, path, angle, scale, cap, chance: list.chance, lead: list.key === guess };
	});
}

const labelAngle = (count: number, index: number) => LABEL_ANGLES[count][index];

const fits = (r: number, angle: number, cap: number) => Math.floor((2 * cap * radiusFor(r, angle)) / LETTER);

export function split(title: string, top: number, bottom: number): [string, string] {
	if (title.length <= top) return [title, ''];
	const words = title.split(' ');
	const rest = (i: number) => title.length - words.slice(0, i).join(' ').length - 1;
	let best = -1;
	let relative = -1;
	let preposition = -1;
	for (let i = 1, length = words[0].length; i < words.length; length += 1 + words[i].length, i++) {
		if (length > top) break;
		best = i;
		if (length < top * 0.35 || rest(i) > bottom) continue;
		if (relative < 0 && /^(that|which|who|whose)$/i.test(words[i])) relative = i;
		if (/^(in|of|from|by|with|on)$/i.test(words[i])) preposition = i;
	}
	const at = relative > 0 ? relative : preposition > 0 ? preposition : best;
	if (at <= 0) return [title, ''];
	return [words.slice(0, at).join(' '), words.slice(at).join(' ')];
}

export function shortTitle(title: string, lead: string): string {
	if (lead && title.startsWith(lead) && title.length > lead.length + 3) {
		return title.slice(lead.length).trim().replace(/^(that|which|and|who)\s+(are|were|is|was|have|had)?\s*/i, '');
	}
	return title;
}

export function common(shown: Circle[]): { x: number; y: number } {
	if (shown.length === 0) return CENTER;
	let best = { x: CENTER.x, y: CENTER.y, score: -Infinity };
	for (let x = 24; x <= BOX.width - 24; x += 4) {
		for (let y = 24; y <= BOX.height - 24; y += 4) {
			const score = Math.min(...shown.map((circle) => circle.r - Math.hypot(x - circle.x, y - circle.y)));
			if (score > best.score) best = { x, y, score };
		}
	}
	return best;
}

export function arc(x: number, y: number, r: number, angle: number, title: string, cap = MOST_SPAN) {
	const radius = radiusFor(r, angle);
	const room = (2 * cap * radius) / LETTER;
	const scale = title.length <= Math.floor(room) ? 1 : SMALLER;
	const fits = Math.floor(room / scale);
	const cut = title.slice(0, fits);
	const label = title.length <= fits ? title : cut.slice(0, Math.max(cut.lastIndexOf(' '), 1)).replace(/[\s,;:]+$/, '');
	return { label, scale, path: arcPath(x, y, r, angle, label.length * LETTER * scale, cap) };
}

const radiusFor = (r: number, angle: number) => (Math.sin(angle) > 0.2 ? r + 22 : r + 10);

export function arcPath(x: number, y: number, r: number, angle: number, length: number, cap = MOST_SPAN): string {
	const lower = Math.sin(angle) > 0.2;
	const radius = radiusFor(r, angle);
	const span = Math.min(cap, length / (2 * radius) + 0.08);
	const [from, to] = lower ? [angle + span, angle - span] : [angle - span, angle + span];
	const point = (a: number) => `${(x + radius * Math.cos(a)).toFixed(1)} ${(y + radius * Math.sin(a)).toFixed(1)}`;
	return `M ${point(from)} A ${radius.toFixed(1)} ${radius.toFixed(1)} 0 0 ${lower ? 0 : 1} ${point(to)}`;
}

export const AVATAR = 11; // the radius of an example's picture
export const ASKED = 15; // the radius of the asked thing's picture
const STEP = 25; // from one example's center to the next

export function cluster(count: number, at: { x: number; y: number } = CENTER): { x: number; y: number }[] {
	const PER_ROW = 3;
	const rows = Math.ceil(count / PER_ROW);
	return Array.from({ length: count }, (_, i) => {
		const row = Math.floor(i / PER_ROW);
		const inRow = Math.min(PER_ROW, count - row * PER_ROW);
		const column = i % PER_ROW;
		return { x: at.x + (column - (inRow - 1) / 2) * STEP, y: at.y + (row - (rows - 1) / 2) * STEP };
	});
}

export function placeFor(shown: Circle[], on: Set<string>, blockRows: number, at: { x: number; y: number } = CENTER): { x: number; y: number } {
	const GRID = 4;
	const EDGE = 24;
	const middle = { w: STEP * 1.5 + AVATAR + ASKED + 6, h: (STEP * Math.max(0, blockRows - 1)) / 2 + AVATAR + ASKED + 10 };
	let best = { x: CENTER.x, y: BOX.height - EDGE, score: -Infinity };
	for (let x = EDGE; x <= BOX.width - EDGE; x += GRID) {
		for (let y = EDGE; y <= BOX.height - EDGE - 18; y += GRID) {
			if (Math.abs(x - at.x) < middle.w && Math.abs(y - at.y) < middle.h) continue;
			let score = Infinity;
			for (const circle of shown) {
				const inside = circle.r - Math.hypot(x - circle.x, y - circle.y);
				score = Math.min(score, on.has(circle.key) ? inside : -inside);
			}
			score += (y - CENTER.y) * 0.02;
			if (score > best.score) best = { x, y, score };
		}
	}
	return best;
}

export function fill(
	circle: { x: number; y: number; r: number },
	count: number,
	avoid: { x: number; y: number; r: number }[]
): { x: number; y: number }[] {
	if (count <= 0) return [];
	const outer = circle.r - 10;
	const inner = Math.min(outer, Math.max(14, ...avoid.map((spot) => Math.hypot(spot.x - circle.x, spot.y - circle.y) + spot.r + 4)));
	let best = { rings: [outer], gap: Infinity };
	for (let m = 1; m <= 8; m++) {
		const rings = m === 1 ? [(inner + outer) / 2] : Array.from({ length: m }, (_, k) => inner + ((outer - inner) * k) / (m - 1));
		const between = m === 1 ? outer - inner : (outer - inner) / (m - 1);
		if (m > 1 && between < 9) break;
		const along = (2 * Math.PI * rings.reduce((sum, r) => sum + r, 0)) / count;
		const gap = Math.abs(along - Math.max(between, 11));
		if (along >= 8 && gap < best.gap) best = { rings, gap };
	}
	const length = best.rings.reduce((sum, r) => sum + r, 0);
	const shares = best.rings.map((r) => Math.floor((count * r) / length));
	for (let k = shares.length - 1; shares.reduce((a, b) => a + b, 0) < count; k = (k - 1 + shares.length) % shares.length) shares[k]++;
	return best.rings.flatMap((r, ring) =>
		Array.from({ length: shares[ring] }, (_, i) => {
			const angle = -Math.PI / 2 + ((i + (ring % 2) * 0.5) / shares[ring]) * Math.PI * 2;
			return { x: circle.x + r * Math.cos(angle), y: circle.y + r * Math.sin(angle) };
		})
	);
}
