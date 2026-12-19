// With bun run dev running: node scripts/check-dock.ts http://localhost:5173
import { execFileSync } from 'node:child_process';

const origin = new URL(process.argv[2] ?? 'http://localhost:5173');
const run = (...args: string[]) => execFileSync('agent-browser', ['--session', `dock-${process.pid}`, ...args], { encoding: 'utf8' });
const evaluate = (code: string) => JSON.parse(run('eval', code));
let failures = 0;
function check(ok: boolean, description: string) {
	if (ok) return;
	console.error(description);
	failures++;
}

function measure() {
	const result = evaluate(`(() => {
		const button = document.querySelector('.showmore'), card = document.querySelector('.ask');
		const r = button.getBoundingClientRect(), dock = card.getBoundingClientRect();
		const x = r.x + r.width / 2, y = r.y + r.height / 2;
		const hit = document.elementFromPoint(x, y);
		return { x, y, bottom: r.bottom, top: dock.top, height: dock.height, hit: hit?.classList[0],
			fixed: getComputedStyle(card).position === 'fixed', focused: document.activeElement === button,
			clear: r.top >= 0 && r.bottom <= dock.top && button.contains(hit) };
	})()`);
	console.log(JSON.stringify(result));
	return result;
}

function wheelToEnd() {
	run('mouse', 'move', '8', '80');
	run('mouse', 'wheel', '8000');
	run('wait', '--fn', 'Math.abs(scrollY + innerHeight - document.documentElement.scrollHeight) <= 1');
}

function bottom() {
	wheelToEnd();
	return measure();
}

function confirmation() {
	run('set', 'viewport', '320', '909', '2');
	run('open', origin.href);
	run('wait', '--fn', '!!window.listPage');
	evaluate(`import('/src/lib/fixtures/check-recovery.ts').then(({beginRecovery}) => {
		window.recovery = beginRecovery(listPage, 'partial');
		return true;
	})`);
	run('wait', '--fn', `!listPage.pending && document.querySelector('.ask h2')?.textContent.includes('Himalia')`);
	evaluate(`document.querySelector('.answers button:nth-child(2)').click() || true`);
	run('wait', '--fn', `document.querySelector('.closing:not([inert])') && document.querySelectorAll('tr[data-id]').length === 4 && !document.activeViewTransition`);
	wheelToEnd();
	const row = evaluate(`['th a', '.about', 'button[title="Remove"]'].map(selector => {
		const target = document.querySelector('tr[data-id="Q3134"] ' + selector), r = target.getBoundingClientRect();
		const top = document.querySelector('.ask').getBoundingClientRect().top;
		return {selector, bottom:r.bottom, top, clear:r.top >= 0 && r.bottom <= top && target.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2))};
	})`);
	console.log('Callisto', JSON.stringify(row));
	for (const part of row) check(part.clear, `Obstructed Callisto ${part.selector}`);
	run('focus', 'tr[data-id="Q3169"] button[title="Remove"]');
	for (const selector of ['th a', 'button[title="Remove"]']) {
		run('press', 'Tab');
		check(evaluate(`document.activeElement.matches('tr[data-id="Q3134"] ${selector}') && document.activeElement.getBoundingClientRect().bottom <= document.querySelector('.ask').getBoundingClientRect().top`), `Missed Callisto ${selector}`);
	}
	const yes = evaluate(`document.querySelector('.closing button').getBoundingClientRect().toJSON()`);
	run('mouse', 'move', String(yes.x + yes.width / 2), String(yes.y + yes.height / 2));
	const frames = evaluate(`(async () => {
		const button = document.querySelector('.closing button'), frames = [];
		for (let i = 0; i < 30; i++) {
			await new Promise(requestAnimationFrame);
			frames.push(button.getBoundingClientRect().top);
		}
		return frames;
	})()`);
	console.log('Confirmation', yes.top, JSON.stringify(frames));
	check(frames.every((top: number) => Math.abs(top - yes.top) < 1) && evaluate(`!!document.querySelector('.will .on')`), 'Hover displaced confirmation');
	run('mouse', 'down');
	run('mouse', 'up');
	run('wait', '500');
	check(evaluate(`!recovery.errors.length && recovery.requests.length === 4 && listPage.commands.at(-1)._tag === 'pick'
		&& listPage.commands.at(-1).list === 'P361/P279*=Q3203' && !!document.querySelector('.ask.done')
		&& !document.querySelector('.closing') && !document.documentElement.style.getPropertyValue('--stuck-bottom')`), 'Original center did not confirm and undock the selected list');
}

try {
	confirmation();
	for (const [width, height] of [[669, 996], [400, 909], [360, 640], [820, 720], [669, 639]]) {
		for (const method of ['pointer', 'keyboard']) {
			console.log(width, height, method);
			run('set', 'viewport', String(width), String(height), '2');
			run('open', origin.href);
			run('wait', '--fn', '!!window.listPage');
			evaluate(`import('/src/lib/fixtures/scenes.ts').then(({ scenes, sceneView }) => {
				const scene = scenes.asking, view = sceneView(scene);
				if (${height === 640 || width === 820}) view.question.thing.label = 'The Assassination of Jesse James by the Coward Robert Ford';
				listPage.start({_tag:'scene', commands:scene.commands, labels:{}, view});
				return true;
			})`);
			run('wait', '.showmore');
			run('wait', '650');
			const initial = bottom();
			check(initial.fixed === (height >= 640), 'Wrong docking mode');
			check(initial.fixed ? initial.clear : initial.hit === 'showmore', 'Obstructed at bottom');
			if (method === 'pointer') {
				if (initial.fixed) {
					run('click', '.whyline button');
					run('wait', '500');
				}
				const expanded = bottom();
				check(!initial.fixed || (expanded.clear && expanded.height > initial.height), 'Obstructed or no growth after disclosure');
				if (expanded.hit !== 'showmore') continue;
				run('mouse', 'move', String(expanded.x), String(expanded.y));
				run('mouse', 'down');
				run('mouse', 'up');
			} else {
				evaluate(`(() => {
					const button = document.querySelector('.showmore');
					button.closest('tr').previousElementSibling.querySelector('button:last-child').focus();
					if (${initial.fixed}) scrollBy(0, button.getBoundingClientRect().bottom - ${initial.top} + 8);
					return true;
				})()`);
				run('press', 'Tab');
				const tab = measure();
				check(tab.focused && (!tab.fixed || tab.clear), 'Tab did not reveal Show more');
				if (tab.fixed) {
					evaluate(`scrollBy(0, ${tab.bottom - tab.top + 6}) || true`);
					const answer = evaluate(`document.querySelector('.answers button').getBoundingClientRect().toJSON()`);
					run('mouse', 'move', String(answer.x + answer.width / 2), String(answer.y + answer.height / 2));
					run('wait', '300');
					const hint = measure();
					check(evaluate(`Math.abs(document.querySelector('.answers button').getBoundingClientRect().top - ${answer.top}) < 1 && !!document.querySelector('.will .on')`), 'Hover displaced the answer');
					check(hint.clear && hint.focused, 'Answer hint covered focus');
				}
				run('press', 'Enter');
				check(evaluate(`(() => {
					const link = document.querySelectorAll('tr.doubt th a')[8], r = link.getBoundingClientRect();
					return document.activeElement === link && link.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
				})()`), 'Focus skipped or obscured the first new row');
			}
			check(evaluate(`!document.querySelector('.showmore') && document.querySelectorAll('tr.doubt').length === 36`), 'Rows did not expand');
		}
	}
} finally {
	run('close');
}
if (failures) throw new Error(`${failures} dock checks failed`);
