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
		rowsAt: 250, // ms after confirming before the rows start to fill the circle
		rowStep: 6, // ms between one row and the next
		rowEach: 260, // ms for one row to appear
		rowSize: 5, // px, the side of a row's square
		rowInk: 0.85, // a row's opacity
		landAt: 450 // ms after confirming before the squares sweep full and "Got it in N questions." follows
	},
	morph: {
		leave: 240, // ms for a word that left to fade and close
		arriveAt: 60, // ms before a new word opens
		arrive: 300, // ms for a new word to open and appear
		blur: 4 // px of blur a new word sharpens from
	},
	guess: {
		asking: 24, // px while a question is open
		full: 32, // px when no question is open, and in the finale
		step: 180, // ms the sentence takes to settle after it changes size
		growAt: 200 // ms before it steps up, so the words that leave have closed
	},
	halo: {
		breath: 1600, // ms for one breath while I read
		low: 0.06, // the ring's opacity at rest
		high: 0.22 // and at the top of a breath
	},
	field: {
		speed: 0.55, // how fast the field flows while I think
		distortion: 0.85,
		swirl: 0.12,
		scale: 1.1
	}
});
