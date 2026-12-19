export interface Answer {
	status: number;
	body: unknown;
}

export function request(input: RequestInfo | URL, init?: RequestInit) {
	const query = init?.body instanceof URLSearchParams ? init.body.get('query') : null;
	return { query, key: query === null ? `GET ${String(input)}` : `POST ${String(input)}\n${query}` };
}

// A SELECT's answer is kept as its variables and one array per row, about a third of the size Wikidata sends.
type Binding = Record<string, { value: string }>;
export const pack = (json: { head: { vars: string[] }; results: { bindings: Binding[] } }) => ({
	vars: json.head.vars,
	rows: json.results.bindings.map((row) => json.head.vars.map((name) => row[name]?.value ?? null))
});
const unpack = ({ vars, rows }: ReturnType<typeof pack>) => ({
	head: { vars },
	results: { bindings: rows.map((row) => Object.fromEntries(row.flatMap((value, at) => (value === null ? [] : [[vars[at]!, { value }]])))) }
});

export function replay(key: string, { status, body }: Answer) {
	if (body === null) return new Response(null, { status });
	return Response.json(key.startsWith('POST') ? unpack(body as ReturnType<typeof pack>) : body, { status });
}
