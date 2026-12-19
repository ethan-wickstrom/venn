import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';

// Vite's license collector skips virtual modules, including the bundlers' own browser code.
const helpers = new Map([
	['\0vite/preload-helper.js', { name: 'vite', file: 'LICENSE.md' }],
	['\0rolldown/runtime.js', { name: 'rolldown', file: 'LICENSE' }]
]);

export const runtimeNotices: Plugin = {
	name: 'runtime-notices',
	applyToEnvironment: environment => environment.name === 'client',
	generateBundle: {
		order: 'post',
		handler(_, bundle) {
			const asset = bundle['notices.json'];
			if (asset?.type !== 'asset' || typeof asset.source !== 'string') this.error('Missing Vite license report');
			const notices: { name: string; version: string; identifier: string; text: string }[] = JSON.parse(asset.source);
			const covered = new Set(notices.filter(entry => entry.text?.trim()).map(entry => entry.name));
			for (const chunk of Object.values(bundle)) {
				if (chunk.type !== 'chunk') continue;
				for (const id of chunk.moduleIds) {
					if (!id.startsWith('\0')) {
						const name = id.match(/.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1];
						if (name && !covered.has(name)) this.error(`${chunk.fileName}: missing notice for ${name}`);
						continue;
					}
					const helper = helpers.get(id);
					if (!helper) this.error(`${chunk.fileName}: review virtual module ${JSON.stringify(id)} for attribution`);
					const { name, file } = helper;
					if (covered.has(name)) continue;
					const read = (path: string) => readFileSync(`node_modules/${name}/${path}`, 'utf8');
					const { version, license } = JSON.parse(read('package.json'));
					// Vite appends its build-time dependency inventory after the core license.
					const text = read(file).split('\n# Licenses of bundled dependencies')[0].trim();
					if (!text || !license || !version) this.error(`Incomplete notice for ${name}`);
					notices.push({ name, version, identifier: license, text });
					covered.add(name);
				}
			}
			asset.source = JSON.stringify(notices, null, 2);
		}
	}
};
