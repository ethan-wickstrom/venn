// Exercise the actual static files, without Vite's fallback routes or a live Wikidata dependency.
import * as BunHttpServer from '@effect/platform-bun/BunHttpServer';
import * as BunRuntime from '@effect/platform-bun/BunRuntime';
import * as BunServices from '@effect/platform-bun/BunServices';
import * as Arr from 'effect/Array';
import * as Config from 'effect/Config';
import * as Console from 'effect/Console';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as FileSystem from 'effect/FileSystem';
import * as Function from 'effect/Function';
import * as Option from 'effect/Option';
import * as Path from 'effect/Path';
import * as Rec from 'effect/Record';
import * as S from 'effect/Schema';
import * as Str from 'effect/String';
import * as HttpServer from 'effect/http/HttpServer';
import * as HttpServerRequest from 'effect/http/HttpServerRequest';
import * as HttpServerResponse from 'effect/http/HttpServerResponse';
import * as ChildProcess from 'effect/process/ChildProcess';
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner';
import { CheckFailed } from './agent-browser.ts';
import { decodeNotices } from './runtime-notices.ts';

const MIME: Readonly<Record<string, string>> = {
	'.js': 'text/javascript',
	'.css': 'text/css',
	'.woff2': 'font/woff2',
	'.html': 'text/html',
	'.json': 'application/json',
	'.txt': 'text/plain'
};
const ALLOWED_FILE = /^(?:index\.html|NOTICE\.txt|notices\.json|_app\/(?:version\.json|immutable\/[\w/-]+[.\w-]*\.(?:js|css|woff2)))$/u;
const REQUIRED_NOTICES = ['effect', '@effect/platform-browser', 'svelte', '@paper-design/shaders', 'vite', 'rolldown'] as const;
const REQUIRED_PARTS = ['.css', '.woff2', '/entry/'] as const;
const FIXTURE_MARKERS = [
	'director: Ridley Scott|film',
	'part of: National Film Registry',
	'Wikidata’s query service isn’t answering, so I’m trying another copy of Wikidata.',
	'Q103569$11FB902F-8EF0-47FF-BEAA-43EFCEB47D38'
] as const;
const MAX_BYTES = 1_000_000_000n;
const TEST_HTML_URL = new URL('./pages-test.html', import.meta.url);
const DEFAULT_CHROME = process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome';

const Manifest = S.Struct({ dependencies: S.Record(S.String, S.NonEmptyString) });
const Revision = S.Struct({ version: S.NonEmptyString.check(S.isTrimmed()) });
const decodeManifest = S.decodeEffect(S.fromJsonString(Manifest));
const decodeRevision = S.decodeEffect(S.fromJsonString(Revision));

const siteRevisionConfig = Config.String('SITE_REVISION').pipe(
	Config.option,
	Config.map((value) => Option.filter(value, Str.isNonEmpty))
);
const chromeBinConfig = Config.String('CHROME_BIN').pipe(
	Config.option,
	Config.map((value) => Option.filter(value, Str.isNonEmpty))
);

const ensure = (ok: boolean, message: string): Effect.Effect<void, CheckFailed> =>
	(ok ? Effect.void : Effect.fail(CheckFailed.make({ message })));

const sameBytes = (left: ArrayLike<number>, right: ArrayLike<number>): boolean => {
	if (left.length !== right.length) return false;
	for (let index = 0; index < left.length; index++) {
		if (left[index] !== right[index]) return false;
	}
	return true;
};

const inspectBuild = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const buildInfo = yield* fs.lstat('build');
	yield* ensure(buildInfo.type === 'Directory', 'build is not a directory');

	const entries = yield* fs.readDirectory('build', { recursive: true });
	const files = new Set<string>();
	let bytes = 0n;
	for (const name of entries) {
		const info = yield* fs.lstat(path.join('build', name));
		if (info.type === 'Directory') continue;
		yield* ensure(info.type === 'File' && Option.isSome(info.nlink) && info.nlink.value === 1n, `Unexpected link: ${name}`);
		yield* ensure(ALLOWED_FILE.test(name), `Unexpected file: ${name}`);
		files.add(name);
		bytes += info.size;
	}
	yield* ensure(bytes < MAX_BYTES, `Build size ${bytes} bytes reaches the 1 GB limit`);

	for (const name of files) {
		if (!Str.endsWith(name, '.js')) continue;
		const content = yield* fs.readFileString(path.join('build', name));
		for (const marker of FIXTURE_MARKERS) {
			yield* ensure(!Str.includes(content, marker), `Fixture marker in ${name}: ${marker}`);
		}
	}

	const noticesText = yield* fs.readFileString('build/notices.json');
	const notices = yield* decodeNotices(noticesText);
	const manifestText = yield* fs.readFileString('package.json');
	const { dependencies } = yield* decodeManifest(manifestText);
	const fonts = Function.pipe(Rec.keys(dependencies), Arr.filter((name) => Str.startsWith(name, '@fontsource-variable/')));
	for (const name of [...REQUIRED_NOTICES, ...fonts]) {
		yield* ensure(Arr.some(notices, (entry) => entry.name === name), `No license for ${name}`);
	}

	const builtNotice = yield* fs.readFile('build/NOTICE.txt');
	const paperNotice = yield* fs.readFile('node_modules/@paper-design/shaders/NOTICE');
	yield* ensure(sameBytes(builtNotice, paperNotice), 'build/NOTICE.txt differs from @paper-design/shaders/NOTICE');

	const versionText = yield* fs.readFileString('build/_app/version.json');
	const { version } = yield* decodeRevision(versionText);
	const expectedRevision = yield* siteRevisionConfig;
	if (Option.isSome(expectedRevision)) {
		yield* ensure(version === expectedRevision.value, `Version ${version} does not match SITE_REVISION ${expectedRevision.value}`);
	}
	yield* Console.log(`${version}: ${files.size} files, ${bytes} bytes, ${notices.length} licenses + Paper NOTICE`);
	return files;
});

