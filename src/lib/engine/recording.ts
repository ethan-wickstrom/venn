import * as Function from 'effect/Function';
import * as Predicate from 'effect/Predicate';

export interface Answer {
	readonly status: number;
	readonly body: unknown;
}

export type RecordedRequest = string | Readonly<URL> | { readonly url: string };
export interface RecordedInit {
	readonly body?: unknown;
}

const urlOf = (input: RecordedRequest): string =>
	typeof input === 'string' ? input : 'href' in input ? input.href : input.url;

export const request: {
	(init?: RecordedInit): (input: RecordedRequest) => { readonly query: string | null; readonly key: string };
	(input: RecordedRequest, init?: RecordedInit): { readonly query: string | null; readonly key: string };
} = Function.dual(
	(args) => typeof args[0] === 'string' || args[0] instanceof URL || Predicate.hasProperty(args[0], 'url'),
	(input: RecordedRequest, init?: RecordedInit) => {
		const query = init?.body instanceof URLSearchParams ? init.body.get('query') : null;
		return { query, key: query === null ? `GET ${urlOf(input)}` : `SPARQL\n${query}` };
	}
);

export function replay({ status, body }: Answer) {
	if (body === null) return new Response(null, { status });
	return Response.json(body, { status });
}
