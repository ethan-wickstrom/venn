import * as Arr from 'effect/Array';
import * as Function from 'effect/Function';
import * as Option from 'effect/Option';
import * as Rec from 'effect/Record';
import * as Result from 'effect/Result';
import * as S from 'effect/Schema';
import * as Str from 'effect/String';
import type { Plugin } from 'vite';

const field = S.NonEmptyString.check(S.isTrimmed());
const Notice = S.Struct({ name: field, version: field, identifier: field, text: field });
const Notices = S.fromJsonString(S.NonEmptyArray(Notice), { space: 2 });
const Package = S.fromJsonString(S.Struct({ name: field, version: field, license: field }));

/** Reads Vite's license report: one complete notice per bundled package, at least one. */
export const decodeNotices = S.decodeEffect(Notices);
/** Reads the name, version and license of a package manifest. */
export const decodePackage = S.decodeEffect(Package);

// Vite runs the plugin's hooks outside any Effect runtime, so the plugin decodes to a Result and reports through Rolldown.
const decodeNoticesNow = S.decodeResult(Notices);
const decodePackageNow = S.decodeResult(Package);
const encodeNoticesNow = S.encodeResult(Notices);
const quoteNow = S.encodeResult(S.fromJsonString(S.String));
const explain = (what: string) => (error: { readonly message: string }) => `${what}: ${error.message}`;

const PACKAGE = /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//u;
// Vite appends its build-time dependency inventory after the core license.
const BUNDLED = '\n# Licenses of bundled dependencies';

interface Helper {
	readonly name: string;
	readonly file: string;
}

// Vite's license collector skips virtual modules, including the bundlers' own browser code.
const helpers: ReadonlyMap<string, Helper> = new Map([
	['\0vite/preload-helper.js', { name: 'vite', file: 'LICENSE.md' }],
	['\0rolldown/runtime.js', { name: 'rolldown', file: 'LICENSE' }]
]);

interface Chunk {
	readonly fileName: string;
	readonly moduleIds: ReadonlyArray<string>;
}

/** A helper with its package manifest and license file, as read from node_modules. */
interface Read extends Helper {
	readonly manifest: string;
	readonly license: string;
}

const packageOf = (id: string) => Option.flatMap(Str.match(id, PACKAGE), (match: ReadonlyArray<string | undefined>) => Option.fromUndefinedOr(match[1]));
const quoted = (id: string) => Result.getOrElse(quoteNow(id), () => id);

/** Every bundled package needs a notice; returns the virtual helpers whose notices Vite left out, in bundle order. */
const missingHelpers = (notices: ReadonlyArray<typeof Notice.Type>, chunks: ReadonlyArray<Chunk>) => Result.gen(function* () {
	const covered = new Set(Function.pipe(notices, Arr.map((entry) => entry.name)));
	const missing: Array<Helper> = [];
	for (const chunk of chunks) {
		for (const id of chunk.moduleIds) {
			if (!Str.startsWith(id, '\0')) {
				const owner = packageOf(id);
				if (Option.isSome(owner) && !covered.has(owner.value)) return yield* Result.fail(`${chunk.fileName}: missing notice for ${owner.value}`);
				continue;
			}
			const helper = helpers.get(id);
			if (helper === undefined) return yield* Result.fail(`${chunk.fileName}: review virtual module ${quoted(id)} for attribution`);
			if (covered.has(helper.name)) continue;
			missing.push(helper);
			covered.add(helper.name);
		}
	}
	return missing;
});

/** The helper's notice: its manifest must name it, and its core license must not be empty. */
const helperNotice = ({ name, manifest, license }: Read) => Result.gen(function* () {
	const pkg = yield* Result.mapError(decodePackageNow(manifest), explain(`node_modules/${name}/package.json`));
	if (pkg.name !== name) return yield* Result.fail(`Expected ${name}, found ${pkg.name}`);
	const text = Str.trim(Arr.headNonEmpty(Str.split(license, BUNDLED)));
	if (Str.isEmpty(text)) return yield* Result.fail(`Empty license for ${name}`);
	return { name, version: pkg.version, identifier: pkg.license, text } satisfies typeof Notice.Type;
});

export const runtimeNotices: Plugin = {
	name: 'runtime-notices',
	applyToEnvironment: ({ name }: { readonly name: string }) => name === 'client',
	generateBundle: {
		order: 'post',
		handler(_options: unknown, bundle) {
			const asset = bundle['notices.json'];
			if (asset?.type !== 'asset' || typeof asset.source !== 'string') return this.error('Missing Vite license report');
			const chunks = Arr.filterMap(Rec.values(bundle), (output) => (output.type === 'chunk' ? Result.succeed(output) : Result.failVoid));
			const plan = decodeNoticesNow(asset.source).pipe(
				Result.mapError(explain('Vite license report')),
				Result.flatMap((notices) => Result.map(missingHelpers(notices, chunks), (missing) => ({ notices, missing })))
			);
			if (Result.isFailure(plan)) return this.error(plan.failure);
			// At most the two bundler helpers, read through Rolldown's file system.
			const apply = (read: ReadonlyArray<Read>): void => {
				const report = Result.all(Function.pipe(read, Arr.map((files) => helperNotice(files)))).pipe(
					Result.flatMap((added) => encodeNoticesNow(Arr.appendAll(plan.success.notices, added)).pipe(Result.mapError(explain('license report'))))
				);
				if (Result.isFailure(report)) this.error(report.failure);
				else asset.source = report.success;
			};
			return Promise.all(Function.pipe(plan.success.missing, Arr.map((helper) => Promise.all([
				this.fs.readFile(`node_modules/${helper.name}/package.json`, { encoding: 'utf8' }),
				this.fs.readFile(`node_modules/${helper.name}/${helper.file}`, { encoding: 'utf8' })
			]).then(([manifest, license]): Read => ({ ...helper, manifest, license }))))).then(apply);
		}
	}
};
