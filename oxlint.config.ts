import { antipattern, correctness, effectNative, strict, style } from '@effect/tsgo/oxlint-presets';
import { defineConfig } from 'oxlint';

/** The type each Effect module exports under its own name, except the Mutable* ones. */
const effectTypes = [
	'Arbitrary', 'Array', 'BigDecimal', 'BigInt', 'Boolean', 'Brand', 'Bytes', 'ByteSize', 'Cache', 'Cause',
	'Channel', 'ChannelSchema', 'Chunk', 'Clock', 'Codegen', 'Combiner', 'Config', 'ConfigProvider', 'Console',
	'Context', 'Cookies', 'Cron', 'Data', 'DateTime', 'Deferred', 'Differ', 'Duration', 'Effect', 'Effectable',
	'Equal', 'Equivalence', 'ErrorReporter', 'Etag', 'ExecutionPlan', 'Exit', 'FetchHttpClient', 'Fiber',
	'FiberDiagnostics', 'FiberHandle', 'FiberMap', 'FiberSet', 'FileSystem', 'Filter', 'FindMyWay', 'Formatter',
	'Function', 'Glob', 'Graph', 'Hash', 'HashMap', 'HashRing', 'HashSet', 'Headers', 'HKT', 'HttpBody',
	'HttpClient', 'HttpClientError', 'HttpClientRequest', 'HttpClientResponse', 'HttpEffect', 'HttpIncomingMessage',
	'HttpMethod', 'HttpMiddleware', 'HttpPlatform', 'HttpRouter', 'HttpServer', 'HttpServerError',
	'HttpServerRequest', 'HttpServerRespondable', 'HttpServerResponse', 'HttpStaticServer', 'HttpStatus',
	'HttpTraceContext', 'IgnoreFile', 'Inspectable', 'Iterable', 'JsonPatch', 'JsonPointer', 'JsonSchema', 'Latch',
	'Layer', 'LayerMap', 'LayerRef', 'Logger', 'LogLevel', 'ManagedRuntime', 'Match', 'Metric', 'Mime', 'Multipart',
	'MultipartParser', 'Newtype', 'NonEmptyIterable', 'Number', 'Optic', 'Option', 'Order', 'Ordering',
	'PartitionedSemaphore', 'Path', 'PathFilter', 'Pipeable', 'PlatformError', 'Pool', 'Predicate', 'PrimaryKey',
	'ProblemDetails', 'PubSub', 'Pull', 'Queue', 'Random', 'Rational', 'RcMap', 'RcRef', 'Record', 'Redactable',
	'Redacted', 'Reducer', 'Ref', 'References', 'RegExp', 'Request', 'RequestResolver', 'Resource', 'Result',
	'Runtime', 'Schedule', 'Scheduler', 'Schema', 'SchemaAST', 'SchemaGetter', 'SchemaIssue', 'SchemaParser',
	'SchemaRepresentation', 'SchemaTransformation', 'Scope', 'ScopedCache', 'ScopedRef', 'Semaphore', 'SemVer',
	'SemVerRange', 'Sink', 'StandardSchema', 'Stdio', 'Stream', 'String', 'Struct', 'SubscriptionRef', 'Supervisor',
	'Symbol', 'SynchronizedRef', 'Take', 'Template', 'Terminal', 'TextDiff', 'Tracer', 'Trie', 'Tuple', 'TxChunk',
	'TxDeferred', 'TxHashMap', 'TxHashSet', 'TxPriorityQueue', 'TxPubSub', 'TxQueue', 'TxReentrantLock', 'TxRef',
	'TxSemaphore', 'TxSubscriptionRef', 'Types', 'UndefinedOr', 'Unify', 'Url', 'UrlParams', 'Utils', 'Version'
];

/**
 * Every Effect rule is on. The category presets turn each rule on as a warning, `strict` makes the default ones
 * errors, and `denyWarnings` fails the run on any of them. A rule is switched off only where Effect's authors say so
 * or a tool requires it, each with its reason; never because existing code breaks it.
 * The `maintainers` preset is left out: it checks the stability of a library's published types, and this is an app.
 */
