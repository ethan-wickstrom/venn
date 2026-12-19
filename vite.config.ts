import { defineConfig } from 'vitest/config';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';

export default defineConfig({
	plugins: [
		sveltekit({
			...(process.env.SITE_REVISION && { version: { name: process.env.SITE_REVISION } }),
			compilerOptions: {
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter: adapter()
		})
	],
	worker: { format: 'es' },
	// The lazy worker can otherwise trigger a second optimization and reload an in-progress session.
	optimizeDeps: { include: ['effect/Effect', 'effect/Schema'] },
	build: { license: { fileName: 'notices.json' } },
	server: { watch: { ignored: ['**/.amp/**'] } },
	test: {
		expect: { requireAssertions: true },
		projects: [
			{
				extends: './vite.config.ts',
				test: {
					name: 'server',
					environment: 'node',
					include: ['src/**/*.{test,spec}.{js,ts}'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			}
		]
	}
});
