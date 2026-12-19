/**
 * What a session has read, by key. `get` answers at once with a value that has arrived. `load` reads the keys that no
 * read has covered, all in one call, and settles when the read of every key it was given has ended, whoever started
 * it. A key its read brings no value for is not kept, so the next load reads it again.
 */
export interface Cache<K, V extends {}> {
	get(key: K): V | undefined;
	load(keys: readonly K[], read: (missing: K[]) => Promise<(key: K) => V | undefined>): Promise<void>;
}

/** A cache to read from and not to fill. */
export type Reads<K, V extends {}> = Pick<Cache<K, V>, 'get'>;

export function cache<K, V extends {}>(): Cache<K, V> {
	const values = new Map<K, V>();
	const reads = new Map<K, Promise<void>>();
	return {
		get: (key) => values.get(key),
		async load(keys, read) {
			const wanted = [...new Set(keys)];
			const missing = wanted.filter((key) => !values.has(key) && !reads.has(key));
			if (missing.length) {
				const arriving = read(missing).then((valueOf) => {
					for (const key of missing) {
						const value = valueOf(key);
						if (value !== undefined) values.set(key, value);
					}
				}).finally(() => {
					for (const key of missing) reads.delete(key);
				});
				for (const key of missing) reads.set(key, arriving);
			}
			await Promise.all(wanted.map((key) => reads.get(key)));
		},
	};
}
