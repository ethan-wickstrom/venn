import { it, expect, vi } from 'vitest';
import { matches, statementReader } from './statements.ts';
import { present } from './engine/view.ts';
import { fold } from './engine/fold.ts';
import { scenes, sceneView } from './fixtures/scenes.ts';
import { resultGroups } from './view.ts';
import { tableText } from './export.ts';

const target = { property: 'P750', value: 'Q1097348' };
const snak = (id: string) => ({ snaktype: 'value', property: 'P750', datatype: 'wikibase-item', datavalue: { value: { id } } });
const base = { rank: 'normal', id: 'opaque/one', mainsnak: snak(target.value) };
const claims = (...rows: unknown[]) => ({ claims: { P750: rows } });

it('preserves the selected property and value without assuming every example states it directly', () => {
	const fact = {kind: 'item', p: 'P750', t: 'P279', v: 'Q1097348', stated: true} as const;
	const shown = present.sharedFacts([fact], new Map(), {get: id => ({ label: id === 'Q1097348' ? 'InterCom' : 'distributor', description:'' })});
	expect(shown[0]).toMatchObject({label:'are distributed by InterCom', source:target});
});

it('retains all matches, repeated qualifiers, missing context and independent reference groups', () => {
	const records = claims({ ...base, qualifiers: {P17:[snak('Q28'),snak('Q30')]}, references:[{hash:'one'}, {hash:'two'}] },
		{...base, id:'other', qualifiers:{P17:[snak('Q145')]}}, {...base,id:'third'});
	expect(matches(records,target).map(c => [c.id,c.context.map(q => q.value),c.references.length,c.best])).toEqual([
		['opaque/one',['Q28','Q30'],2,true], ['other',['Q145'],0,true], ['third',[],0,true]
	]);
});

it('determines rank across the entire property, including unknown and deprecated values', () => {
	const deprecated = { ...base, id:'old', rank:'deprecated' };
	for (const mainsnak of [snak('Q99'), {property:'P750',snaktype:'somevalue'}, {property:'P750',snaktype:'novalue'}]) {
		expect(matches(claims(base,deprecated,{...base,id:'new',rank:'preferred',mainsnak}),target).map(c=>c.best)).toEqual([false,false]);
	}
	expect(matches(claims({...base,rank:'preferred'},deprecated),target).map(c=>c.best)).toEqual([true,false]);
	expect(matches(claims({...base,mainsnak:snak('Q99')}),target)).toEqual([]);
});

it('keeps a delayed read distinct from a missing item and reuses one read for the same property', async () => {
	const pending = Promise.withResolvers<Response>();
	const request = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(Response.json({error:{code:'no-such-entity'}}));
	const read = statementReader(new AbortController().signal, request);
	const first = read('Q103569',target), other = read('Q103569',{...target,value:'Q99'}), missing = read('Q184843',target);
	await Promise.resolve();
	expect(request).toHaveBeenCalledTimes(1);
	pending.resolve(Response.json(claims(base)));
	expect(await first).toMatchObject({kind:'found',claims:[{id:base.id}]});
	expect(await other).toMatchObject({kind:'found',claims:[]});
	expect(await missing).toEqual({kind:'unavailable'});
	expect(request).toHaveBeenCalledTimes(2);
});

it('stops queued requests after throttling and reports unavailable, not an empty match', async () => {
	const request = vi.fn().mockResolvedValue(new Response(null,{status:429,headers:{'Retry-After':'30'}}));
	const read = statementReader(new AbortController().signal,request);
	expect(await Promise.all([read('Q1',target),read('Q2',target)])).toEqual([{kind:'unavailable'},{kind:'unavailable'}]);
	expect(request).toHaveBeenCalledTimes(1);
});

it('distinguishes explicit Yes from suggested films without changing scores, rows or coverage', () => {
	const view = sceneView(scenes.picked);
	view.status.partial = 'list';
	const before = structuredClone(view);
	const groups = resultGroups(view,fold(scenes.picked.commands));
	const {header, rows} = tableText(view,false,groups);
	expect(rows).toHaveLength(39);
	expect(rows.slice(0,5).map(r=>[r[0], r[header.indexOf('Group')]])).toEqual([
		['Alien','Your examples'],['Blade Runner','Your examples'],['Gladiator','You confirmed'],['The Martian','You confirmed'],['American Gangster','Suggested matches']
	]);
	expect(rows.every(r=>r[header.indexOf('List status')]==='Gaps possible')).toBe(true);
	expect(view).toEqual(before);
});
