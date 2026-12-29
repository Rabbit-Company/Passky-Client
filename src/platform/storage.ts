export interface KeyValueStore {
	get(key: string): Promise<string | null>;
	set(key: string, value: string): Promise<void>;
	remove(key: string): Promise<void>;
}

/** Reads a value and removes it, so it is used only once. */
export async function takeFrom(store: KeyValueStore, key: string): Promise<string | null> {
	const value = await store.get(key);
	if (value !== null) await store.remove(key);
	return value;
}

export function memoryStore(initial: Record<string, string> = {}): KeyValueStore {
	const values = new Map(Object.entries(initial));

	return {
		get: async (key) => values.get(key) ?? null,
		set: async (key, value) => void values.set(key, value),
		remove: async (key) => void values.delete(key),
	};
}

export function localStore(prefix = "passky:"): KeyValueStore {
	return {
		get: async (key) => localStorage.getItem(prefix + key),
		set: async (key, value) => localStorage.setItem(prefix + key, value),
		remove: async (key) => localStorage.removeItem(prefix + key),
	};
}

/**
 * Values kept by the iOS app in the folder it shares with its AutoFill extension. The first time, it takes over what
 * the app kept in the web view before, so nothing is lost.
 */
export async function sharedStore(
	native: {
		get(key: string): Promise<string | null>;
		set(key: string, value: string): Promise<void>;
		remove(key: string): Promise<void>;
	},
	local: Storage = localStorage,
	prefix = "passky:",
): Promise<KeyValueStore> {
	const moved = "moved-from-web-view";
	if ((await native.get(moved)) === null) {
		for (let index = 0; index < local.length; index++) {
			const name = local.key(index);
			if (!name?.startsWith(prefix)) continue;
			const key = name.slice(prefix.length);
			const value = local.getItem(name);
			if (value !== null && (await native.get(key)) === null) await native.set(key, value);
		}
		await native.set(moved, "1");
	}
	return native;
}
