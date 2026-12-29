// The Passky vault file, version 1.
//
// A vault file is everything a local vault needs: no server, no account. It is one line of JSON:
//
//   {"format":"passky-vault","version":1,"id":"<id>","kdf":"<kdf>","key":"<key>","body":"<body>"}
//
//   id    22 characters of base64url: 16 random bytes that name this vault on every device that has a copy.
//   kdf   The Argon2id costs and salt that turn the master password into the password key, as Passky accounts
//         write them: $argon2id$v=19$m=65536,t=3,p=4$<salt>
//   key   The vault key, 32 random bytes, encrypted with the password key.
//   body  The content, encrypted with the vault key.
//
// The content is JSON too, padded with spaces at the end to a multiple of 16 KiB:
//
//   {"revision":12,"savedAt":"<time>","items":[<item>],"deleted":[{"id":<id>,"deletedAt":"<time>"}],
//    "settings":{"<name>":{"value":"<text>","changedAt":"<time>"}},"earlierKeys":["<mark>"]}
//
//   revision  Grows with every save, so a device can tell an older copy of the file from a newer one.
//   items     The items, each one encrypted field by field exactly as a Passky Server stores them, with an ID and
//             the times it was created and changed.
//   deleted   The IDs of deleted items and when each was deleted, so a deletion reaches the other copies of the
//             vault and an older copy can not bring the item back.
//   settings  What belongs to the vault and not to one device, such as where it is synced to. They are encrypted
//             with everything else, so they may hold secrets. An empty value means the setting was removed.
//   earlierKeys  A mark of every vault key the vault had before this one, the oldest first. Only someone who holds
//             a vault key can make its mark. A copy with a new master password shows with it that it comes from
//             the copy a device has, and is not an old copy that someone put back.
//
// What the encryption gives:
//
//   - Everything is XChaCha20-Poly1305. The key and the body are each bound to the format, the version and the ID
//     of the vault, and the key to the kdf as well, so no part can be moved into another vault or another version.
//   - The whole content is one sealed piece. Nobody without the vault key can add, remove, change or reorder an
//     item, or put back an older version of a single item. The only thing they can do is put back an older copy
//     of the whole file, which the revision shows to a device that saw a newer one.
//   - Someone who holds the file learns its size in steps of 16 KiB, and nothing else: not how many items it has,
//     not when any of them changed.
//   - The password key, the key that seals the body and the key that encrypts the items are three different keys.
//   - A new master password comes with a new vault key and every item encrypted again, so the old password opens
//     nothing that is saved after the change.
//   - A device moves on to the master password of another copy only when that copy names the key of the device
//     among its earlier keys. Someone who knows an old master password can not make such a copy, so they can not
//     bring a device back to a password they know.
//
// A reader refuses a version it does not know and anything that is not exactly this shape.

import { entryFields, entryTimes, parseKdf, type EntryTimes, type StoredEncryptedEntry } from "@rabbit-company/passky-api";

export const VAULT_FORMAT = "passky-vault";
export const VAULT_VERSION = 1;

/** The most characters a vault file may have. A larger one is refused before anything is read from it. */
export const MAX_VAULT_FILE = 256 * 1024 * 1024;
/** The most items, and the most deleted IDs, a vault may hold. */
export const MAX_VAULT_ITEMS = 100_000;
/** The content is padded to a multiple of this many bytes, which is all the size of a file tells. */
export const PADDING_BLOCK = 16 * 1024;

/** The most characters one encrypted field of an item may have. The largest field, `data`, stays well below it. */
const MAX_FIELD = 256 * 1024;

export type VaultFileReason =
	/** The text is no Passky vault file. */
	| "not-a-vault"
	/** A newer Passky wrote the file in a version this one does not know. */
	| "newer-version"
	/** The file is larger than a vault may be. */
	| "too-large"
	/** The file asks for key derivation costs outside what Passky accepts. */
	| "unsafe-kdf"
	/** The master password does not open the file. A changed `kdf` or `key` looks the same. */
	| "wrong-password"
	/** The file was changed or cut off, or its content is not what a vault holds. */
	| "damaged"
	/** A vault needs a master password. */
	| "no-password"
	/** The vault is locked, so it can not read or change items. */
	| "locked"
	/** No item has this ID. */
	| "unknown-item"
	/** The vault is full. */
	| "full"
	/** Two vaults that are not copies of one another, or that do not share a key, were asked to merge. */
	| "different-vault"
	/** A setting has a name or a value that a vault does not take. */
	| "invalid-setting"
	/** The other copy does not come from this one with a newer master password, so its key is not taken over. */
	| "not-newer";

