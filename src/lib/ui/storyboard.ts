/* ─────────────────────────────────────────────────────────
 * THE ANSWER STORYBOARD
 *
 * One answer moves the whole page, so its timing lives here and each animated component reads its part.
 * The engine computes every change first. The page then moves from the old View to the new one.
 * `at` values are ms. The question's are counted from the press, the rest from the moment the new View lands.
 *
 *    0ms   the pressed button shrinks to 0.97 and dims, and the question text leaves (120ms)
 *    0ms   the answer's words travel from the question to the line of past answers
 *    0ms   the squares change, and the numbers roll to their new values (600ms)
 *    0ms   table rows move to their new places: 2ms per pixel, 150 to 270ms; rows leaving fade and fold (200ms)
 *  120ms   the next question arrives (200ms)
 *  200ms   a row that became sure flashes once (400ms)
 *  280ms   the folded rows leave the page
 *   any    a new press finishes the motion at once and starts the next
 *
 * Nothing waits on anything else, and nothing is staggered: an answer is a response, and a response starts at
 * once (Emil Kowalski's rule). An answer from the keyboard moves nothing in space. With reduced motion every part
 * changes at once, and the change line and the marks on changed rows say what moved.
 * ───────────────────────────────────────────────────────── */

import { EASE_OUT_CSS } from '#lib/motion.ts';

export const TIMING = {
	/** the question text starts to leave */
	questionOut: 0,
	/** squares and numbers change */
	numbers: 0,
	/** rows start to move, and leaving rows start to fold */
	rowsMove: 0,
	/** the next question starts to arrive */
	questionIn: 120,
	/** rows that became sure start their flash */
	flash: 200,
	/** folded rows are removed */
	sweep: 280
};

export const SETTLE = EASE_OUT_CSS;
