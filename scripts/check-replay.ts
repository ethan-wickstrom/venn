// Run against a local dev server: bun scripts/check-replay.ts http://localhost:5173
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { Option } from 'effect';
import * as S from 'effect/Schema';

const origin = process.argv[2] ?? 'http://localhost:5173';
const run = (...args: string[]) => execFileSync('agent-browser', ['--session', `replay-${process.pid}`, ...args], { encoding: 'utf8' }).trim();
const evaluate = <A>(schema: S.Codec<A>, code: string) => S.decodeUnknownSync(S.fromJsonString(schema))(run('eval', code));
const tab = () => run('press', 'Tab');
const active = () => evaluate(S.String, `document.activeElement.textContent.trim()`);
const decodeTargets = S.decodeUnknownSync(S.fromJsonString(S.Array(S.Struct({ type: S.String, webSocketDebuggerUrl: S.optionalKey(S.String) }))));
// Chromium reports blocked aria-hidden through the DevTools Log domain; every other message is irrelevant here.
const decodeLogEntry = S.decodeUnknownOption(S.fromJsonString(S.Struct({
	method: S.Literal('Log.entryAdded'), params: S.Struct({ entry: S.Struct({ text: S.String }) })
})));
const ReplayState = S.Struct({ focused: S.Boolean, hidden: S.Boolean, tab: S.Number, opacity: S.String, pointer: S.String });
function throughExamples() {
	tab();
	assert.ok(evaluate(S.Boolean, `document.activeElement.matches('[role=combobox]')`));
	for (const example of ['Alien and Blade Runner', 'Io and Europa', 'Lion and tiger']) {
		tab();
		assert.equal(active(), example);
	}
}
const snapshot = () => run('snapshot').split('\n').filter(line => /example|Watch it again|Gladiator/.test(line));
const warnings: string[] = [];
try {
	run('open', 'about:blank');
	run('set', 'viewport', '320', '909');
	// Chromium reports blocked aria-hidden through the DevTools Log domain, not console.warn.
	const url = new URL(run('get', 'cdp-url'));
	const pages = decodeTargets(await (await fetch(`http://${url.host}/json/list`)).text());
	const debuggerUrl = pages.find((p) => p.type === 'page')?.webSocketDebuggerUrl;
	assert.ok(debuggerUrl, 'No page target to debug');
	const socket = new WebSocket(debuggerUrl);
	await once(socket, 'open');
	socket.onmessage = ({ data }) => {
		const event = decodeLogEntry(data);
		if (Option.isSome(event) && /aria-hidden/i.test(event.value.params.entry.text)) warnings.push(event.value.params.entry.text);
	};
	socket.send(JSON.stringify({ id: 1, method: 'Log.enable' }));
	run('open', origin);
	run('wait', '--fn', `document.querySelector('.again')?.tabIndex === 0 && document.querySelector('.line')?.textContent.includes('fill in')`);
	console.log('initial tree', snapshot());
	throughExamples();
	tab();
	assert.ok(evaluate(S.Boolean, 'document.activeElement.matches(".again")'));
	evaluate(S.Literal(true), '!!(window.replayButton = document.activeElement)');
	run('press', 'Enter');
	run('wait', '500');
	const state = () => evaluate(ReplayState, `({ focused:document.activeElement === replayButton, hidden:!!replayButton.closest('[aria-hidden=true]'),
		tab:replayButton.tabIndex, opacity:getComputedStyle(replayButton).opacity, pointer:getComputedStyle(replayButton).pointerEvents })`);
	const during = state();
	console.log('during', during, snapshot());
	await new Promise(resolve => setTimeout(resolve, 100));
	console.log('aria-hidden warnings', warnings);
	assert.deepEqual(during, { focused:true, hidden:false, tab:0, opacity:'1', pointer:'auto' });
	assert.ok(snapshot().some(line => line.includes('Gladiator')));
	assert.ok(snapshot().some(line => line.includes('button "Replay example"')));
	tab();
	assert.equal(active(), 'Wikidata');
	run('press', 'Shift+Tab');
	assert.deepEqual(state(), during);
	const waitLine = (text: string) => run('wait', '--fn', `document.querySelector('.line')?.textContent.includes('${text}')`);
	waitLine('Gladiator');
	run('press', 'Space');
	waitLine('both lists');
	assert.deepEqual(state(), during);
	run('click', '.again');
	assert.equal(evaluate(S.String, `document.querySelector('.line').textContent`), '');
	waitLine('Gladiator');
	waitLine('fill in');
	assert.deepEqual(state(), during);
	console.log('after', state(), snapshot());
	run('press', 'Enter');
	run('set', 'media', 'reduced-motion');
	run('wait', '--fn', `document.activeElement.matches('.preview > p.line')`);
	run('set', 'media', 'light');
	run('wait', '--fn', `!matchMedia('(prefers-reduced-motion: reduce)').matches && document.activeElement.matches('.again')`);
	assert.equal(active(), 'Replay example');
	run('set', 'media', 'reduced-motion');
	run('wait', '--fn', `document.activeElement.matches('.preview > p.line')`);
	tab();
	assert.equal(active(), 'Wikidata');
	run('open', 'about:blank');
	run('open', origin);
	run('wait', '.preview');
	assert.ok(evaluate(S.Boolean, `matchMedia('(prefers-reduced-motion: reduce)').matches`));
	console.log('reduced', snapshot());
	assert.equal(evaluate(S.Number, `document.querySelectorAll('.again').length`), 0);
	assert.ok(evaluate(S.Boolean, `document.querySelector('.preview').innerText.includes('Gladiator')`));
	assert.ok(snapshot().some(line => line.includes('Gladiator')));
	throughExamples();
	tab();
	assert.equal(active(), 'Wikidata');
	await new Promise(resolve => setTimeout(resolve, 100));
	assert.deepEqual(warnings, []);
	socket.close();
} finally {
	run('close');
}