export class VaultFileError extends Error {
	constructor(readonly reason: VaultFileReason) {
		super(reason);
		this.name = "VaultFileError";
	}
}

/** The part of a vault file that is readable without the master password. */
export interface VaultHeader {
	id: string;
	kdf: string;
	key: string;
	body: string;
}

/** The ID of a deleted item and when it was deleted. */
export interface DeletedItem {
	id: number;
	/** ISO 8601 time. */
	deletedAt: string;
}

/** A setting of the vault and when it was last changed. An empty value means it was removed. */
export interface VaultSetting {
	value: string;
	/** ISO 8601 time. */
	changedAt: string;
}

/** What a vault holds, as it is sealed into the body. */
export interface VaultContent {
	revision: number;
	/** ISO 8601 time of the save that made this revision. */
	savedAt: string;
	items: StoredEncryptedEntry[];
	deleted: DeletedItem[];
	settings: Record<string, VaultSetting>;
	/** A mark of every vault key the vault had before the current one, the oldest first. */
	earlierKeys: string[];
}

/** How many earlier keys a vault remembers. A copy that is further behind than this is opened as a new vault. */
export const MAX_EARLIER_KEYS = 64;

/** How many settings a vault holds at most, and how long the value of one may be. */
export const MAX_VAULT_SETTINGS = 32;
export const MAX_SETTING_VALUE = 8192;
const SETTING_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/** Whether a setting can have this name: lower case letters, digits and `-`, up to 32 characters. */
export const isSettingName = (name: string): boolean => SETTING_NAME.test(name);

const ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const hasOnly = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
	Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const isBase64 = (value: unknown, most: number): value is string =>
	typeof value === "string" && value.length > 0 && value.length <= most && value.length % 4 === 0 && BASE64_PATTERN.test(value);
const isTime = (value: unknown): value is string => typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));
/** IDs are whole numbers that every JSON reader keeps exact. */
export const isItemId = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/** Reads the readable part of a vault file. Nothing in it is trusted before the keys have opened it. */
export function readHeader(text: string): VaultHeader {
	if (typeof text !== "string") throw new VaultFileError("not-a-vault");
	if (text.length > MAX_VAULT_FILE) throw new VaultFileError("too-large");

	let file: unknown;
	try {
		file = JSON.parse(text);
	} catch {
		throw new VaultFileError("not-a-vault");
	}
	if (!isObject(file) || file.format !== VAULT_FORMAT) throw new VaultFileError("not-a-vault");
	if (typeof file.version !== "number" || !Number.isSafeInteger(file.version) || file.version < 1) throw new VaultFileError("not-a-vault");
	if (file.version > VAULT_VERSION) throw new VaultFileError("newer-version");

	const { id, kdf, key, body } = file;
	if (!hasOnly(file, ["format", "version", "id", "kdf", "key", "body"])) throw new VaultFileError("damaged");
	if (typeof id !== "string" || !ID_PATTERN.test(id)) throw new VaultFileError("damaged");
	if (typeof kdf !== "string" || kdf.length > 100) throw new VaultFileError("damaged");
	if (parseKdf(kdf) === null) throw new VaultFileError("unsafe-kdf");
	if (!isBase64(key, 512) || !isBase64(body, MAX_VAULT_FILE)) throw new VaultFileError("damaged");

	return { id, kdf, key, body };
}

export function writeFile(header: VaultHeader): string {
	return JSON.stringify({ format: VAULT_FORMAT, version: VAULT_VERSION, id: header.id, kdf: header.kdf, key: header.key, body: header.body });
}

