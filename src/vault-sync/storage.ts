// Where a copy of a vault is kept for its other devices: one encrypted object that every device reads and writes.

import { S3Client, S3Error } from "./s3.ts";

/** A copy of the vault file in the storage. */
export interface StoredCopy {
	text: string;
	/** Names exactly this copy. Handed back when it is replaced, so a copy that another device wrote meanwhile is never written over. */
	tag: string;
}

export interface VaultStorage {
	/**
	 * Reads the copy, or gives null when the storage holds none. With `known`, the tag of the copy the caller has,
	 * gives `"unchanged"` when that is still the one there.
	 */
	read(known?: string): Promise<StoredCopy | "unchanged" | null>;
	/**
	 * Writes a copy and returns its tag. `replaces` is the tag of the copy it takes the place of, or null when the
	 * storage must hold none yet. Fails with the reason `changed` when that does not hold, and writes nothing.
	 */
	write(text: string, replaces: string | null): Promise<string>;
}

/** Whether an object can have this name: up to 512 characters, with no part that is empty, `.` or `..`. */
export function validObjectName(name: string): boolean {
	return name.length > 0 && name.length <= 512 && /^[\x20-\x7e]+$/.test(name) && name.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/** A storage that a device was told to sync a vault with. */
export interface DeviceStorage extends VaultStorage {
	/** Makes sure the storage can be used as it was set up, before anything of the vault is written to it. */
	check(): Promise<void>;
	/** Deletes the copy of the vault. A device that still syncs with this storage puts its own copy there again. */
	remove(): Promise<void>;
}

export interface S3Storage extends DeviceStorage {
	/**
	 * Makes sure the storage can be reached with these settings and refuses a write it should refuse. Without that,
	 * two devices could write over each other and lose changes, so such a storage is not used. It writes a small
	 * object beside the vault for the check and deletes it again.
	 */
	check(): Promise<void>;
}

/** A vault kept as one object in S3 compatible storage. */
export function s3Storage(client: S3Client, name: string): S3Storage {
	if (!validObjectName(name)) throw new S3Error("invalid-settings");

	const refused = async (work: () => Promise<unknown>): Promise<boolean> => {
		try {
			await work();
			return false;
		} catch (caught) {
			if (caught instanceof S3Error && caught.reason === "changed") return true;
			throw caught;
		}
	};

	return {
		read: (known) => client.get(name, known).then((object) => (object === null || object === "unchanged" ? object : { text: object.text, tag: object.etag })),
		write: (text, replaces) => client.put(name, text, replaces),
		remove: () => client.delete(name),
		async check() {
			const random = [...crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
			const probe = `${name}.check-${random}`;
			try {
				await client.put(probe, "Passky checks that this storage refuses a write over a changed file.", null);
				// Both must be refused: the object is there, and it is not the one with this tag.
				const safe =
					(await refused(() => client.put(probe, "second", null))) && (await refused(() => client.put(probe, "third", '"00000000000000000000000000000000"')));
				if (!safe) throw new S3Error("unconditional");
			} finally {
				await client.delete(probe).catch(() => undefined);
			}
		},
	};
}
