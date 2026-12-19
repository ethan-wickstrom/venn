// Run against a disposable copy of each static build. Worker replay plus two explicit fault scenarios.
import { readFileSync, writeFileSync } from 'node:fs';
import { encodeSession } from '../src/lib/address.ts';
import { scenes, sceneView } from '../src/lib/fixtures/scenes.ts';
import type { Command } from '../src/lib/contract.ts';

const dir = process.argv[2];
const html = readFileSync(`${dir}/index.html`, 'utf8');
for (const name of ['films', 'physics', 'gaps', 'territory', 'timeout', 'changed']) {
	const commands: Command[] = name === 'physics'
		? [...scenes.physicists.commands, { t: 'pick', list: sceneView(scenes.physicists).guess! }]
		: scenes.picked.commands;
	const view = sceneView({ commands });
	// The recording has no fact IDs. Explicit annotations for this comparison only.
	if (name === 'physics') {
		Object.assign(view.shared[5], { source: { property: 'P106', value: 'Q169470' } });
	} else {
		Object.assign(view.shared[3], { source: { property: 'P495', value: 'Q30' } });
		Object.assign(view.shared[4], { source: { property: 'P364', value: 'Q1860' } });
	}
	if (name === 'gaps') view.status.partial = 'list';
	if (['territory', 'timeout', 'changed'].includes(name)) {
		view.shared.unshift({ label: 'are distributed by InterCom', count: 2, source: {property:'P750', value:'Q1097348'} });
	}
	const script = `
	const scenario = ${JSON.stringify(name)};
	window.probes = [];
	const send = window.fetch.bind(window);
	window.fetch = async (input, options) => {
		if (!String(input).startsWith('https://www.wikidata.org/w/api.php?')) return send(input, options);
		const params = new URL(input).searchParams;
		const probe = {item:params.get('entity'), property:params.get('property'), start:performance.now()};
		probes.push(probe);
		try {
			if (scenario === 'timeout') {
				if (probe.item === 'Q103569') return await new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)));
				return new Response(null, {status:503});
			}
			if (scenario === 'changed') return Response.json(probe.item === 'Q103569' ? {claims:{P750:[
				{rank:'normal', id:'sample-one', mainsnak:{snaktype:'value',property:'P750',datatype:'wikibase-item',datavalue:{value:{id:'Q1097348'}}}},
				{rank:'deprecated', id:'sample-two', mainsnak:{snaktype:'value',property:'P750',datatype:'wikibase-item',datavalue:{value:{id:'Q1097348'}}}}
			]}} : {claims:{}});
			const response = await send(input, options);
			probe.status = response.status;
			return response;
		} finally { probe.end = performance.now(); }
	};
	location.hash = ${JSON.stringify(encodeSession({commands, labels:{}}))};
	const recorded = ${JSON.stringify(view).replaceAll('<', '\\u003c')};
	window.Worker = class {
		postMessage({id, type, commands}) {
			if (type !== 'session') return;
			const data = JSON.stringify(commands) === ${JSON.stringify(JSON.stringify(commands))}
				? {id, type:'view', done:true, view:structuredClone(recorded)}
				: {id, type:'error',message:'This preview only replays the recorded answers. Reload to reset.'};
			setTimeout(() => this.onmessage?.({data}), 30);
		}
		terminate() {}
	};`;
	writeFileSync(`${dir}/${name}.html`, html.replace('</head>', () => `<script>${script}</script></head>`));
}
