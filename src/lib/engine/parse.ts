/** Reads a value from outside the engine into a type the engine owns, or returns an Error that says where it was wrong. */
export type Parser<T> = (value: unknown) => T | Error;
type Out<P> = P extends Parser<infer T> ? T : never;

class Wrong extends Error { readonly path: string; readonly what: string; constructor(path: string, what: string) { super(`${path || 'the answer'} ${what}`); this.path = path; this.what = what; } }
const under = (step: string, e: Error) => (e instanceof Wrong ? new Wrong(step + (e.path && !e.path.startsWith('[') ? '.' : '') + e.path, e.what) : e);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export const text: Parser<string> = (value) => (typeof value === 'string' ? value : new Wrong('', 'is not text'));
export const number: Parser<number> = (value) => (typeof value === 'number' ? value : new Wrong('', 'is not a number'));
/** Text, or a number written out as text. MediaWiki sends some of its `continue` values as numbers, e.g. a page id. */
export const written: Parser<string> = (value) => (typeof value === 'number' ? String(value) : text(value));

export const list = <T>(item: Parser<T>): Parser<T[]> => (value) => {
	if (!Array.isArray(value)) return new Wrong('', 'is not a list');
	const out: T[] = [];
	for (const [i, v] of value.entries()) { const r = item(v); if (r instanceof Error) return under(`[${i}]`, r); out.push(r); }
	return out;
};

/** An object whose every field, whatever its name, parses with one parser. */
export const dict = <T>(item: Parser<T>): Parser<Record<string, T>> => (value) => {
	if (!isObject(value)) return new Wrong('', 'is not an object');
	const out: Record<string, T> = {};
	for (const [k, v] of Object.entries(value)) { const r = item(v); if (r instanceof Error) return under(k, r); out[k] = r; }
	return out;
};

/** An object with these fields. Fields it does not name are left out. */
export const object = <S extends Record<string, Parser<unknown>>>(fields: S): Parser<{ [K in keyof S]: Out<S[K]> }> => (value) => {
	if (!isObject(value)) return new Wrong('', 'is not an object');
	const out: Record<string, unknown> = {};
	for (const [k, field] of Object.entries(fields)) { const r = field(value[k]); if (r instanceof Error) return under(k, r); out[k] = r; }
	return out as { [K in keyof S]: Out<S[K]> };
};

/** An absent or null field takes the fallback. Any other value must parse. */
export const optional = <T, D>(parse: Parser<T>, fallback: D): Parser<T | D> => (value) => (value === undefined || value === null ? fallback : parse(value));