export default defineConfig({
	extends: [correctness, antipattern, effectNative, style, strict],
	plugins: ['typescript', 'import', 'oxc', 'eslint', 'unicorn', 'node', 'promise', 'vitest'],
	categories: { correctness: 'error', suspicious: 'error', perf: 'error', pedantic: 'error' },
	// Type errors come from svelte-check and tsrs: Oxlint's type check cannot run the Svelte content mapper.
	options: { typeAware: true, typeCheck: false, denyWarnings: true, reportUnusedDisableDirectives: 'error' },
	ignorePatterns: ['node_modules', 'build', '.svelte-kit', 'repos', '.amp', '.claude', '.agents'],
	rules: {
		// The Effect team's own tuning, from repos/effect/packages/tools/oxc/oxlintrc.json. Their custom `effect/*`
		// rules guard the library's own source and are not published; their `any`, ts-comment and non-null
		// assertion switches are for library internals, and this project keeps those strict (AGENTS.md).
		'typescript/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
		'typescript/no-import-type-side-effects': 'error',
		'import/no-duplicates': 'error',
		'import/no-self-import': 'error',
		'import/no-empty-named-blocks': 'error',
		'typescript/no-unnecessary-type-assertion': 'error',
		'typescript/no-unnecessary-type-constraint': 'error',
		'typescript/no-useless-empty-export': 'error',
		'eslint/no-console': 'error',
		'eslint/no-var': 'error',
		'eslint/no-useless-constructor': 'error',
		'unicorn/no-abusive-eslint-disable': 'error',
		'eslint/no-unneeded-ternary': 'error',
		'eslint/no-useless-concat': 'error',
		'oxc/misrefactored-assign-op': 'error',
		'unicorn/prefer-array-flat-map': 'error',
		'unicorn/no-accessor-recursion': 'error',
		'typescript/array-type': ['error', { default: 'generic', readonly: 'generic' }],
		'typescript/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
		'oxc/no-map-spread': 'off',
		'eslint/object-shorthand': 'off',
		'eslint/no-shadow': 'off',
		'eslint/no-unused-vars': 'off',
		'eslint/require-yield': 'off',
		'eslint/no-fallthrough': 'off',
		'eslint/no-await-in-loop': 'off',
		'unicorn/no-new-array': 'off',
		'unicorn/consistent-function-scoping': 'off',
		'unicorn/no-array-sort': 'off',
		'unicorn/no-array-reverse': 'off',
		'unicorn/require-post-message-target-origin': 'off',
		'unicorn/prefer-add-event-listener': 'off',
		'unicorn/prefer-set-has': 'off',
		// `effecttsgo/prefer-effect-array` enforces data-first `Arr.map(xs, fn)` and `Effect.flatMap(eff, fn)`, which
		// triggers false positives in `unicorn/no-array-callback-reference`.
		'unicorn/no-array-callback-reference': 'off',
		// `node_modules/effect/AGENTS.md` co-locates `Context.Service` and its `Schema.TaggedError` classes in one module.
		'eslint/max-classes-per-file': 'off',
		// Effect v4 submodule namespace imports (`import * as Arr from 'effect/Array'`, etc.) exceed pedantic import caps.
		'import/max-dependencies': 'off',
		// `Layer.effect(X, Effect.gen(...))` service implementations and `describe(...)` suites exceed line limits.
		'eslint/max-lines': 'off',
		'eslint/max-lines-per-function': 'off',
		// SvelteKit loads global stylesheets and `@fontsource-variable/*` fonts via unassigned imports in `+layout.svelte`.
		'import/no-unassigned-import': ['error', { allow: ['**/*.css', '@fontsource-variable/*'] }],
		// Effect's data types are immutable by contract but not declared deeply readonly, and a parameter whose type is
		// inferred from a library signature takes that library's type. Neither can be made readonly here, so the rule
		// skips them; every type this code declares still must be readonly, and Effect's Mutable* types still count.
		'typescript/prefer-readonly-parameter-types': [
			'error',
			{
				ignoreInferredTypes: true,
				treatMethodsAsReadonly: true,
				allow: [{ from: 'package', package: 'effect', name: effectTypes }]
			}
		],
		// The Effect guide defines every service with `static readonly layer` (node_modules/effect/AGENTS.md).
		'effecttsgo/no-static-layer-on-service': 'off',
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
			// The program roots: the page's runtime, the DevTools check scripts, and the scripts that Bun runs.
			files: ['src/lib/start.ts', 'src/lib/fixtures/check-*.ts', 'scripts/*.ts'],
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
