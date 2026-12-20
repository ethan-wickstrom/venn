import { antipattern, correctness, effectNative, strict, style } from '@effect/tsgo/oxlint-presets';
import { defineConfig } from 'oxlint';

/**
 * Every Effect rule is on. The category presets turn each rule on as a warning, `strict` makes the default ones
 * errors, and `denyWarnings` fails the run on any of them. A rule is switched off only below, each with its reason.
 * The `maintainers` preset is left out: it checks the stability of a library's published types, and this is an app.
 */
export default defineConfig({
	extends: [correctness, antipattern, effectNative, style, strict],
	plugins: ['typescript', 'unicorn', 'oxc', 'import', 'promise', 'vitest'],
	categories: { correctness: 'error', suspicious: 'error', perf: 'error' },
	options: { typeAware: true, typeCheck: false, denyWarnings: true, reportUnusedDisableDirectives: 'error' },
	ignorePatterns: ['node_modules', 'build', '.svelte-kit', 'repos', '.amp', '.claude', '.agents'],
	rules: {
		// The Effect guide defines every service with `static readonly layer` (node_modules/effect/AGENTS.md).
		'effecttsgo/no-static-layer-on-service': 'off',
		// These ask for Effect's Array, String and Record helpers in place of every native method. The rule docs
		// call the swap one with semantic caveats, and Effect's own examples call native methods on plain data.
		'effecttsgo/prefer-effect-array': 'off',
		'effecttsgo/prefer-effect-string': 'off',
		'effecttsgo/prefer-effect-record': 'off',
		// Data-first and data-last overloads are for a library's own API; nothing here pipes the app's functions.
		'effecttsgo/missing-pipeable-signature': 'off',
		// `_tag` is how this code tells every union apart.
		'no-underscore-dangle': ['error', { allow: ['_tag'] }],
		// The project models real types instead of asserting them (AGENTS.md); `as const` and `satisfies` stay.
		'typescript/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
		'typescript/no-explicit-any': 'error',
		'typescript/no-floating-promises': ['error', { ignoreVoid: false }],
		'typescript/no-unnecessary-condition': 'error',
		'typescript/ban-ts-comment': 'error',
		'typescript/no-deprecated': 'error',
		'import/no-default-export': 'error',
		'unicorn/prefer-module': 'error'
	},
	overrides: [
		{
			// Each test is its own entry point: it provides the layers it runs on.
			files: ['**/*.test.ts'],
			rules: {
				'effecttsgo/strict-effect-provide': 'off',
				// @effect/vitest's test blocks, so an `expect` inside them counts as inside a test.
				'vitest/no-standalone-expect': [
					'error',
					{ additionalTestBlockFunctions: ['it.effect', 'it.effect.each', 'it.live', 'it.layer', 'it.prop', 'it.flakyTest'] }
				]
			}
		},
		{
			// The program roots: the page's runtime and the scripts that Bun runs.
			files: ['src/lib/start.ts', 'scripts/*.ts'],
			rules: { 'effecttsgo/strict-effect-provide': 'off' }
		},
		{
			// Vite and Oxlint read their configuration from a default export, in Node.
			files: ['*.config.ts'],
			rules: {
				'import/no-default-export': 'off',
				'effecttsgo/node-builtin-import': 'off',
				'effecttsgo/process-env': 'off'
			}
		}
	]
});
