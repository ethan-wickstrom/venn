import { readFileSync } from 'node:fs';
import * as S from 'effect/Schema';
import type { Plugin } from 'vite';

const field = S.NonEmptyString.check(S.isTrimmed());
const notice = S.Struct({ name: field, version: field, identifier: field, text: field });
export const decodeNotices = S.decodeSync(S.fromJsonString(S.NonEmptyArray(notice)));
export const decodePackage = S.decodeSync(S.fromJsonString(S.Struct({ name: field, version: field, license: field })));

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
			const notices = [...decodeNotices(asset.source)];
			const covered = new Set(notices.map(entry => entry.name));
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
					const pkg = decodePackage(read('package.json'));
					if (pkg.name !== name) this.error(`Expected ${name}, found ${pkg.name}`);
					// Vite appends its build-time dependency inventory after the core license.
					const text = read(file).split('\n# Licenses of bundled dependencies')[0].trim();
					if (!text) this.error(`Empty license for ${name}`);
					notices.push({ name, version: pkg.version, identifier: pkg.license, text });
					covered.add(name);
				}
			}
			asset.source = JSON.stringify(notices, null, 2);
		}
	}
};