const runBrowserCheck = (files: ReadonlySet<string>) => Effect.scoped(Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
	const testHtmlPath = yield* path.fromFileUrl(TEST_HTML_URL);
	const testHtml = yield* fs.readFile(testHtmlPath);
	const loaded = new Set<string>();
	const missing = new Set<string>();
	const outcome = yield* Deferred.make<void, CheckFailed>();

	const handleRequest = Effect.gen(function* () {
		const request = yield* HttpServerRequest.HttpServerRequest;
		const { pathname, searchParams } = new URL(request.url, 'http://localhost');
		if (pathname === '/test') {
			return HttpServerResponse.uint8Array(testHtml, { contentType: 'text/html' });
		}
		if (pathname === '/failed') {
			yield* Deferred.fail(outcome, CheckFailed.make({ message: searchParams.get('reason') ?? 'Browser check failed' }));
			return HttpServerResponse.empty({ status: 200 });
		}
		if (pathname === '/passed') {
			yield* Deferred.done(outcome, Exit.void);
			return HttpServerResponse.empty({ status: 200 });
		}
		if (pathname === '/project') {
			return HttpServerResponse.redirect('/project/', { status: 301 });
		}
		if (pathname === '/favicon.ico') {
			return HttpServerResponse.empty({ status: 204 });
		}
		const name = pathname === '/project/' ? 'index.html' : Str.slice(pathname, '/project/'.length);
		if (!Str.startsWith(pathname, '/project/') || !files.has(name)) {
			missing.add(pathname);
			return HttpServerResponse.empty({ status: 404 });
		}
		loaded.add(name);
		const contentType = Rec.get(MIME, path.extname(name));
		if (Option.isNone(contentType)) {
			return yield* CheckFailed.make({ message: `No MIME type for ${name}` });
		}
		const headers = { 'Content-Security-Policy': "connect-src 'self'" };
		const filePath = path.join('build', name);
		if (name === 'index.html') {
			const html = yield* fs.readFileString(filePath);
			// Observe the prerendered DOM before SvelteKit starts.
			return HttpServerResponse.text(Str.replace(html, '<script>', '<script>parent.observe(window);</script><script>'), {
				contentType: contentType.value,
				headers
			});
		}
		const body = yield* fs.readFile(filePath);
		return HttpServerResponse.uint8Array(body, { contentType: contentType.value, headers });
	}).pipe(Effect.catch((error) => Effect.gen(function* () {
		const message = error.message;
		yield* Deferred.fail(outcome, CheckFailed.make({ message }));
		return HttpServerResponse.text(message, { status: 500 });
	})));

	const server = yield* BunHttpServer.make({ port: 0, hostname: '127.0.0.1' });
	yield* server.serve(handleRequest);
	const origin = HttpServer.formatAddress(server.address);
	const configuredChrome = yield* chromeBinConfig;
	const chrome = Option.getOrElse(configuredChrome, () => DEFAULT_CHROME);
	// Acquire the profile before Chrome so LIFO scope cleanup terminates Chrome before removing its user-data-dir.
	const profile = yield* fs.makeTempDirectoryScoped({ prefix: 'pages-' });
	const browser = yield* spawner.spawn(ChildProcess.make(chrome, [
		'--headless',
		'--no-first-run',
		'--disable-background-networking',
		'--use-mock-keychain',
		'--password-store=basic',
		`--user-data-dir=${profile}`,
		`${origin}/test`
	], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }));

	const earlyExit = Effect.flatMap(browser.exitCode, (code) =>
		Effect.fail(CheckFailed.make({ message: `Chrome exited early: ${code}` }))
	);
	yield* Deferred.await(outcome).pipe(
		Effect.raceFirst(earlyExit),
		Effect.timeoutOrElse({
			duration: '20 seconds',
			orElse: () => Effect.fail(CheckFailed.make({
				message: `Chrome timed out. Missing: ${Arr.join([...missing], ',')}. Loaded: ${Arr.join([...loaded], ',')}`
			}))
		})
	);

	yield* ensure(missing.size === 0, `Unexpected missing requests: ${Arr.join([...missing], ', ')}`);
	const loadedList = [...loaded];
	for (const part of REQUIRED_PARTS) {
		yield* ensure(Arr.some(loadedList, (name) => Str.includes(part)(name)), `No request for ${part}`);
	}
	yield* ensure(!Arr.some([...files], (name) => Str.includes('/workers/')(name)), 'Unexpected worker file in build');
	yield* Console.log('Passed /project redirect, main node reuse, hash reload, local engine, chip removal and Back/Forward at 320px.');
}));

const main = Effect.gen(function* () {
	const files = yield* inspectBuild;
	yield* runBrowserCheck(files);
});

BunRuntime.runMain(main.pipe(Effect.provide(BunServices.layer)));
