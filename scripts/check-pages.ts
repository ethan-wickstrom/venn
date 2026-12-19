// Exercise the actual static files, without Vite's fallback routes or a live Wikidata dependency.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import * as S from 'effect/Schema';
import { decodeNotices } from './runtime-notices.ts';

const types: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.html': 'text/html', '.json': 'application/json', '.txt': 'text/plain' };
const files = new Set<string>();
let bytes = 0;
assert(lstatSync('build').isDirectory());
for (const name of readdirSync('build', { recursive: true, encoding: 'utf8' })) {
	const stat = lstatSync(join('build', name));
	if (stat.isDirectory()) continue;
	assert(stat.isFile() && stat.nlink === 1, `Unexpected link: ${name}`);
	assert.match(name, /^(index\.html|NOTICE\.txt|notices\.json|_app\/(version\.json|immutable\/[\w/-]+[.\w-]*\.(js|css|woff2)))$/);
	files.add(name);
	bytes += stat.size;
}
assert(bytes < 1_000_000_000);
const notices = decodeNotices(readFileSync('build/notices.json', 'utf8'));
const manifest = S.Struct({ dependencies: S.Record(S.String, S.NonEmptyString) });
const { dependencies } = S.decodeSync(S.fromJsonString(manifest))(readFileSync('package.json', 'utf8'));
const fonts = Object.keys(dependencies).filter(name => name.startsWith('@fontsource-variable/'));
for (const name of ['effect', '@effect/platform-browser', 'svelte', '@paper-design/shaders', 'vite', 'rolldown', ...fonts]) {
	assert(notices.some(entry => entry.name === name), `No license for ${name}`);
}
assert.deepEqual(readFileSync('build/NOTICE.txt'), readFileSync('node_modules/@paper-design/shaders/NOTICE'));
const revision = S.Struct({ version: S.NonEmptyString.check(S.isTrimmed()) });
const { version } = S.decodeSync(S.fromJsonString(revision))(readFileSync('build/_app/version.json', 'utf8'));
if (process.env.SITE_REVISION) assert.equal(version, process.env.SITE_REVISION);
console.log(`${version}: ${files.size} files, ${bytes} bytes, ${notices.length} licenses + Paper NOTICE`);

const loaded = new Set<string>();
const missing = new Set<string>();
const result = Promise.withResolvers<void>();
const server = createServer((req, res) => {
	const { pathname: path, searchParams } = new URL(req.url ?? '/', 'http://localhost');
	if (path === '/test') {
		res.writeHead(200, { 'Content-Type': 'text/html' }).end(readFileSync(new URL('./pages-test.html', import.meta.url)));
	} else if (path === '/failed') {
		res.end();
		result.reject(new Error(searchParams.get('reason') ?? 'Browser check failed'));
	} else if (path === '/passed') {
		res.end();
		result.resolve();
	} else if (path === '/project') {
		res.writeHead(301, { Location: '/project/' }).end();
	} else if (path === '/favicon.ico') {
		res.writeHead(204).end();
	} else {
		const name = path === '/project/' ? 'index.html' : path.slice('/project/'.length);
		if (!path.startsWith('/project/') || !files.has(name)) {
			missing.add(path);
			res.writeHead(404).end();
			return;
		}
		loaded.add(name);
		res.writeHead(200, { 'Content-Type': types[extname(name)], 'Content-Security-Policy': "connect-src 'self'" });
		const file = readFileSync(join('build', name));
		// Observe the prerendered DOM before SvelteKit starts.
		res.end(name === 'index.html' ? file.toString().replace('<script>', '<script>parent.observe(window);</script><script>') : file);
	}
});

const chrome = process.env.CHROME_BIN || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const profile = mkdtempSync(join(tmpdir(), 'pages-'));
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
assert(address && typeof address !== 'string');
const browser = spawn(chrome, ['--headless', '--no-first-run', '--disable-background-networking', '--use-mock-keychain', '--password-store=basic', `--user-data-dir=${profile}`, `http://127.0.0.1:${address.port}/test`], { stdio: 'ignore' });
const closed = once(browser, 'close');
const timeout = setTimeout(() => result.reject(new Error(`Chrome timed out. Missing: ${[...missing]}. Loaded: ${[...loaded]}`)), 20000);
try {
	await Promise.race([result.promise, closed.then(([code]) => assert.fail(`Chrome exited early: ${code}`))]);
	assert.deepEqual([...missing], []);
	for (const part of ['.css', '.woff2', '/entry/']) {
		assert([...loaded].some(name => name.includes(part)), `No request for ${part}`);
	}
	assert(![...files].some(name => name.includes('/workers/')));
	console.log('Passed /project redirect, main node reuse, hash reload, local engine, chip removal and Back/Forward at 320px.');
} finally {
	clearTimeout(timeout);
	server.close();
	server.closeAllConnections();
	if (browser.kill()) await closed;
	rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
}
