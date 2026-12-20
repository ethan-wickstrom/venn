import * as Arr from 'effect/Array';
import * as Str from 'effect/String';
import { defineConfig } from 'vitest/config';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { runtimeNotices } from './scripts/runtime-notices.ts';

const revision = process.env['SITE_REVISION'];

export default defineConfig({
	plugins: [
		sveltekit({
			...(revision !== undefined && revision !== '' ? { version: { name: revision } } : {}),
			compilerOptions: {
				runes: ({ filename }) =>
					Arr.contains(Str.split(filename, /[/\\]/u), 'node_modules') ? undefined : true
			},
			adapter: adapter()
		}),
		runtimeNotices
	],
	// Discover the lazy engine's dependencies before a session starts.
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
					include: ['src/**/*.{test,spec}.{js,ts}', 'scripts/*.test.ts'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			}
		]
	}
});
