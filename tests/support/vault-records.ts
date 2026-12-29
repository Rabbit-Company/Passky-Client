import type { VaultRecords } from "../../src/platform/browser-vault-files.ts";

/** The records of a browser kept in memory, with the same promise: one change at a time, all of it or nothing. */
export function memoryRecords(): VaultRecords & { values: Map<string, string>; failNext(message: string): void } {
	const values = new Map<string, string>();
	let queue: Promise<unknown> = Promise.resolve();
	let failure: string | null = null;

	return {
		values,
		failNext: (message) => void (failure = message),
		use(work) {
			const result = queue.then(async () => {
				const before = new Map(values);
				try {
					const done = await work({
						get: async (key) => values.get(key) ?? null,
						keys: async (prefix) => [...values.keys()].filter((key) => key.startsWith(prefix)).sort(),
						set: (key, value) => void values.set(key, value),
						remove: (key) => void values.delete(key),
					});
					if (failure !== null) {
						const message = failure;
						failure = null;
						throw new Error(message);
					}
					return done;
				} catch (caught) {
					values.clear();
					for (const [key, value] of before) values.set(key, value);
					throw caught;
				}
			});
			queue = result.catch(() => undefined);
			return result;
		},
	};
}
