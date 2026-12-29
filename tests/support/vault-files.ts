import { VaultFilesError, validVaultName, type VaultFiles, type VaultWriteOptions } from "../../src/core/vault-files.ts";

/** Names the content of a file, as the app's hash does. */
const versionOf = (text: string): string => Bun.hash(text).toString(36);

export interface MemoryVaultFiles extends VaultFiles {
	/** The vault files by name, as they are "on disk". */
	files: Map<string, string>;
	/** The earlier copies kept of each vault, oldest first. */
	kept: Map<string, { time: number; text: string }[]>;
	/** The note each vault has about its sync. */
	notes: Map<string, string>;
	/** Every write that was asked for, also the refused ones. */
	writes: { name: string; replaces: string | null; options?: VaultWriteOptions }[];
	/** The next writes fail as a full or unplugged disk would. */
	failWrites(count: number): void;
	/** What the file picker returns next. */
	picked: { name: string; text: string; path?: string } | null;
	/** Saves a file as another program would, behind the back of whoever has the vault open. */
	saveOutside(name: string, text: string): void;
}

/** Vault files kept in memory, with the rules of the app's folder: versions, refused saves and backups. */
export function memoryVaultFiles(): MemoryVaultFiles {
	const files = new Map<string, string>();
	const kept = new Map<string, { time: number; text: string }[]>();
	// Every copy gets a time of its own, a minute after the one before.
	let time = Date.parse("2026-03-01T10:00:00.000Z");
	const notes = new Map<string, string>();
	const writes: MemoryVaultFiles["writes"] = [];
	let failing = 0;
	const check = (name: string) => {
		if (!validVaultName(name)) throw new VaultFilesError("invalid-name");
	};

	const store: MemoryVaultFiles = {
		files,
		kept,
		notes,
		writes,
		picked: null,
		failWrites: (count) => void (failing = count),
		saveOutside: (name, text) => void files.set(name, text),

		async list() {
			return [...files.keys()].sort((first, second) => first.toLowerCase().localeCompare(second.toLowerCase()));
		},
		async read(name) {
			check(name);
			const text = files.get(name);
			return text === undefined ? null : { text, version: versionOf(text) };
		},
		async write(name, text, replaces, options) {
			check(name);
			writes.push({ name, replaces, ...(options ? { options } : {}) });
			if (failing > 0) {
				failing--;
				throw new VaultFilesError("failed", "No space left on device");
			}

			const current = files.get(name);
			if (current !== undefined && replaces === null) throw new VaultFilesError("exists");
			if (current === undefined && replaces !== null) throw new VaultFilesError("changed");
			if (current !== undefined && versionOf(current) !== replaces) throw new VaultFilesError("changed");

			if (current !== undefined) kept.set(name, [...(kept.get(name) ?? []), { time: (time += 60_000), text: current }]);
			if (options?.forgetBackups) kept.delete(name);
			files.set(name, text);
			return versionOf(text);
		},
		async backups(name) {
			check(name);
			return (kept.get(name) ?? []).map((copy) => copy.time).reverse();
		},
		async readBackup(name, at) {
			check(name);
			return kept.get(name)?.find((copy) => copy.time === at)?.text ?? null;
		},
		async readSync(name) {
			check(name);
			return notes.get(name) ?? null;
		},
		async writeSync(name, text) {
			check(name);
			if (text === null) notes.delete(name);
			else notes.set(name, text);
		},
		async remove(name) {
			check(name);
			files.delete(name);
			kept.delete(name);
			notes.delete(name);
		},
		async choose() {
			return store.picked;
		},
	};
	return store;
}
