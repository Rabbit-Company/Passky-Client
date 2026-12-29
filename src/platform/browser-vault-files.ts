import { VaultFilesError, validVaultName, type VaultFiles } from "../core/vault-files.ts";

/**
 * Local vaults in a browser: the web vault and the extension. A browser has no folder of its own to keep files in,
 * so the vault is kept in the storage the browser gives a website, which the person or the browser can clear at any
 * time. That is why a vault here is always one that syncs with a storage (`needsStorage`): what the browser keeps is
 * a copy, and the rules for it are the ones of the app's folder (src-tauri/src/vault_files.rs).
 */

/** Text by key, kept by the browser. */
export interface VaultRecords {
	/**
	 * Runs `work` on the records. Nothing else reads or changes them until it is done, in this window or another
	 * one, and when it fails nothing it changed is kept. The work may wait for the records only.
	 */
	use<T>(work: (records: OpenRecords) => Promise<T>): Promise<T>;
}

export interface OpenRecords {
	get(key: string): Promise<string | null>;
	/** The keys that start with `prefix`, sorted. */
	keys(prefix: string): Promise<string[]>;
	set(key: string, value: string): void;
	remove(key: string): void;
}

const DAY = 86_400_000;
/** How many of the newest earlier copies are kept whatever their age. */
const RECENT_BACKUPS = 10;
/** For how many days before those the last copy of the day is kept. */
const DAILY_BACKUPS = 30;
const MAX_FILE = 256 * 1024 * 1024;

const fileKey = (name: string) => `file/${name}`;
const versionKey = (name: string) => `version/${name}`;
const syncKey = (name: string) => `sync/${name}`;
const backupPrefix = (name: string) => `backup/${name}/`;
// The time has the same length in every key, so the keys sort by it.
const backupKey = (name: string, time: number) => `${backupPrefix(name)}${String(time).padStart(15, "0")}`;
const backupTime = (key: string) => Number(key.slice(key.lastIndexOf("/") + 1));

/** Which earlier copies stay, given when each was put aside: the newest ones, then the last one of each day before them. */
export function keptBackups(times: readonly number[]): number[] {
	const newestFirst = [...new Set(times)].sort((first, second) => second - first);
	const kept = newestFirst.slice(0, RECENT_BACKUPS);
	const days: number[] = [];
	for (const time of newestFirst.slice(RECENT_BACKUPS)) {
		const day = Math.floor(time / DAY);
		if (days.at(-1) === day) continue;
		if (days.length === DAILY_BACKUPS) break;
		days.push(day);
		kept.push(time);
	}
	return kept;
}

