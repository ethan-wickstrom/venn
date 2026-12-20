import * as Arr from 'effect/Array';
import * as Fn from 'effect/Function';
import * as Num from 'effect/Number';
import * as Option from 'effect/Option';
import * as Str from 'effect/String';
import { fold } from './data/english.ts';

export const BOX = { width: 420, height: 300 };
const CENTER = { x: 210, y: 150 };

/** How many circles stand side by side: none to three. */
type Count = 0 | 1 | 2 | 3;
const countOf = (length: number): Count => (length >= 3 ? 3 : length === 2 ? 2 : length === 1 ? 1 : 0);

const LARGEST: Readonly<Record<Count, number>> = { 0: 0, 1: 104, 2: 98, 3: 80 };
const SMALLEST: Readonly<Record<Count, number>> = { 0: 0, 1: 104, 2: 50, 3: 42 };
// Each circle's center lies this share of its radius from the middle, so the middle is in all.
const SPREAD = 0.55;

const PLACES: Readonly<Record<Count, ReadonlyArray<readonly [number, number]>>> = {
	0: [],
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

const LABEL_ANGLES: Readonly<Record<Count, ReadonlyArray<number>>> = {
	0: [],
	1: [-Math.PI / 2],
	2: [-Math.PI / 2 - 1.15, -Math.PI / 2 + 1.15],
	3: [-Math.PI / 2, Math.PI / 2 + 0.9, Math.PI / 2 - 0.9]
};

// The average width of a letter of the label, in the drawing's units, at its 12.5 size.
export const LETTER = 6.6;
// The widest a label's arc may be, in radians either side of its center.
const MOST_SPAN = 1.7;
// The widest for circles side by side, whose names are set 1.15 radians off the top.
const SIDE_SPAN = 1.3;
// The one smaller size a long name may take.
const SMALLER = 11 / 12.5;
// A circle alone keeps its name over its top and under its bottom, off the steep sides.
const ALONE_SPAN = 1.2;

export interface Shape {
	readonly key: string;
	readonly title: string;
	readonly chance: number;
	readonly inside: ReadonlyArray<string>;
}

export interface Thing {
	readonly id: string;
	readonly label: string;
}

export interface Circle {
	readonly key: string;
	readonly x: number;
	readonly y: number;
	readonly r: number;
	readonly label: string;
	readonly full: string;
	readonly path: string;
	readonly angle: number;
	readonly scale: number;
	readonly cap: number;
	readonly rest: string;
	readonly chance: number;
	readonly lead: boolean;
}

interface Point {
	readonly x: number;
	readonly y: number;
}

interface Spot extends Point {
	readonly r: number;
}

function draw(lists: ReadonlyArray<Shape>, guess: string | null): Array<Circle> {
	const shown = Arr.take(lists, 3);
	if (!Arr.isArrayNonEmpty(shown)) return [];
	const top = Math.max(...Fn.pipe(shown, Arr.map((list) => list.chance)), 1e-6);
	const first = Arr.headNonEmpty(shown);
	const own = (list: Shape, count: Count) => {
		const share = Math.sqrt(Math.max(0, list.chance) / top);
		return count === 1 ? LARGEST[1] : SMALLEST[count] + (LARGEST[count] - SMALLEST[count]) * share;
	};
	const free = Fn.pipe(
		shown,
		Arr.filter((list) => !Fn.pipe(list.inside, Arr.some((key) => Fn.pipe(shown, Arr.some((other) => other.key === key)))))
	);
	const count = countOf(free.length);
	const nestedIn = (list: Shape) => Fn.pipe(shown, Arr.filter((inner) => Arr.contains(inner.inside, list.key)));
	const placed = new Map<string, Spot>();
	for (const [list, [dx, dy]] of Arr.zip(free, PLACES[count])) {
		const holds = Fn.pipe(nestedIn(list), Arr.map((inner) => own(inner, count) * 1.5));
		const r = Math.min(LARGEST[count] + 12, Math.max(own(list, count), ...holds));
		placed.set(list.key, { x: CENTER.x + dx * r * SPREAD, y: CENTER.y + dy * r * SPREAD, r });
	}
	const unplaced = Fn.pipe(shown, Arr.filter((list) => !placed.has(list.key)));
	for (const [index, list] of unplaced.entries()) {
		const outer = Option.getOrElse(
			Fn.pipe(list.inside, Arr.findFirst((key) => Option.fromUndefinedOr(placed.get(key)))),
			() => ({ x: CENTER.x, y: CENTER.y, r: LARGEST[1] })
		);
		const r = Num.clamp(own(list, count), { minimum: outer.r * 0.42, maximum: outer.r * 0.66 });
		const angle = index === 0 ? Math.PI * 0.15 : Math.PI * 0.85;
		const reach = outer.r - r - 12;
		placed.set(list.key, { x: outer.x + Math.cos(angle) * reach, y: outer.y + Math.sin(angle) * reach, r });
	}
	const angles = new Map<Shape, number>();
	for (const [list, angle] of Arr.zip(free, LABEL_ANGLES[count])) if (!angles.has(list)) angles.set(list, angle);
	return Fn.pipe(shown, Arr.flatMap((list): Array<Circle> => {
		const spot = placed.get(list.key);
		if (spot === undefined) return [];
		const { x, y, r } = spot;
		const labelAngle = angles.get(list);
		const nested = labelAngle === undefined;
		const angle = labelAngle ?? Math.PI / 2;
		const title = shortTitle(list.title, list.key === first.key ? '' : first.title);
		if (shown.length === 1) {
			const [upper, lower] = split(title, fits(r, angle, ALONE_SPAN), fits(r, Math.PI / 2, ALONE_SPAN));
			const { path, label, scale } = arc(x, y, r, angle, upper, ALONE_SPAN);
			const under = lower === '' ? '' : arc(x, y, r, Math.PI / 2, lower, ALONE_SPAN).label;
			return [{ key: list.key, x, y, r, label, rest: under, full: list.title, path, angle, scale, cap: ALONE_SPAN, chance: list.chance, lead: list.key === guess }];
		}
		const cap = nested || count === 1 ? MOST_SPAN : SIDE_SPAN;
		const { path, label, scale } = arc(x, y, r, angle, title, cap);
		return [{ key: list.key, x, y, r, label, rest: '', full: list.title, path, angle, scale, cap, chance: list.chance, lead: list.key === guess }];
	}));
}

/** The circles for the first three lists, placed and labelled; `guess` marks the lead. */
export const circles: {
	(guess: string | null): (lists: ReadonlyArray<Shape>) => Array<Circle>;
	(lists: ReadonlyArray<Shape>, guess: string | null): Array<Circle>;
} = Fn.dual(2, draw);

const fits = (r: number, angle: number, cap: number) => Math.floor((2 * cap * radiusFor(r, angle)) / LETTER);

const RELATIVE = new Set(['that', 'which', 'who', 'whose']);
const PREPOSITION = new Set(['in', 'of', 'from', 'by', 'with', 'on']);

function split(title: string, top: number, bottom: number): readonly [string, string] {
	if (title.length <= top) return [title, ''];
	const words = Str.split(title, ' ');
	const rest = (i: number) => title.length - Arr.join(Arr.take(words, i), ' ').length - 1;
	let best = -1;
	let relative = -1;
	let preposition = -1;
	let length = Arr.headNonEmpty(words).length;
	for (const [index, word] of Arr.tailNonEmpty(words).entries()) {
		const i = index + 1;
		const before = length;
		length += 1 + word.length;
		if (before > top) break;
		best = i;
		if (before < top * 0.35 || rest(i) > bottom) continue;
		const lower = fold(word);
		if (relative < 0 && RELATIVE.has(lower)) relative = i;
		if (PREPOSITION.has(lower)) preposition = i;
	}
	const at = relative > 0 ? relative : preposition > 0 ? preposition : best;
	if (at <= 0) return [title, ''];
	return [Arr.join(Arr.take(words, at), ' '), Arr.join(Arr.drop(words, at), ' ')];
}

// Matched against `fold(text)`, which lowers case one UTF-16 unit at a time, so it reads as the `i` flag did.
const JOINT = /^(that|which|and|who)\s+(are|were|is|was|have|had)?\s*/u;

function shortTitle(title: string, lead: string): string {
	if (lead !== '' && Str.startsWith(title, lead) && title.length > lead.length + 3) {
		const rest = Str.trim(Str.slice(title, lead.length));
		return Option.match(Str.match(fold(rest), JOINT), {
			onNone: () => rest,
			onSome: (joint) => Str.slice(rest, joint[0].length)
		});
	}
	return title;
}

export function common(shown: ReadonlyArray<Circle>): Point {
	if (!Arr.isReadonlyArrayNonEmpty(shown)) return CENTER;
	let best = { x: CENTER.x, y: CENTER.y, score: -Infinity };
	for (let x = 24; x <= BOX.width - 24; x += 4) {
		for (let y = 24; y <= BOX.height - 24; y += 4) {
			const score = Fn.pipe(shown, Arr.map((circle) => circle.r - Math.hypot(x - circle.x, y - circle.y)), Arr.min(Num.Order));
			if (score > best.score) best = { x, y, score };
		}
	}
	return best;
}

function arc(x: number, y: number, r: number, angle: number, title: string, cap: number) {
	const radius = radiusFor(r, angle);
	const room = (2 * cap * radius) / LETTER;
	const scale = title.length <= Math.floor(room) ? 1 : SMALLER;
	const fits = Math.floor(room / scale);
	const cut = Str.slice(title, 0, fits);
	const space = Option.getOrElse(Str.lastIndexOf(cut, ' '), () => -1);
	const label = title.length <= fits ? title : Str.replace(Str.slice(cut, 0, Math.max(space, 1)), /[\s,;:]+$/u, '');
	return { label, scale, path: pathOf(x, y, r, angle, label.length * LETTER * scale, cap) };
}

const radiusFor = (r: number, angle: number) => (Math.sin(angle) > 0.2 ? r + 22 : r + 10);

function pathOf(x: number, y: number, r: number, angle: number, length: number, cap: number): string {
	const lower = Math.sin(angle) > 0.2;
	const radius = radiusFor(r, angle);
	const span = Math.min(cap, length / (2 * radius) + 0.08);
	const [from, to] = lower ? [angle + span, angle - span] : [angle - span, angle + span];
	const point = (a: number) => `${(x + radius * Math.cos(a)).toFixed(1)} ${(y + radius * Math.sin(a)).toFixed(1)}`;
	return `M ${point(from)} A ${radius.toFixed(1)} ${radius.toFixed(1)} 0 0 ${lower ? 0 : 1} ${point(to)}`;
}

/** The SVG path a label of `length` follows around the circle at (x, y) of radius r, centered on `angle`. */
export const arcPath: {
	(y: number, r: number, angle: number, length: number, cap: number): (x: number) => string;
	(x: number, y: number, r: number, angle: number, length: number, cap: number): string;
} = Fn.dual(6, pathOf);

// The radius of an example's disc.
export const AVATAR = 11;
// The radius of the asked thing's disc.
export const ASKED = 15;
// From one example's center to the next.
const STEP = 25;

/** Where `count` example discs sit, three to a row, centered on `at`. */
export const cluster: {
	(at: Point): (count: number) => Array<Point>;
	(count: number, at: Point): Array<Point>;
} = Fn.dual(2, (count: number, at: Point): Array<Point> => {
	const PER_ROW = 3;
	const rows = Math.ceil(count / PER_ROW);
	return Array.from({ length: count }, (_, i) => {
		const row = Math.floor(i / PER_ROW);
		const inRow = Math.min(PER_ROW, count - row * PER_ROW);
		const column = i % PER_ROW;
		return { x: at.x + (column - (inRow - 1) / 2) * STEP, y: at.y + (row - (rows - 1) / 2) * STEP };
	});
});

/** The free place for the asked thing: inside the circles in `on`, outside the rest, clear of the examples at `at`. */
export const placeFor: {
	(on: ReadonlySet<string>, blockRows: number, at: Point): (shown: ReadonlyArray<Circle>) => Point;
	(shown: ReadonlyArray<Circle>, on: ReadonlySet<string>, blockRows: number, at: Point): Point;
} = Fn.dual(4, (shown: ReadonlyArray<Circle>, on: ReadonlySet<string>, blockRows: number, at: Point): Point => {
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
});

function rings(circle: Spot, count: number, avoid: ReadonlyArray<Spot>): Array<Point> {
	if (count <= 0) return [];
	const outer = circle.r - 10;
	const inner = Math.min(outer, Math.max(14, ...Fn.pipe(avoid, Arr.map((spot) => Math.hypot(spot.x - circle.x, spot.y - circle.y) + spot.r + 4))));
	let best: { radii: ReadonlyArray<number>; gap: number } = { radii: [outer], gap: Infinity };
	for (let m = 1; m <= 8; m++) {
		const radii = m === 1 ? [(inner + outer) / 2] : Array.from({ length: m }, (_, k) => inner + ((outer - inner) * k) / (m - 1));
		const between = m === 1 ? outer - inner : (outer - inner) / (m - 1);
		if (m > 1 && between < 9) break;
		const along = (2 * Math.PI * Num.sumAll(radii)) / count;
		const gap = Math.abs(along - Math.max(between, 11));
		if (along >= 8 && gap < best.gap) best = { radii, gap };
	}
	const length = Num.sumAll(best.radii);
	const floors = Fn.pipe(best.radii, Arr.map((r) => Math.floor((count * r) / length)));
	// What the floors leave short goes one disc a ring, from the outermost ring inward and round again.
	const short = count - Num.sumAll(floors);
	const steps = short > 0 ? Math.ceil(short) : 0;
	const rounds = Math.floor(steps / floors.length);
	const left = steps % floors.length;
	const shares = Fn.pipe(floors, Arr.map((share, k) => share + rounds + (floors.length - 1 - k < left ? 1 : 0)));
	return Fn.pipe(
		Arr.zip(best.radii, shares),
		Arr.flatMap(([r, share], ring) =>
			Array.from({ length: share }, (_, i) => {
				const angle = -Math.PI / 2 + ((i + (ring % 2) * 0.5) / share) * Math.PI * 2;
				return { x: circle.x + r * Math.cos(angle), y: circle.y + r * Math.sin(angle) };
			})
		)
	);
}

/** Places for `count` discs in rings inside `circle`, outside the discs in `avoid`. */
export const fill: {
	(count: number, avoid: ReadonlyArray<Spot>): (circle: Spot) => Array<Point>;
	(circle: Spot, count: number, avoid: ReadonlyArray<Spot>): Array<Point>;
} = Fn.dual(3, rings);
