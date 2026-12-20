// bun scripts/check-replay-target.ts http://localhost:5173
import { execFileSync } from 'node:child_process';
import * as S from 'effect/Schema';

const run = (...args: string[]) => execFileSync('agent-browser', ['--session', `target-${process.pid}`, ...args], { encoding: 'utf8' });
const evaluate = <A>(schema: S.Codec<A>, code: string) => S.decodeUnknownSync(S.fromJsonString(schema))(run('eval', code));
// With no samples, Math.min and Math.max give infinities, which JSON writes as null.
const Stats = S.Struct({ frames: S.Number, min: S.NullOr(S.Number), max: S.NullOr(S.Number), misses: S.Number, focused: S.Boolean, empty: S.Boolean });
const Input = S.Struct({ type: S.String, button: S.Boolean, x: S.Number, y: S.Number, diagram: S.Boolean });
const failures: string[] = [];
try {
	run('open', process.argv[2] ?? 'http://localhost:5173');
	run('wait', '.again');
	for (const [width, height] of [[320, 909], [400, 700], [669, 996], [1440, 900]]) {
		run('set', 'viewport', String(width), String(height));
		run('wait', '.diagram');
		// The navigation test covers Tab order. Here start with a fully visible button.
		evaluate(S.Literal(true), `document.fonts.ready.then(() => {
			const button = document.querySelector('.again');
			button.scrollIntoView({block:'center', behavior:'instant'});
			button.focus();
			window.trace?.abort();
			window.trace = new AbortController();
			const {signal} = trace;
			window.samples = [];
			window.inputs = [];
			window.center = () => {
				const r = button.getBoundingClientRect();
				return [r.x + r.width/2, r.y + r.height/2];
			};
			const [x,y] = center();
			const sample = () => {
				if (signal.aborted) return;
				samples.push({y:center()[1], hit:document.elementFromPoint(x,y) === button,
					focus:document.activeElement === button, diagram:!!document.querySelector('.diagram')});
				requestAnimationFrame(sample);
			};
			requestAnimationFrame(sample);
			for (const type of ['pointerdown','pointerup','click']) document.addEventListener(type, e => {
				inputs.push({type, button:e.target === button, x:e.clientX, y:e.clientY, diagram:!!document.querySelector('.diagram')});
			}, {signal, capture:true});
			return true;
		})`);
		run('press', 'Enter');
		run('wait', '--fn', `document.querySelector('.line').textContent.includes('fill in')`);
		const stats = evaluate(Stats, `(() => {
			const ys = samples.map(s => s.y);
			return { frames:samples.length, min:Math.min(...ys), max:Math.max(...ys), misses:samples.filter(s=>!s.hit).length,
				focused:samples.every(s=>s.focus), empty:samples.some(s=>!s.diagram) };
		})()`);
		// Start a second replay. Press at the *current* center while the circles are absent,
		// then release without retargeting after they appear.
		run('press', 'Enter');
		const [x,y] = evaluate(S.Tuple([S.Number, S.Number]), 'center()');
		run('mouse', 'move', String(x), String(y));
		run('mouse', 'down');
		run('wait', '.diagram');
		run('mouse', 'up');
		const events = evaluate(S.Array(Input), 'inputs');
		console.log(`${width}x${height}`, JSON.stringify({ stats, events }));
		const [, , down, up, click] = events;
		if (!down?.button || down.diagram || !up?.diagram || down.x !== up.x || down.y !== up.y)
			failures.push(`${width}: press did not span opening`);
		if (!up?.button || !click?.button || events.length !== 5) failures.push(`${width}: lost activation`);
		if (!stats.empty || !stats.focused || stats.misses || stats.max === null || stats.min === null || stats.max - stats.min > 1) failures.push(`${width}: unstable`);
	}
} finally {
	run('close');
}
if (failures.length) throw Error(failures.join(', '));
