// Where local vaults are kept on a device. The app saves them as files in its own folder (src-tauri/src/vault_files.rs).

import type { KeyValueStore } from "../platform/storage.ts";

/** What `Account.server` and the saved settings hold for a local vault, which has no server. */
export const LOCAL_SERVER = "local";

/** The ending of a vault file, with the dot. */
export const VAULT_FILE_ENDING = ".passky";

export type VaultFilesReason =
	/** A vault with this name is already there. */
	| "exists"
	/** The file is not the one this device last read or wrote: something else saved it in between. */
	| "changed"
	| "missing"
	| "invalid-name"
	| "too-large"
	/** The device could not read or write the file. */
	| "failed";

export class VaultFilesError extends Error {
	constructor(
		readonly reason: VaultFilesReason,
		detail = "",
	) {
		super(detail ? `The vault file could not be used (${reason}): ${detail}` : `The vault file could not be used (${reason}).`);
		this.name = "VaultFilesError";
	}
}

export interface StoredVaultFile {
	text: string;
	/** Names exactly this content. Handed back to `write`, so a file that something else changed is never overwritten. */
	version: string;
}

export interface VaultWriteOptions {
	/**
	 * Removes the earlier copies the device kept of this vault. Set after a new master password: those copies still
	 * open with the old one.
	 */
	forgetBackups?: boolean;
}

/**
 * Where AutoFill leaves a vault it changed, on a system where AutoFill runs outside the app and can not write the
 * vault file, as on iOS. The app takes the copy in the next time the vault is open there.
 */
export interface VaultInbox {
	/** The copy of the vault with this ID that waits to be taken in, or null when there is none. */
	read(id: string): Promise<string | null>;
	/** Says that `text` was taken in. It is removed, unless a newer copy took its place in the meantime. */
	done(id: string, text: string): Promise<void>;
}

/** The key of the store that the app and AutoFill share, under which a changed vault waits. */
export const vaultInboxKey = (id: string): string => `vault-inbox:${id}`;

/** The inbox as the app sees it, in the store it shares with AutoFill. */
export function storeInbox(store: KeyValueStore): VaultInbox {
	return {
		read: (id) => store.get(vaultInboxKey(id)),
		async done(id, text) {
			if ((await store.get(vaultInboxKey(id))) === text) await store.remove(vaultInboxKey(id));
		},
	};
}

export interface VaultFiles {
	/**
	 * Set where AutoFill runs outside the app. The saved session then carries the vault file, so AutoFill can open
	 * the vault, and what AutoFill changed comes back through here.
	 */
	inbox?: VaultInbox;
	/** Set where the vault must never talk to the storage it syncs with, as inside AutoFill. */
	offline?: boolean;
	/**
	 * Set where the device may lose what it keeps at any time, as a browser does. A vault is then only kept there
	 * together with a storage it syncs with, so there is always a second copy of it.
	 */
	needsStorage?: boolean;
	/** The names of the local vaults on this device, sorted. */
	list(): Promise<string[]>;
	read(name: string): Promise<StoredVaultFile | null>;
	/**
	 * Saves the vault and returns its new version. `replaces` is the version this device last saw, or null when the
	 * vault must not exist yet. Throws `changed` or `exists` when the file is not as expected, and leaves it alone.
	 * The device keeps the earlier copies of the file for a while.
	 */
	write(name: string, text: string, replaces: string | null, options?: VaultWriteOptions): Promise<string>;
	/** When each earlier copy of the vault was put aside, in milliseconds since 1970, the newest first. */
	backups(name: string): Promise<number[]>;
	/** The earlier copy put aside at `time`, or null when the device no longer has it. */
	readBackup(name: string, time: number): Promise<string | null>;
	/** What this device noted about the sync of the vault, or null when it never synced. */
	readSync(name: string): Promise<string | null>;
	/** Keeps the note about the sync of the vault, or removes it with null. */
	writeSync(name: string, text: string | null): Promise<void>;
	/** Deletes the vault, the earlier copies the device kept and the note about its sync. */
	remove(name: string): Promise<void>;
	/**
	 * Lets the person pick a vault file from anywhere, such as one from another computer. Null when they cancel.
	 * `path` says where the file is, on a device that can keep a vault in sync with it (`Platform.vaultFolders`).
	 */
	choose(): Promise<{ name: string; text: string; path?: string } | null>;
}

const NAME = /^[\p{L}\p{N}_-](?:[\p{L}\p{N} _-]{0,62}[\p{L}\p{N}_-])?$/u;
/** Names that Windows keeps for devices, with or without an ending. */
const RESERVED = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** The name as it is saved: without spaces around it and with letters in one form. */
export function vaultName(name: string): string {
	return name.trim().normalize("NFC");
}

/**
 * Whether a vault can have this name. It becomes the name of a file, so it takes letters, numbers, spaces, `-` and
 * `_`, up to 64 characters. The app checks again before it touches a file.
 */
export function validVaultName(name: string): boolean {
	return NAME.test(name) && !RESERVED.test(name);
}

/** `wanted` when no vault has that name, or the first of `wanted 2`, `wanted 3` and so on that is free. */
export function freeVaultName(wanted: string, taken: readonly string[]): string {
	const base = validVaultName(vaultName(wanted)) ? vaultName(wanted) : "Vault";
	// Windows and macOS tell no difference between upper and lower case in file names.
	const used = new Set(taken.map((name) => name.toLowerCase()));
	if (!used.has(base.toLowerCase())) return base;

	for (let number = 2; ; number++) {
		const suffix = ` ${number}`;
		const candidate = `${base.slice(0, 64 - suffix.length).trimEnd()}${suffix}`;
		if (!used.has(candidate.toLowerCase())) return candidate;
	}
}
