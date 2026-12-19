import type { FactSource, ItemId } from './contract.ts';

const object = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function snakValue(snak: unknown): string {
	if (object(snak)) {
		if (snak.snaktype === 'somevalue') return 'Unknown value';
		if (snak.snaktype === 'novalue') return 'No value specified';
		if (snak.snaktype === 'value' && object(snak.datavalue)) {
			const v = snak.datavalue.value;
			if (typeof v === 'string') return v;
			if (object(v) && typeof v.id === 'string') return v.id;
		}
	}
	return 'See statement';
}

function statement(raw: unknown, property: string) {
	if (!object(raw) || typeof raw.id !== 'string' || !raw.id || !object(raw.mainsnak) || raw.mainsnak.property !== property)
		throw Error('Invalid statement');
	const { id, rank, mainsnak, qualifiers = {}, references = [] } = raw;
	if (rank !== 'normal' && rank !== 'preferred' && rank !== 'deprecated') throw Error('Unknown rank');
	if (!object(qualifiers) || !Array.isArray(references) || !references.every(object)) throw Error('Invalid details');
	const context = Object.entries(qualifiers).flatMap(([key, values]) => {
		if (!Array.isArray(values)) throw Error('Invalid qualifier');
		return values.map((value: unknown) => ({ key, value: snakValue(value) }));
	});
	if (mainsnak.snaktype === 'value' && mainsnak.datatype !== 'wikibase-item') throw Error('Unexpected property type');
	const value = snakValue(mainsnak);
	if (value === 'See statement') throw Error('Unreadable item');
	return { id, rank, value, context, references };
}

export function matches(data: unknown, {property, value}: FactSource) {
	if (!object(data) || data.error || data.warnings || !object(data.claims)) throw Error('Unavailable claims');
	const rows = Object.hasOwn(data.claims, property) ? data.claims[property] : [];
	if (!Array.isArray(rows)) throw Error('Invalid claims');
	const claims = rows.map((row: unknown) => statement(row, property));
	const best = claims.some(c => c.rank === 'preferred') ? 'preferred' : 'normal';
	return claims.filter(c => c.value === value).map(c => ({ ...c, best: c.rank === best }));
}

export type Read = {kind:'found'; claims: ReturnType<typeof matches>; labels: Map<string, string>} | {kind:'unavailable'; paused?: boolean};

// Share pending and valid responses. The disclosure owns the decision to retry a failure.
export function statementReader(signal: AbortSignal, request = fetch, onPause?: () => void) {
	const pending = new Map<string, Promise<unknown>>();
	let tail = Promise.resolve();
	let paused = false;
	function load(query: Record<string,string>, validate: (data: unknown) => void) {
		const key = new URLSearchParams({format:'json', origin:'*', maxlag:'5', ...query}).toString();
		const cached = pending.get(key);
		if (cached) return cached;
		const task = tail.then(async () => {
			if (paused || signal.aborted) return;
			try {
				const response = await request(`https://www.wikidata.org/w/api.php?${key}`, {
					signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]),
					headers: {'Api-User-Agent':'ListExampleEvidence/0.1 (student project; example statement details)'}
				});
				if (response.status === 429 || response.status === 503 || response.headers.has('Retry-After')) paused = true;
				if (!response.ok) return;
				const data: unknown = await response.json();
				if (object(data) && object(data.error) && ['maxlag','ratelimited','readonly'].includes(String(data.error.code))) paused = true;
				validate(data);
				return data;
			} catch {
				return undefined;
			}
		});
		tail = task.then(data => {
			if (data === undefined) pending.delete(key);
			if (paused) onPause?.();
		});
		pending.set(key, task);
		return task;
	}
	return async (item: ItemId, source: FactSource): Promise<Read> => {
		const data = await load({ action:'wbgetclaims', entity:item, property:source.property }, data => matches(data, source));
		if (data === undefined) return paused ? {kind:'unavailable', paused:true} : {kind:'unavailable'};
		const claims = matches(data, source);
		const labels = new Map<string, string>();
		const context = claims.flatMap(c => c.context);
		const ids = [...new Set(context.flatMap(c => [c.key, c.value]).filter(id => /^[QP]\d+$/.test(id)))].slice(0, 50);
		if (ids.length) {
			const result = await load({action:'wbgetentities', ids:ids.join('|'), props:'labels', languages:'en'}, data => {
				if (!object(data) || data.error || !object(data.entities)) throw Error('Unavailable labels');
			});
			if (object(result) && object(result.entities)) {
				for (const id of ids) {
					const item = result.entities[id];
					if (object(item) && object(item.labels) && object(item.labels.en) && typeof item.labels.en.value === 'string')
						labels.set(id, item.labels.en.value);
				}
			}
		}
		return {kind:'found', claims, labels};
	};
}
