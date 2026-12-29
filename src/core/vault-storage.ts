// Where a local vault is synced to. S3 storage is the same for every device, so the vault keeps it in its own
// settings. A folder is somewhere else on every device, so each device keeps that for itself.

import {
	S3Client,
	S3Error,
	s3Storage,
	validObjectName,
	validS3Settings,
	type DeviceStorage,
	type S3Send,
	type S3Settings,
	type SyncState,
} from "../vault-sync/index.ts";
import { VAULT_FILE_ENDING } from "./vault-files.ts";

/** The setting of a vault that says where it is synced to. It is encrypted with the rest of the vault. */
export const SYNC_SETTING = "sync";

/** The browser did not let Passky reach the storage, because the person did not allow it. */
export class StorageAccessError extends Error {
	constructor() {
		super("The browser did not allow Passky to reach the storage");
		this.name = "StorageAccessError";
	}
}

/** S3 compatible storage and the name the vault file has in it. */
export interface StorageSettings extends S3Settings {
	/** The name of the vault file in the bucket, such as `Personal.passky`. */
	object: string;
}

/**
 * A file in a folder of this device, which another program carries to the other devices: Dropbox, Syncthing,
 * iCloud Drive and the like. The app only takes a path the person picked in a file dialog (src-tauri/src/vault_folders.rs).
 */
export interface FolderSettings {
	/** The full path of the vault file in that folder, such as `/Users/ana/Dropbox/Passky/Personal.passky`. */
	path: string;
}

/** Where a device syncs a vault to. */
export type SyncPlace = StorageSettings | FolderSettings;

export function isFolder(place: SyncPlace): place is FolderSettings {
	return "path" in place;
}

/** Opens the storage that these settings name. */
export type StorageOpener = (place: SyncPlace) => DeviceStorage;

/** Opens a file in a folder of this device as a storage. */
export type FolderOpener = (path: string) => DeviceStorage;

/** The file in the folder could not be read or written, such as when the folder is on a drive that is not plugged in. */
export class FolderError extends Error {
	constructor(detail: string) {
		super(detail);
		this.name = "FolderError";
	}
}

/** The folders of this device that a vault can sync through. */
export interface VaultFolders {
	/**
	 * Lets the person choose where the copy of a vault goes and gives the path of that file. `vault` is the name of
	 * the vault, which the file is offered under. Null when they cancel.
	 */
	choose(vault: string): Promise<string | null>;
	open: FolderOpener;
}

/** The name of the file at the end of a path, whichever way the system writes its paths. */
export function fileNameOf(path: string): string {
	return path.split(/[\\/]/).pop() ?? "";
}

export function validPlace(place: SyncPlace): boolean {
	if (!isFolder(place)) return validStorageSettings(place);
	return (
		typeof place.path === "string" &&
		place.path.length <= 4096 &&
		!place.path.includes("\0") &&
		fileNameOf(place.path).length > VAULT_FILE_ENDING.length &&
		place.path.endsWith(VAULT_FILE_ENDING)
	);
}

const fields = ["endpoint", "region", "bucket", "accessKeyId", "secretAccessKey", "object"] as const satisfies readonly (keyof StorageSettings)[];

export function validStorageSettings(settings: StorageSettings): boolean {
	return fields.every((field) => typeof settings[field] === "string") && validS3Settings(settings) && validObjectName(settings.object);
}

/** The settings as the vault keeps them, or null when the vault has none or holds something this version does not read. */
export function readStorageSettings(text: string | null): StorageSettings | null {
	if (!text) return null;
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return null;
	}
	if (typeof value !== "object" || value === null || (value as { type?: unknown }).type !== "s3") return null;

	const read = value as Record<string, unknown>;
	if (!fields.every((field) => typeof read[field] === "string")) return null;
	const settings = Object.fromEntries(fields.map((field) => [field, read[field]])) as unknown as StorageSettings;
	return validStorageSettings(settings) ? settings : null;
}

export function writeStorageSettings(settings: StorageSettings): string {
	return JSON.stringify({ type: "s3", ...Object.fromEntries(fields.map((field) => [field, settings[field]])) });
}

/** The name a vault gets in the storage when its owner picks none. */
export function defaultObjectName(vault: string): string {
	return `${vault}${VAULT_FILE_ENDING}`;
}

/** The name for a vault on this device that came from this object, such as `Personal` for `vaults/Personal.passky`. */
export function vaultNameOf(object: string): string {
	const last = object.split("/").pop() ?? "";
	return last.endsWith(VAULT_FILE_ENDING) ? last.slice(0, -VAULT_FILE_ENDING.length) : last;
}

/** Tells one place in a storage from another, so what a device noted about one is never used for the other. */
const placeOf = (place: SyncPlace): string => (isFolder(place) ? ["folder", place.path] : [place.endpoint, place.bucket, place.object]).join("\n");

/**
 * What a device notes after a sync: the copy it and the storage agreed on, for this vault in this place. For a
 * folder the note is also where the device keeps the path, as that belongs to this device alone.
 */
export function writeSyncNote(vaultId: string, place: SyncPlace, state: SyncState): string {
	return JSON.stringify({
		version: 1,
		id: vaultId,
		place: placeOf(place),
		base: state.base,
		tag: state.tag,
		...(isFolder(place) ? { folder: place.path } : {}),
	});
}

/** The folder this device syncs the vault through, as its note says, or null when it syncs through none. */
export function readFolderPlace(text: string | null, vaultId: string): FolderSettings | null {
	if (!text) return null;
	try {
		const note = JSON.parse(text) as Record<string, unknown> | null;
		if (typeof note !== "object" || note === null || note.version !== 1 || note.id !== vaultId || typeof note.folder !== "string") return null;
		const place = { path: note.folder };
		return validPlace(place) && note.place === placeOf(place) ? place : null;
	} catch {
		return null;
	}
}

/** Reads the note back. A note of another vault, another place or another version counts as none. */
export function readSyncNote(text: string | null, vaultId: string, settings: SyncPlace): SyncState | null {
	if (!text) return null;
	try {
		const note = JSON.parse(text) as Record<string, unknown> | null;
		if (typeof note !== "object" || note === null || note.version !== 1 || note.id !== vaultId || note.place !== placeOf(settings)) return null;
		return typeof note.base === "string" && typeof note.tag === "string" && note.tag !== "" ? { base: note.base, tag: note.tag } : null;
	} catch {
		return null;
	}
}

/**
 * The opener for S3 compatible storage, and for folders where the device has them. `send` sends the requests, the
 * `fetch` of the page when left out.
 */
export function s3Opener(send?: S3Send | null, folders?: FolderOpener | null): StorageOpener {
	return (place) => {
		if (!isFolder(place)) return s3Storage(new S3Client(place, send ? { fetch: send } : {}), place.object);
		if (!folders || !validPlace(place)) throw new S3Error("invalid-settings");
		return folders(place.path);
	};
}
