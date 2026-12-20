import * as Arr from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Function from 'effect/Function';
import * as Option from 'effect/Option';
import * as Ref from 'effect/Ref';
import * as S from 'effect/Schema';
import * as HttpClient from 'effect/http/HttpClient';
import * as Socket from 'effect/socket/Socket';
import { AgentBrowser, CheckFailed } from './agent-browser.ts';

const decodeTargets = S.decodeEffect(S.fromJsonString(S.Array(S.Struct({ type: S.String, webSocketDebuggerUrl: S.optionalKey(S.String) }))));
// Chromium reports blocked aria-hidden through the DevTools Log domain; every other message is irrelevant here.
const decodeLogEntry = S.decodeOption(S.fromJsonString(S.Struct({
	method: S.Literal('Log.entryAdded'), params: S.Struct({ entry: S.Struct({ text: S.String }) })
})));
const encodeCommand = S.encodeEffect(S.fromJsonString(S.Struct({ id: S.Int, method: S.String })));

/** The aria-hidden reports among some DevTools messages. */
const ariaHidden = (messages: ReadonlyArray<string>) => Function.pipe(
	messages,
	Arr.map((message) => decodeLogEntry(message).pipe(
		Option.map((event) => event.params.entry.text),
		Option.filter((text) => /aria-hidden/iu.test(text))
	)),
	(texts) => Arr.getSomes(texts)
);

/**
 * Listens to the browser session's page through the DevTools protocol for as long as the current scope is open.
 * Returns the aria-hidden warnings Chromium has logged so far, which grow while the scope is open.
 */
export const watchAriaHidden = Effect.gen(function* () {
	const { run } = yield* AgentBrowser;
	const cdp = yield* run('get', 'cdp-url');
	const { host } = new URL(cdp);
	const client = yield* HttpClient.HttpClient;
	const response = yield* client.get(`http://${host}/json/list`);
	const list = yield* response.text;
	const targets = yield* decodeTargets(list);
	const debuggerUrl = Arr.findFirst(targets, (target) => target.type === 'page').pipe(Option.flatMap((target) => Option.fromUndefinedOr(target.webSocketDebuggerUrl)));
	if (Option.isNone(debuggerUrl)) return yield* CheckFailed.make({ message: 'No page target to debug' });
	const socket = yield* Socket.makeWebSocket(debuggerUrl.value);
	const pull = yield* Socket.readerString(socket);
	const warnings = yield* Ref.make<ReadonlyArray<string>>([]);
	yield* pull.pipe(
		Effect.flatMap((messages) => Ref.update(warnings, (seen) => [...seen, ...ariaHidden(messages)])),
		Effect.forever,
		Effect.forkScoped
	);
	const writer = yield* socket.writer;
	const enable = yield* encodeCommand({ id: 1, method: 'Log.enable' });
	yield* writer.write(enable);
	return warnings;
});
