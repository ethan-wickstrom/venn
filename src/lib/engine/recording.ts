export interface Answer {
	status: number;
	body: unknown;
}

export function request(input: RequestInfo | URL, init?: RequestInit) {
	const query = init?.body instanceof URLSearchParams ? init.body.get('query') : null;
	return { query, key: query === null ? `GET ${String(input)}` : `SPARQL\n${query}` };
}

export function replay({ status, body }: Answer) {
	if (body === null) return new Response(null, { status });
	return Response.json(body, { status });
}