function readItem(value: unknown): StoredEncryptedEntry {
	if (!isObject(value) || !isItemId(value.id)) throw new VaultFileError("damaged");
	const times = entryTimes(value);
	const allowed = ["id", ...entryFields, ...Object.keys(times)];
	if (!hasOnly(value, allowed)) throw new VaultFileError("damaged");

	const item = { id: value.id, ...times } as StoredEncryptedEntry;
	for (const field of entryFields) {
		const text = value[field];
		if (typeof text !== "string" || text.length > MAX_FIELD) throw new VaultFileError("damaged");
		item[field] = text;
	}
	// The two fields no item is without. The rest may be empty, as on a server.
	if (item.website === "" || item.password === "" || times.createdAt === undefined || times.updatedAt === undefined) throw new VaultFileError("damaged");
	return item;
}

function readDeleted(value: unknown): DeletedItem {
	if (!isObject(value) || !hasOnly(value, ["id", "deletedAt"]) || !isItemId(value.id) || !isTime(value.deletedAt)) throw new VaultFileError("damaged");
	return { id: value.id, deletedAt: value.deletedAt };
}

function readSettings(value: unknown): Record<string, VaultSetting> {
	if (!isObject(value) || Object.keys(value).length > MAX_VAULT_SETTINGS) throw new VaultFileError("damaged");

	const settings: Record<string, VaultSetting> = {};
	for (const [name, setting] of Object.entries(value)) {
		if (!isSettingName(name) || !isObject(setting) || !hasOnly(setting, ["value", "changedAt"])) throw new VaultFileError("damaged");
		if (typeof setting.value !== "string" || setting.value.length > MAX_SETTING_VALUE || !isTime(setting.changedAt)) throw new VaultFileError("damaged");
		settings[name] = { value: setting.value, changedAt: setting.changedAt };
	}
	return settings;
}

/**
 * Reads the content of a vault after the vault key opened it. The key already proved that a holder of it wrote this,
 * so the checks here are against a faulty writer: a vault that reads back is one that every part of Passky can use.
 */
export function readContent(text: string): VaultContent {
	let content: unknown;
	try {
		content = JSON.parse(text);
	} catch {
		throw new VaultFileError("damaged");
	}
	if (!isObject(content) || !hasOnly(content, ["revision", "savedAt", "items", "deleted", "settings", "earlierKeys"])) throw new VaultFileError("damaged");

	const { revision, savedAt, items, deleted, settings, earlierKeys } = content;
	if (!Array.isArray(earlierKeys) || earlierKeys.length > MAX_EARLIER_KEYS || !earlierKeys.every((mark) => isBase64(mark, 44) && mark.length === 44))
		throw new VaultFileError("damaged");
	if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1 || !isTime(savedAt)) throw new VaultFileError("damaged");
	if (!Array.isArray(items) || !Array.isArray(deleted) || items.length > MAX_VAULT_ITEMS || deleted.length > MAX_VAULT_ITEMS)
		throw new VaultFileError("damaged");

	const result: VaultContent = {
		revision,
		savedAt,
		items: items.map(readItem),
		deleted: deleted.map(readDeleted),
		settings: readSettings(settings),
		earlierKeys: [...earlierKeys],
	};
	const ids = new Set([...result.items, ...result.deleted].map((entry) => entry.id));
	// An ID is used once: by one item, or by one deletion.
	if (ids.size !== result.items.length + result.deleted.length) throw new VaultFileError("damaged");
	return result;
}

/** The content as text, with spaces at the end up to the next multiple of {@link PADDING_BLOCK}. */
export function writeContent(content: VaultContent): string {
	const settings = Object.fromEntries(
		Object.keys(content.settings)
			.sort()
			.map((name) => [name, content.settings[name]]),
	);
	const text = JSON.stringify({
		revision: content.revision,
		savedAt: content.savedAt,
		items: content.items.map(writeItem),
		deleted: content.deleted,
		settings,
		earlierKeys: content.earlierKeys,
	});
	const bytes = new TextEncoder().encode(text).length;
	return text + " ".repeat((PADDING_BLOCK - (bytes % PADDING_BLOCK)) % PADDING_BLOCK);
}

/** An item with its fields in one fixed order, and only the fields a vault file knows. */
function writeItem(item: StoredEncryptedEntry): StoredEncryptedEntry {
	const times: EntryTimes = entryTimes(item);
	const written = { id: item.id } as StoredEncryptedEntry;
	for (const field of entryFields) written[field] = item[field];
	return { ...written, ...times };
}
