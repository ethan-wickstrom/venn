/* ─────────────────────────────────────────────────────────
 * TUNED VALUES
 *
 * The values I set by eye rather than by rule: the finale's timing, the morph of the guess, the two sizes of the
 * guess, the halo while I read, and the shape of the color field. Components read them from here.
 *
 * In a dev build a DialKit panel (lib/ui/Dials.svelte) writes into this object, so the values can be tuned on the
 * running page and the chosen ones copied back here. In production nothing writes to it and DialKit is not in the
 * bundle.
 * ───────────────────────────────────────────────────────── */

export const TUNE = $state({
	finale: {
		/** ms after confirming before the rows start to fill the circle */
		rowsAt: 250,
		/** ms between one row and the next */
		rowStep: 6,
		/** ms for one row to appear */
		rowEach: 260,
		/** px, the side of a row's square */
		rowSize: 5,
		/** a row's opacity */
		rowInk: 0.85,
		/** ms after confirming before "Got it in N questions." */
		landAt: 450
	},
	morph: {
		/** ms for a word that left to fade and close */
		leave: 240,
		/** ms before a new word opens */
		arriveAt: 60,
		/** ms for a new word to open and appear */
		arrive: 300,
		/** px of blur a new word sharpens from */
		blur: 4
	},
	guess: {
		/** px while a question is open */
		asking: 24,
		/** px when no question is open, and in the finale */
		full: 32,
		/** ms the sentence takes to settle after it changes size */
		step: 180,
		/** ms before it steps up, so the words that leave have closed */
		growAt: 200
	},
	halo: {
		/** ms for one breath while I read */
		breath: 1600,
		/** the ring's opacity at rest */
		low: 0.06,
		/** and at the top of a breath */
		high: 0.22
	},
	field: {
		/** how fast the field flows while I think */
		speed: 0.55,
		distortion: 0.85,
		swirl: 0.12,
		scale: 1.1
	}
});
