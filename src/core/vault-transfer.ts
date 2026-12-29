// Copying items between a vault file and the vault that is open, which is how a vault moves between this device and
// a server. Nothing is ever removed from where it comes from.

import type { Entry, EntryTimes, KdfParameters } from "@rabbit-company/passky-api";

import type { Account } from "./account.ts";
import { LocalAccount } from "./local-account.ts";
import type { VaultFiles } from "./vault-files.ts";
import { VaultFile } from "../vault-file/index.ts";

/** Whether the text is a Passky vault file, as far as that shows without its master password. */
export function isVaultFile(text: string): boolean {
	try {
		VaultFile.idOf(text);
		return true;
	} catch {
		return false;
	}
}

/**
 * The items of a vault file, opened with its master password, with the ones in Recently deleted. `damaged` counts
 * the items that could not be read. Throws `wrong-password` when the password is not the one.
 */
export async function readVaultFile(text: string, password: string): Promise<{ entries: (Entry & EntryTimes)[]; damaged: number }> {
	const vault = await VaultFile.open(text, password);
	try {
		const { entries, damaged } = await vault.decrypt();
		return { entries: entries.map(({ id: _, ...entry }) => entry), damaged: damaged.length };
	} finally {
		vault.lock();
	}
}

export interface VaultCopy {
	/** The name the new vault has on this device. */
	name: string;
	copied: number;
	/** The items that were left out: the ones the account could not read, and the ones a vault does not take. */
	failed: number;
}

/**
 * Makes a new local vault that `password` opens, with a copy of everything `account` holds, also what is in
 * Recently deleted. The account stays as it is. When the copy fails, no half filled vault is left behind.
 */
export async function copyToLocalVault(
	account: Account,
	files: VaultFiles,
	name: string,
	password: string,
	costs?: Omit<KdfParameters, "salt">,
): Promise<VaultCopy> {
	const entries = [...account.entries, ...account.deletedEntries].map(({ id: _, ...entry }) => entry);
	const unread = account.damaged.length;

	const vault = await LocalAccount.create(files, name, password, costs);
	try {
		const result = entries.length > 0 ? await vault.import(entries) : { imported: 0, failed: 0 };
		return { name: vault.username, copied: result.imported, failed: result.failed + unread };
	} catch (caught) {
		await files.remove(vault.username).catch(() => undefined);
		throw caught;
	} finally {
		vault.lock();
	}
}
