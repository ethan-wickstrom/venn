// Run against a local dev server: node scripts/check-replay.ts http://localhost:5173
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';

const origin = process.argv[2] ?? 'http://localhost:5173';
const run = (...args: string[]) => execFileSync('agent-browser', ['--session', `replay-${process.pid}`, ...args], { encoding: 'utf8' }).trim();
const evaluate = (code: string) => JSON.parse(run('eval', code));
const tab = () => run('press', 'Tab');
const active = () => evaluate(`document.activeElement.textContent.trim()`);
function throughExamples() {
	tab();
	assert.ok(evaluate(`document.activeElement.matches('[role=combobox]')`));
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
	const pages = await (await fetch(`http://${url.host}/json/list`)).json();
	const socket = new WebSocket(pages.find((p: { type: string }) => p.type === 'page').webSocketDebuggerUrl);
	await once(socket, 'open');
	socket.onmessage = ({ data }) => {
		const event = JSON.parse(data);
		if (event.method === 'Log.entryAdded' && /aria-hidden/i.test(event.params.entry.text)) warnings.push(event.params.entry.text);
	};
	socket.send(JSON.stringify({ id: 1, method: 'Log.enable' }));
	run('open', origin);
	run('wait', '--fn', `document.querySelector('.again')?.tabIndex === 0 && document.querySelector('.line')?.textContent.includes('fill in')`);
	console.log('initial tree', snapshot());
	throughExamples();
	tab();
	assert.ok(evaluate('document.activeElement.matches(".again")'));
	evaluate('!!(window.replayButton = document.activeElement)');
	run('press', 'Enter');
	run('wait', '500');
	const state = () => evaluate(`({ focused:document.activeElement === replayButton, hidden:!!replayButton.closest('[aria-hidden=true]'),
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
	assert.equal(evaluate(`document.querySelector('.line').textContent`), '');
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
	assert.ok(evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`));
	console.log('reduced', snapshot());
	assert.equal(evaluate(`document.querySelectorAll('.again').length`), 0);
	assert.ok(evaluate(`document.querySelector('.preview').innerText.includes('Gladiator')`));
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
