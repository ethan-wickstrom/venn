import { BunServices } from '@effect/platform-bun';
import * as Arr from 'effect/Array';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import type * as PlatformError from 'effect/PlatformError';
import * as S from 'effect/Schema';
import * as Stream from 'effect/Stream';
import * as Str from 'effect/String';
import * as ChildProcess from 'effect/process/ChildProcess';
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner';

/** An `agent-browser` command exited with a status other than 0. Its own message went to stderr. */
export class BrowserCommandFailed extends S.TaggedError<BrowserCommandFailed, { readonly brand: unique symbol }>()('BrowserCommandFailed', {
	args: S.Array(S.String),
	status: S.Int
}) {
	override get message() {
		return `agent-browser ${Arr.join(this.args, ' ')} exited with ${this.status}`;
	}
}

/** A check script found the page behaving wrongly. `message` says where. */
export class CheckFailed extends S.TaggedError<CheckFailed, { readonly brand: unique symbol }>()('CheckFailed', {
	message: S.String
}) {}

/** Decoders for the JSON that `agent-browser eval` prints. */
export const decodeTrue = S.decodeEffect(S.fromJsonString(S.Literal(true)));
export const decodeBoolean = S.decodeEffect(S.fromJsonString(S.Boolean));
export const decodeFinite = S.decodeEffect(S.fromJsonString(S.Finite));
export const decodeString = S.decodeEffect(S.fromJsonString(S.String));

/** One `agent-browser` session, closed when the program that opened it ends. */
export class AgentBrowser extends Context.Service<AgentBrowser, {
	/** Runs one command in the session and returns its standard output, trimmed. */
	readonly run: (...args: ReadonlyArray<string>) => Effect.Effect<string, BrowserCommandFailed | PlatformError.PlatformError>;
	/** Evaluates `code` in the page and decodes what it prints. */
	readonly evaluate: <A, E>(decode: (text: string) => Effect.Effect<A, E>, code: string) => Effect.Effect<A, E | BrowserCommandFailed | PlatformError.PlatformError>;
}>()('site/scripts/agent-browser/AgentBrowser') {
	/** A session named `name-<pid>`, as the scripts named theirs before. */
	static readonly layerNoDeps = (name: string): Layer.Layer<AgentBrowser, never, ChildProcessSpawner.ChildProcessSpawner> => Layer.effect(AgentBrowser, Effect.gen(function* () {
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
		const session = `${name}-${process.pid}`;
		const command = Effect.fn('AgentBrowser.run')(function* (args: ReadonlyArray<string>) {
			// stderr goes straight to the terminal, as it did with execFileSync.
			const handle = yield* spawner.spawn(ChildProcess.make('agent-browser', ['--session', session, ...args], { stderr: 'inherit' }));
			const output = handle.stdout.pipe(Stream.decodeText(), Stream.mkString);
			const [text, status] = yield* Effect.all([output, handle.exitCode], { concurrency: 'unbounded' });
			if (status !== ChildProcessSpawner.ExitCode(0)) return yield* BrowserCommandFailed.make({ args, status });
			return Str.trim(text);
		}, Effect.scoped);
		const run = (...args: ReadonlyArray<string>) => command(args);
		const evaluate = <A, E>(decode: (text: string) => Effect.Effect<A, E>, code: string) => run('eval', code).pipe(Effect.flatMap((text) => decode(text)));
		yield* Effect.addFinalizer(() => Effect.orDie(run('close')));
		return AgentBrowser.of({ run, evaluate });
	}));

	/** The session, spawning `agent-browser` with Bun's services. */
	static readonly layer = (name: string): Layer.Layer<AgentBrowser> => AgentBrowser.layerNoDeps(name).pipe(Layer.provide(BunServices.layer));
}
