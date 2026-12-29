// Brings a vault on this device and its copy in the storage to the same state.

import { VaultFile, VaultFileError, type MergeConflict } from "../vault-file/index.ts";
import { S3Error } from "./s3.ts";
import type { StoredCopy, VaultStorage } from "./storage.ts";

export type SyncReason =
	/** The copy in the storage opens with another vault key: the master password was changed on one side. */
	| "other-key"
	/** The storage holds another vault under this name. */
	| "different-vault"
	/** The copy in the storage has a master password from before the one this device has, or one of another history. */
	| "older-copy"
	/** What the storage holds is no vault file, or a damaged one. */
	| "not-a-vault";

export class SyncError extends Error {
	constructor(
		readonly reason: SyncReason,
		/** The copy in the storage that could not be taken in. */
		readonly remote: StoredCopy,
	) {
		super(`The vault could not be synced (${reason}).`);
		this.name = "SyncError";
	}
}

/** What this device and the storage last agreed on. A device keeps it between syncs. */
export interface SyncState {
	/** The vault file as the storage had it then. */
	base: string;
	/** The tag of that copy in the storage. */
	tag: string;
}

export interface SyncOutcome {
	state: SyncState;
	/** Whether the vault on this device took something in, and should be shown and saved again. */
	pulled: boolean;
	/** Whether the storage got a new copy. */
	pushed: boolean;
	conflicts: MergeConflict[];
}

/** How often a sync starts over when another device wrote to the storage in between. */
const ATTEMPTS = 4;

/**
 * Syncs an unlocked vault with its copy in the storage: takes in what the other devices changed, then writes the
 * result back when this device has something they do not. `known` is the state from the last sync, or null on the
 * first one.
 *
 * A write names the copy it replaces, so when another device was faster the storage refuses it and the sync starts
 * over with that device's copy. Nothing is ever written over unseen.
 *
 * When the storage holds an older copy than this device saw there before, as after a restored backup or when someone
 * put an old file back, nothing goes back with it: the two are merged as copies that never met, where the later
 * change of every item wins and a deletion stays a deletion.
 */
export async function syncVault(vault: VaultFile, storage: VaultStorage, known: SyncState | null): Promise<SyncOutcome> {
	const key = vault.exportKey();
	const opened: VaultFile[] = [];
	const open = async (text: string): Promise<VaultFile> => {
		const copy = await VaultFile.openWithKey(text, key);
		opened.push(copy);
		return copy;
	};
	const written = (caught: unknown): false => {
		if (caught instanceof S3Error && caught.reason === "changed") return false;
		throw caught;
	};

	try {
		let state = known;
		let pulled = false;
		const conflicts: MergeConflict[] = [];

		for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
			const found = await storage.read(state?.tag);
			if (found === null) {
				// Nothing there yet, or the copy was removed: this device's vault becomes the copy.
				const text = await vault.seal();
				const tag = await storage.write(text, null).catch(written);
				if (tag === false) continue;
				return { state: { base: text, tag }, pulled, pushed: true, conflicts };
			}

			const remote: StoredCopy = found === "unchanged" ? { text: state!.base, tag: state!.tag } : found;
			// The file says which vault it is before any key opens it, which tells another vault from another password.
			let id: string | null = null;
			try {
				id = VaultFile.idOf(remote.text);
			} catch (caught) {
				if (!(caught instanceof VaultFileError)) throw caught;
			}
			if (id === null) throw new SyncError("not-a-vault", remote);
			if (id !== vault.id) throw new SyncError("different-vault", remote);

			const theirs = await open(remote.text).catch((caught) => {
				if (!(caught instanceof VaultFileError)) throw caught;
				throw new SyncError(caught.reason === "wrong-password" ? "other-key" : "not-a-vault", remote);
			});
			if (theirs.id !== vault.id) throw new SyncError("different-vault", remote);

			const seen = state ? await open(state.base).catch(() => null) : null;
			// Every copy that is written to the storage has a higher revision than the one it replaces. One that has not
			// did not come from what this device saw, so that is no base to tell its changes by.
			const base = seen && (remote.text === state!.base || theirs.revision > seen.revision) ? seen : null;

			const report = vault.merge(theirs, base);
			pulled ||= report.changed;
			conflicts.push(...report.conflicts);
			state = { base: remote.text, tag: remote.tag };
			if (!report.ahead) return { state, pulled, pushed: false, conflicts };

			const text = await vault.seal();
			const tag = await storage.write(text, remote.tag).catch(written);
			if (tag !== false) return { state: { base: text, tag }, pulled, pushed: true, conflicts };
		}
		throw new S3Error("changed");
	} finally {
		key.fill(0);
		for (const copy of opened) copy.lock();
	}
}
