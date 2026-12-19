import * as S from 'effect/Schema';

// MediaWiki omits query for no matches and continue on the last page.
const continuation = S.optionalKey(S.Record(S.String, S.Union([S.String, S.flip(S.FiniteFromString)])));
const pages = <T extends S.Top>(page: T) => S.optionalKey(S.Struct({ pages: S.Array(page) }));
const text = S.optionalKey(S.String);
const pageprops = S.optionalKey(S.Struct({ wikibase_item: text, disambiguation: text }));
const displayed = S.optionalKey(S.Struct({ value: S.String }));

export const categories = S.decodeUnknownSync(S.Struct({
	query: pages(S.Struct({ title: S.String, categories: S.optionalKey(S.Array(S.Struct({ title: S.String }))) })),
	continue: continuation
}));
export const categoryMembers = S.decodeUnknownSync(S.Struct({
	query: pages(S.Struct({ title: S.String, pageprops })), continue: continuation
}));
export const pageSearch = S.decodeUnknownSync(S.Struct({
	query: pages(S.Struct({ index: S.Int, title: S.String, description: text, pageprops }))
}));
export const propertyNames = S.decodeUnknownSync(S.Struct({
	entities: S.Record(S.String, S.Struct({ labels: S.Struct({ en: displayed, mul: displayed }) }))
}));
export const entitySearch = S.decodeUnknownSync(S.Struct({
	search: S.Array(S.Struct({
		id: S.String.check(S.isPattern(/^Q\d+$/)), label: text, description: text,
		display: S.optionalKey(S.Struct({ label: displayed, description: displayed }))
	}))
}));

// Only project terms the reader consumes. Blank-node labels cannot identify things across requests.
const iri = S.Struct({ type: S.Literal('uri'), value: S.NonEmptyString });
const literal = S.Struct({ type: S.Literal('literal'), value: S.String, datatype: text, 'xml:lang': text });
const resource = S.optionalKey(iri);
const label = S.optionalKey(literal);
const count = S.optionalKey(S.Struct({ ...literal.fields, value: S.String.check(S.isPattern(/^\d+$/)) }));
// ?t is a bound property name or a predicate. Direct values and qualifiers may be dates, amounts or entities.
const value = S.optionalKey(S.Union([iri, literal]));
const binding = S.Struct({
	x: resource, e: resource, p: resource, q: resource, a: resource, m: resource, type: resource,
	item: resource, st: resource, kind: resource, page: resource,
	english: label, every: label, article: label, about: label, l: label, d: label,
	n: count, f: count, editions: count, v: value, w: value, t: value
});
export type Row = typeof binding.Type;
export const selectResults = S.decodeUnknownSync(S.Struct({ results: S.Struct({ bindings: S.Array(binding) }) }));