function newVersion(): string {
	return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function browserVaultFiles(
	records: VaultRecords,
	options: {
		now?: () => number;
		/** Lets the person pick a vault file. */
		pick?: () => Promise<{ name: string; text: string } | null>;
		/** Asks the browser not to clear what Passky keeps when it runs short of space. */
		persist?: () => void;
	} = {},
): VaultFiles {
	const now = options.now ?? Date.now;
	const check = (name: string) => {
		if (!validVaultName(name)) throw new VaultFilesError("invalid-name");
	};
	const run = async <T>(work: (records: OpenRecords) => Promise<T>): Promise<T> => {
		try {
			return await records.use(work);
		} catch (caught) {
			if (caught instanceof VaultFilesError) throw caught;
			throw new VaultFilesError("failed", caught instanceof Error ? caught.message : String(caught));
		}
	};

	return {
		needsStorage: true,
		list: () =>
			run(async (open) =>
				(await open.keys(fileKey("")))
					.map((key) => key.slice(fileKey("").length))
					.sort((first, second) => first.toLowerCase().localeCompare(second.toLowerCase())),
			),
		async read(name) {
			check(name);
			return run(async (open) => {
				const text = await open.get(fileKey(name));
				return text === null ? null : { text, version: (await open.get(versionKey(name))) ?? "" };
			});
		},
		async write(name, text, replaces, writeOptions) {
			check(name);
			if (text.length > MAX_FILE) throw new VaultFilesError("too-large");
			const version = newVersion();

			await run(async (open) => {
				const current = await open.get(fileKey(name));
				const backups = await open.keys(backupPrefix(name));
				if (current === null) {
					if (replaces !== null) throw new VaultFilesError("changed");
					// Two names that differ only in upper and lower case are one file on most computers.
					const names = await open.keys(fileKey(""));
					if (names.some((key) => key.slice(fileKey("").length).toLowerCase() === name.toLowerCase())) throw new VaultFilesError("exists");
				} else {
					if (replaces === null) throw new VaultFilesError("exists");
					if ((await open.get(versionKey(name))) !== replaces) throw new VaultFilesError("changed");
					if (!writeOptions?.forgetBackups) {
						const times = backups.map(backupTime);
						const time = Math.max(now(), (times.at(-1) ?? 0) + 1);
						open.set(backupKey(name, time), current);
						const kept = new Set(keptBackups([...times, time]));
						for (const key of backups) if (!kept.has(backupTime(key))) open.remove(key);
					}
				}
				if (writeOptions?.forgetBackups) for (const key of backups) open.remove(key);
				open.set(fileKey(name), text);
				open.set(versionKey(name), version);
			});
			if (replaces === null) options.persist?.();
			return version;
		},
		async backups(name) {
			check(name);
			return run(async (open) => (await open.keys(backupPrefix(name))).map(backupTime).reverse());
		},
		async readBackup(name, time) {
			check(name);
			return run((open) => open.get(backupKey(name, time)));
		},
		async readSync(name) {
			check(name);
			return run((open) => open.get(syncKey(name)));
		},
		async writeSync(name, text) {
			check(name);
			await run(async (open) => (text === null ? open.remove(syncKey(name)) : open.set(syncKey(name), text)));
		},
		async remove(name) {
			check(name);
			await run(async (open) => {
				for (const key of await open.keys(backupPrefix(name))) open.remove(key);
				for (const key of [fileKey(name), versionKey(name), syncKey(name)]) open.remove(key);
			});
		},
		choose: () => options.pick?.() ?? Promise.resolve(null),
	};
}

let shared: VaultFiles | null | undefined;

/**
 * The local vaults this browser keeps, or null where it has no database. One for all of a page, so the windows
 * and the background of the extension read the same copies.
 */
export function browserVaults(options: Parameters<typeof browserVaultFiles>[1] = {}): VaultFiles | null {
	if (shared === undefined) shared = typeof indexedDB === "undefined" ? null : browserVaultFiles(indexedRecords(indexedDB), options);
	return shared;
}

const STORE = "records";

/** The records in the database of the browser, which the windows of Passky and the background of the extension share. */
export function indexedRecords(factory: IDBFactory, name = "passky-vaults"): VaultRecords {
	let opening: Promise<IDBDatabase> | null = null;
	const database = () =>
		(opening ??= new Promise<IDBDatabase>((resolve, reject) => {
			const request = factory.open(name, 1);
			request.onupgradeneeded = () => void request.result.createObjectStore(STORE);
			request.onsuccess = () => {
				const opened = request.result;
				const closed = () => void (opening = null);
				opened.onclose = closed;
				opened.onversionchange = () => {
					opened.close();
					closed();
				};
				resolve(opened);
			};
			request.onerror = () => {
				opening = null;
				reject(request.error ?? new Error("The browser did not open its storage"));
			};
		}));
	const answer = <T>(request: IDBRequest<T>) =>
		new Promise<T>((resolve, reject) => {
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error ?? new Error("The browser did not read its storage"));
		});

	return {
		async use(work) {
			const transaction = (await database()).transaction(STORE, "readwrite");
			const store = transaction.objectStore(STORE);
			const finished = new Promise<void>((resolve, reject) => {
				transaction.oncomplete = () => resolve();
				transaction.onabort = () => reject(transaction.error ?? new Error("The browser did not save"));
			});

			let result;
			try {
				result = await work({
					async get(key) {
						const value: unknown = await answer(store.get(key));
						return typeof value === "string" ? value : null;
					},
					async keys(prefix) {
						const keys: unknown[] = await answer(store.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}￿`)));
						return keys.filter((key): key is string => typeof key === "string");
					},
					set: (key, value) => void store.put(value, key),
					remove: (key) => void store.delete(key),
				});
			} catch (caught) {
				finished.catch(() => undefined);
				try {
					transaction.abort();
				} catch {
					// It ended by itself already.
				}
				throw caught;
			}
			await finished;
			return result;
		},
	};
}
