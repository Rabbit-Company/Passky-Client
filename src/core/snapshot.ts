import { Validate, entryTimes, type AccountKeys, type SessionSnapshot, type StoredEncryptedEntry, type StoredVaultKey } from "@rabbit-company/passky-api";

import type { AccountProfile } from "./account.ts";

export interface RestSnapshot {
	kind: "rest";
	server: string;
	serverSupportsSecurityKeys: boolean;
	session: SessionSnapshot;
	stored: StoredEncryptedEntry[];
	/** When this copy of the vault last matched the server, in milliseconds since 1970. */
	syncedAt?: number;
}

export interface LegacySnapshot {
	kind: "legacy";
	server: string;
	username: string;
	kdf: string | null;
	entryFields: boolean;
	check: string;
	token: string;
	keys: { authenticationHash: string; vaultKey: StoredVaultKey } | null;
	profile: AccountProfile;
	stored: StoredEncryptedEntry[];
	/** When this copy of the vault last matched the server, in milliseconds since 1970. */
	syncedAt?: number;
}

/** A local vault. Its items are not here: they stay in the vault file, which this only names. */
export interface LocalSnapshot {
	kind: "local";
	/** The name of the vault file on this device. */
	name: string;
	/** The ID in that file, so another vault that took its name is not mistaken for it. */
	id: string;
	keys: { vaultKey: string } | null;
	/**
	 * Names the vault file as this device last saw it. Nothing is restored from it: it makes two snapshots differ
	 * once the vault changed, which is what the browser extension watches its saved session for.
	 */
	version?: string;
	/**
	 * The vault file itself, still encrypted. Only where AutoFill runs outside the app and has no other way to the
	 * vault, see `VaultFiles.inbox`.
	 */
	file?: string;
}

export type AccountSnapshot = RestSnapshot | LegacySnapshot | LocalSnapshot;

export class SnapshotError extends Error {}

export function encodeKeys(keys: AccountKeys | null): LegacySnapshot["keys"] {
	if (!keys) return null;

	const vaultKey: StoredVaultKey =
		keys.vaultKey.format === "legacy"
			? { format: "legacy", key: keys.vaultKey.key }
			: {
					format: "xchacha20poly1305",
					key: btoa(String.fromCharCode(...keys.vaultKey.key)),
				};
	return { authenticationHash: keys.authenticationHash, vaultKey };
}

export function decodeKeys(value: unknown): AccountKeys | null {
	if (value === null) return null;

	const keys = value as LegacySnapshot["keys"];
	if (!keys || typeof keys.authenticationHash !== "string" || !Validate.hash(keys.authenticationHash) || typeof keys.vaultKey?.key !== "string")
		throw new SnapshotError();
	if (keys.vaultKey.format === "legacy" && /^[a-f0-9]{128}$/.test(keys.vaultKey.key))
		return {
			authenticationHash: keys.authenticationHash,
			vaultKey: { format: "legacy", key: keys.vaultKey.key },
		};

	if (keys.vaultKey.format === "xchacha20poly1305") {
		const key = Uint8Array.from(atob(keys.vaultKey.key), (character) => character.charCodeAt(0));
		if (key.length === 32)
			return {
				authenticationHash: keys.authenticationHash,
				vaultKey: { format: "xchacha20poly1305", key },
			};
	}

	throw new SnapshotError();
}

export function storedRows(value: unknown): StoredEncryptedEntry[] {
	const fields = ["website", "username", "password", "message", "folder", "favorite", "otp"] as const;
	const optional = ["kind", "data"] as const;
	const valid = (row: Record<string, unknown>) =>
		Validate.passwordId(row.id as number) &&
		fields.every((field) => typeof row[field] === "string") &&
		optional.every((field) => row[field] === undefined || typeof row[field] === "string");
	if (!Array.isArray(value) || !value.every((row) => row && typeof row === "object" && valid(row))) throw new SnapshotError();

	return value.map(
		(row) =>
			({
				id: row.id,
				...Object.fromEntries(fields.map((field) => [field, row[field]])),
				kind: row.kind ?? "",
				data: row.data ?? "",
				...entryTimes(row),
			}) as StoredEncryptedEntry,
	);
}
