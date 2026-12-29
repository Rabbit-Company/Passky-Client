import { ErrorCode, type Entry, type EntryTimes, type KdfParameters, type StoredEncryptedEntry } from "@rabbit-company/passky-api";

import { Account, AccountError, type AccountProfile, type Capabilities, type EntryChange, type SecurityKeyInfo, type TotpSetup } from "./account.ts";
import type { ExportFile } from "./exporters.ts";
import type { KdfPins } from "./kdf-pins.ts";
import { SnapshotError, type LocalSnapshot } from "./snapshot.ts";
import { LOCAL_SERVER, VAULT_FILE_ENDING, VaultFilesError, freeVaultName, validVaultName, vaultName, type VaultFiles } from "./vault-files.ts";
import {
	SYNC_SETTING,
	fileNameOf,
	isFolder,
	readFolderPlace,
	readStorageSettings,
	readSyncNote,
	s3Opener,
	validPlace,
	vaultNameOf,
	writeStorageSettings,
	writeSyncNote,
	type FolderSettings,
	type StorageOpener,
	type StorageSettings,
	type SyncPlace,
} from "./vault-storage.ts";
import { STORAGE_CHECK_EVERY } from "./poll.ts";
import { VaultFile, VaultFileError } from "../vault-file/index.ts";
import { S3Error, SyncError, syncVault, type SyncState } from "../vault-sync/index.ts";

const editableFields = ["website", "username", "password", "message", "folder", "favorite", "otp", "kind", "data"] as const satisfies readonly (keyof Entry)[];

/** A local vault has no plan and no limit, and nothing to sign in to with a second factor. */
const profile = (): AccountProfile => ({ totp: false, yubiKeys: [], securityKeys: 0, backupCodes: null, maxPasswords: null, premiumExpires: null });

/** An earlier copy of a local vault that the device kept, and that the vault can go back to. */
export interface VaultVersion {
	/** Names the copy on this device. */
	time: number;
	/** When the vault was saved as this copy has it, in milliseconds since 1970. */
	savedAt: number;
	/** How many items it holds, with the ones in Recently deleted. */
	items: number;
}

/** How often a save starts over when something else saved the file in between. */
const SAVE_ATTEMPTS = 3;

/** What the sync of a local vault with its storage is doing. */
export type SyncStatus =
	/** The vault is not synced anywhere. */
	| { state: "off" }
	/** It is set up and has not run since the vault was unlocked. */
	| { state: "waiting" }
	| { state: "syncing" }
	/** The last sync went through at `at`, in milliseconds since 1970. `pulled` says whether the vault took something in. */
	| { state: "synced"; at: number; pulled: boolean }
	/** The last sync failed with `error`. The vault on this device is untouched by it. */
	| { state: "failed"; error: unknown };

const noServer = (): AccountError => new AccountError(ErrorCode.UNSUPPORTED_SERVER);
const wrongPassword = (reason: unknown): boolean => reason instanceof VaultFileError && reason.reason === "wrong-password";

function encodeKey(key: Uint8Array): string {
	return btoa(String.fromCharCode(...key));
}

function decodeKey(value: unknown): Uint8Array | null {
	const encoded = (value as { vaultKey?: unknown } | null)?.vaultKey;
	if (typeof encoded !== "string" || encoded.length > 128) return null;
	try {
		return Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
	} catch {
		return null;
	}
}

/**
 * A vault that lives in a file on this device and needs no server. The whole file is encrypted with the master
 * password (src/vault-file), and every change is saved to it at once.
 */
export class LocalAccount extends Account {
	readonly capabilities: Capabilities = {
		entryFields: true,
		itemTypes: true,
		confirmsWithPassword: true,
		confirmsTotpSetup: false,
		securityKeys: false,
		backupCodes: false,
		yubiKeyRemoval: "password",
		secondFactorForPasswordChange: false,
	};
	/** Opens the storage a vault is synced to. The app may set one that sends the requests another way. */
	static storage: StorageOpener = s3Opener();
	/** How long a sync waits after a change or after unlocking, in milliseconds, so that changes made together are one upload. */
	static syncDelay = 2000;
	/** When this copy of Passky last synced each vault, by the ID of the vault. */
	private static readonly lastSynced = new Map<string, number>();

	private static syncedLately(vaultId: string): boolean {
		return Date.now() - (LocalAccount.lastSynced.get(vaultId) ?? 0) < STORAGE_CHECK_EVERY;
	}

	/** Runs the changes one after another, so two of them never save over each other. */
	private queue: Promise<unknown> = Promise.resolve();
	private syncTimer: ReturnType<typeof setTimeout> | null = null;
	private syncState: SyncStatus = { state: "off" };
	private readonly syncListeners = new Set<() => void>();

	private constructor(
		private readonly files: VaultFiles,
		name: string,
		/** Names this vault on every device that has a copy of it. */
		readonly vaultId: string,
		/** The file as this device last read or wrote it. */
		private saved: string,
		/** The version of that file, or null when the file is gone and the next save makes it again. */
		private version: string | null,
		private vault: VaultFile | null,
	) {
		super(LOCAL_SERVER, name, profile());
	}

	/** Makes a new, empty vault that `password` opens. Throws `exists` when a vault has this name. */
	static async create(files: VaultFiles, name: string, password: string, costs?: Omit<KdfParameters, "salt">): Promise<LocalAccount> {
		const title = vaultName(name);
		if (!validVaultName(title)) throw new VaultFilesError("invalid-name");

		const vault = await VaultFile.create(password, costs ? { costs } : {});
		try {
			const text = await LocalAccount.sealed(vault);
			const version = await files.write(title, text, null);
			return await LocalAccount.opened(files, title, text, version, vault);
		} catch (caught) {
			vault.lock();
			throw caught;
		}
	}

	/** Opens a vault of this device with its master password. Throws `wrong-password` when it is not the one. */
	static async open(files: VaultFiles, name: string, password: string): Promise<LocalAccount> {
		const title = vaultName(name);
		if (!validVaultName(title)) throw new VaultFilesError("invalid-name");

		const file = await files.read(title);
		if (!file) throw new VaultFilesError("missing");
		return LocalAccount.opened(files, title, file.text, file.version, await VaultFile.open(file.text, password));
	}

	/**
	 * Takes in a vault file from elsewhere, such as one made on another computer. It is opened with its master
	 * password first, so a file that does not open is never kept. A name that is taken gets a number.
	 */
	static async adopt(files: VaultFiles, name: string, text: string, password: string): Promise<LocalAccount> {
		const vault = await VaultFile.open(text, password);
		try {
			const title = freeVaultName(name, await files.list());
			const version = await files.write(title, text, null);
			return await LocalAccount.opened(files, title, text, version, vault);
		} catch (caught) {
			vault.lock();
			throw caught;
		}
	}

	/**
	 * Gets a vault from the storage it is synced to, for a device that has no copy of it yet. The copy is opened with
	 * its master password before anything is kept. A name that is taken gets a number.
	 */
	/**
	 * Creates a vault that syncs with a storage from its first moment, for a device that may lose what it keeps, as a
	 * browser may. Nothing stays on the device when the storage does not take the vault.
	 */
	static async createSynced(
		files: VaultFiles,
		name: string,
		password: string,
		settings: StorageSettings,
		costs?: Omit<KdfParameters, "salt">,
	): Promise<LocalAccount> {
		if (!validPlace(settings)) throw new S3Error("invalid-settings");
		const account = await LocalAccount.create(files, name, password, costs);
		try {
			await account.startSync(settings, password);
			return account;
		} catch (caught) {
			account.lock();
			await files.remove(account.username).catch(() => undefined);
			throw caught;
		}
	}

	static async download(
		files: VaultFiles,
		settings: SyncPlace,
		password: string,
		name = vaultNameOf(isFolder(settings) ? fileNameOf(settings.path) : settings.object),
	): Promise<LocalAccount> {
		if (!validPlace(settings)) throw new S3Error("invalid-settings");
		const storage = LocalAccount.storage(settings);
		await storage.check();

		const found = await storage.read();
		if (found === null || found === "unchanged") throw new VaultFilesError("missing");
		const vault = await VaultFile.open(found.text, password);
		let account: LocalAccount;
		try {
			const title = freeVaultName(name, await files.list());
			const version = await files.write(title, found.text, null);
			const note = files.writeSync(title, writeSyncNote(vault.id, settings, { base: found.text, tag: found.tag }));
			// Only the note says which folder it is. Without it the vault would be a copy that syncs with nothing.
			await (isFolder(settings) ? note.catch((caught) => files.remove(title).then(() => Promise.reject(caught))) : note.catch(() => undefined));
			account = await LocalAccount.opened(files, title, found.text, version, vault);
		} catch (caught) {
			vault.lock();
			throw caught;
		}

		// A vault that names another place, or none, is told where this device found it. A folder is this device's own.
		if (!isFolder(settings) && writeStorageSettings(settings) !== account.open().setting(SYNC_SETTING))
			await account.change((opened) => void opened.setSetting(SYNC_SETTING, writeStorageSettings(settings)));
		return account;
	}

	static async restore(snapshot: LocalSnapshot, files: VaultFiles | null): Promise<LocalAccount> {
		if (!files || typeof snapshot.name !== "string" || !validVaultName(snapshot.name) || typeof snapshot.id !== "string") throw new SnapshotError();

		const file = await files.read(snapshot.name);
		// A file that is gone, or another vault under the same name, is not what this device was signed in to.
		if (!file || VaultFile.idOf(file.text) !== snapshot.id) throw new SnapshotError();

		const account = new LocalAccount(files, snapshot.name, snapshot.id, file.text, file.version, null);
		const key = decodeKey(snapshot.keys);
		if (key) {
			try {
				// A saved session is opened again and again, by every window and by the background of the extension. The
				// storage is not asked each time.
				await account.use(await VaultFile.openWithKey(file.text, key), !LocalAccount.syncedLately(snapshot.id));
			} catch (caught) {
				// A key from before the master password changed. The vault stays locked and asks for the password.
				if (!wrongPassword(caught)) throw caught;
			} finally {
				key.fill(0);
			}
		}
		return account;
	}

	private static async opened(files: VaultFiles, name: string, text: string, version: string, vault: VaultFile): Promise<LocalAccount> {
		const account = new LocalAccount(files, name, vault.id, text, version, null);
		await account.use(vault);
		return account;
	}

	/** The text of the file for `vault`, read back once before anything is written, so a file that would not open is never saved. */
	private static async sealed(vault: VaultFile): Promise<string> {
		const text = await vault.seal();
		const key = vault.exportKey();
		try {
			const check = await VaultFile.openWithKey(text, key);
			const matches = check.id === vault.id && check.revision === vault.revision && check.items.length === vault.items.length;
			check.lock();
			if (!matches) throw new VaultFileError("damaged");
		} finally {
			key.fill(0);
		}
		return text;
	}

	override get local(): boolean {
		return true;
	}

	get locked(): boolean {
		return this.vault === null;
	}

	get usesLegacySecurity(): boolean {
		return false;
	}

	/**
	 * A copy of the vault file as it is saved, to keep somewhere else. It stays encrypted with the master password
	 * and opens on any device with "Open a vault file".
	 */
	override backupFile(): ExportFile {
		return { name: `${this.username}${VAULT_FILE_ENDING}`, type: "application/json", content: this.saved };
	}

	snapshot(): LocalSnapshot {
		let keys: LocalSnapshot["keys"] = null;
		if (this.vault) {
			const key = this.vault.exportKey();
			keys = { vaultKey: encodeKey(key) };
			key.fill(0);
		}
		return {
			kind: "local",
			name: this.username,
			id: this.vaultId,
			keys,
			...(this.version === null ? {} : { version: this.version }),
			...(this.files.inbox ? { file: this.saved } : {}),
		};
	}

	override lock(): void {
		super.lock();
		if (this.syncTimer !== null) clearTimeout(this.syncTimer);
		this.syncTimer = null;
		this.syncState = { state: "off" };
		this.vault?.lock();
		this.vault = null;
		this.stored = [];
	}

	/** The folder this device syncs the vault through. Each device has its own, so it is not kept in the vault. */
	private folder: FolderSettings | null = null;

	/**
	 * The S3 storage the vault names for all its devices, or null when it names none or is locked. The secret key
	 * is part of it. Where this device syncs to is {@link syncPlace}.
	 */
	get storageSettings(): StorageSettings | null {
		return this.vault ? readStorageSettings(this.vault.setting(SYNC_SETTING)) : null;
	}

	/**
	 * Where this device syncs the vault to, or null when it syncs it nowhere or the vault is locked. A folder that
	 * this device was given comes before the storage the vault names, which is for every device.
	 */
	get syncPlace(): SyncPlace | null {
		return this.vault ? (this.folder ?? this.storageSettings) : null;
	}

	/** Where this copy of Passky syncs the vault to. Inside AutoFill that is nowhere, whatever the vault says. */
	private get place(): SyncPlace | null {
		return this.files.offline ? null : this.syncPlace;
	}

	get syncStatus(): SyncStatus {
		if (!this.place) return { state: "off" };
		return this.syncState.state === "off" ? { state: "waiting" } : this.syncState;
	}

	/** Calls `listener` whenever {@link syncStatus} changed. Returns what stops that. */
	watchSync(listener: () => void): () => void {
		this.syncListeners.add(listener);
		return () => void this.syncListeners.delete(listener);
	}

	/**
	 * Starts syncing the vault with a storage. The storage is checked first, and what it already holds of this vault
	 * is merged with the vault here. Nothing is kept when any of that fails.
	 */
	async startSync(settings: SyncPlace, masterPassword: string): Promise<void> {
		if (!validPlace(settings)) throw new S3Error("invalid-settings");
		await this.confirm(masterPassword);

		const storage = LocalAccount.storage(settings);
		await storage.check();
		await this.synced(async (vault, key) => {
			this.name(vault, settings);
			const outcome = await syncVault(vault, storage, null);
			await this.save(vault, key);
			await this.keep(settings, outcome.state);
			return outcome.pulled;
		});
	}

	/**
	 * Stops syncing on this device. The copy in the storage stays as it is, and the other devices keep syncing with
	 * it.
	 */
	async stopSync(): Promise<void> {
		// What a browser keeps can be gone tomorrow. The copy in the storage is the one that lasts.
		if (this.files.needsStorage) throw new VaultFilesError("failed", "A vault that is kept in a browser always syncs");
		await this.change((vault) => void vault.setSetting(SYNC_SETTING, null));
		await this.files.writeSync(this.username, null);
		this.folder = null;
		this.syncedAt = null;
		this.report({ state: "off" });
	}

	/**
	 * Syncs with the storage now, and returns whether the vault took something in. Does nothing for a vault that is
	 * locked or synced nowhere.
	 */
	async sync(): Promise<boolean> {
		if (this.syncTimer !== null) clearTimeout(this.syncTimer);
		this.syncTimer = null;
		if (!this.place) return false;

		return this.synced(async (vault, key) => {
			const settings = this.folder ?? readStorageSettings(vault.setting(SYNC_SETTING));
			if (!settings) return false;
			// What another window saved goes to the storage with the rest.
			const outside = await this.takeIn(vault, key);
			if (outside.ahead) await this.save(vault, key);

			const outcome = await syncVault(vault, LocalAccount.storage(settings), await this.known(settings));
			if (outcome.pulled) await this.save(vault, key);
			await this.note(settings, outcome.state);
			return outcome.pulled || outside.changed;
		});
	}

	/** Syncs as {@link sync} does, and keeps a failure for {@link syncStatus} instead of throwing it. */
	async syncQuietly(): Promise<boolean> {
		return this.sync().catch(() => false);
	}

	/**
	 * Moves this device on to the master password the vault got on another device, with what the storage holds, and
	 * syncs. Returns false when `password` does not open the copy in the storage.
	 *
	 * Only a master password that came after the one of this device is taken over. A copy from before a password
	 * change, or one written by someone who knows an old password, is refused with the reason `older-copy`.
	 */
	async takeOverPassword(password: string, settings: SyncPlace | null = this.syncPlace): Promise<boolean> {
		if (!settings || !validPlace(settings)) throw new S3Error("invalid-settings");
		const storage = LocalAccount.storage(settings);

		// A password that does not open the copy leaves everything as it was, also what the last sync said.
		const found = await storage.read();
		let theirs: VaultFile | null = null;
		if (found !== null && found !== "unchanged") {
			try {
				theirs = await VaultFile.open(found.text, password);
			} catch (caught) {
				if (wrongPassword(caught)) return false;
				if (!(caught instanceof VaultFileError)) throw caught;
			}
		}

		try {
			await this.synced(async (vault, key) => {
				if (found !== null && found !== "unchanged") {
					if (!theirs) throw new SyncError("not-a-vault", found);
					if (theirs.id !== vault.id) throw new SyncError("different-vault", found);
					const relation = vault.keyRelation(theirs);
					if (relation === "older" || relation === "unrelated") throw new SyncError("older-copy", found);
					await vault.adoptKeys(theirs);
				}

				this.name(vault, settings);
				// What this device noted last was encrypted with the old key, so the two meet as copies that never met.
				const outcome = await syncVault(vault, storage, null);
				await this.save(vault, key, { forgetBackups: true });
				await this.keep(settings, outcome.state);
				return true;
			});
			return true;
		} finally {
			theirs?.lock();
		}
	}

	/**
	 * Puts the vault of this device in the place of the copy in the storage, whatever that copy holds. For a copy
	 * that this device can not take in, such as one from before a new master password.
	 */
	async replaceStoredCopy(masterPassword: string, settings: SyncPlace | null = this.syncPlace): Promise<void> {
		if (!settings || !validPlace(settings)) throw new S3Error("invalid-settings");
		await this.confirm(masterPassword);
		const storage = LocalAccount.storage(settings);

		await this.synced(async (vault, key) => {
			const found = await storage.read();
			this.name(vault, settings);
			const text = await LocalAccount.sealed(vault);
			const tag = await storage.write(text, found === null || found === "unchanged" ? null : found.tag);
			await this.save(vault, key);
			await this.keep(settings, { base: text, tag });
			return false;
		});
	}

	async unlock(password: string): Promise<boolean> {
		return this.exclusive(async () => {
			await this.load();
			try {
				await this.use(await VaultFile.open(this.saved, password));
				return true;
			} catch (caught) {
				if (wrongPassword(caught)) return false;
				throw caught;
			}
		});
	}

	async unlockWith(keys: unknown): Promise<boolean> {
		const key = decodeKey(keys);
		if (!key) return false;

		return this.exclusive(async () => {
			try {
				await this.load();
				await this.use(await VaultFile.openWithKey(this.saved, key));
				return true;
			} catch (caught) {
				if (wrongPassword(caught)) return false;
				throw caught;
			} finally {
				key.fill(0);
			}
		});
	}

	async verifyMasterPassword(password: string): Promise<boolean> {
		if (this.vault) return this.vault.verifyPassword(password);
		try {
			(await VaultFile.open(this.saved, password)).lock();
			return true;
		} catch (caught) {
			if (wrongPassword(caught)) return false;
			throw caught;
		}
	}

	/**
	 * Reads the file again and takes in what another window or program saved there, and what AutoFill left for the
	 * app. Returns whether the vault changed by it. The storage is not asked.
	 */
	async catchUp(): Promise<boolean> {
		return this.exclusive(async () => {
			if (!this.vault) return this.load().then(() => false);

			const vault = this.vault;
			const key = vault.exportKey();
			let changed = false;
			try {
				const outside = await this.takeIn(vault, key);
				if (outside.ahead) await this.save(vault, key);
				changed = outside.changed;
			} catch (caught) {
				// The file opens with another key now: the master password was changed elsewhere.
				if (wrongPassword(caught)) throw new AccountError(ErrorCode.INVALID_TOKEN);
				throw caught;
			} finally {
				key.fill(0);
			}
			if (await this.takeInbox(vault)) changed = true;
			if (this.vault) await this.show([...this.vault.items]);
			return changed;
		});
	}

	/** Like {@link refresh}, but the storage is only asked when this copy of Passky did not sync the vault in the last minute. */
	override async refreshIfChanged(): Promise<boolean> {
		const changed = await this.catchUp();
		if (LocalAccount.syncedLately(this.vaultId)) return changed;
		return (await this.syncQuietly()) || changed;
	}

	/** Brings the vault up to date with its file, with what AutoFill left for it and with the storage it syncs with. */
	async refresh(): Promise<void> {
		await this.catchUp();
		// A storage that can not be reached does not make the vault of this device any less current.
		await this.syncQuietly();
	}

	async add(entry: Entry): Promise<void> {
		await this.change((vault) => vault.add(entry));
	}

	protected async write(id: number, entry: Entry): Promise<void> {
		const current = this.find(id);
		const changes: Partial<Entry> = {};
		for (const field of editableFields) if (entry[field] !== current[field]) Object.assign(changes, { [field]: entry[field] });
		if (Object.keys(changes).length === 0) return;

		await this.change((vault) => vault.update(id, changes));
	}

	protected async changeEntries(changes: EntryChange[]): Promise<void> {
		await this.change(async (vault) => {
			for (const { id, ...fields } of changes) await vault.update(id, fields);
		});
	}

	protected async removeRow(id: number): Promise<void> {
		await this.change((vault) => vault.remove([id]));
	}

	/** Removes the items for good with one save of the file. */
	override async removeMany(ids: readonly number[]): Promise<void> {
		if (ids.length > 0) await this.change((vault) => vault.remove(ids));
	}

	async removeAll(masterPassword: string): Promise<void> {
		await this.confirm(masterPassword);
		await this.change((vault) => vault.remove(vault.items.map((item) => item.id)));
	}

	async import(entries: (Entry & EntryTimes)[]): Promise<{ imported: number; failed: number }> {
		return this.change(async (vault) => {
			let imported = 0;
			let failed = 0;
			for (const { createdAt, updatedAt, passwordChangedAt, ...entry } of entries) {
				try {
					await vault.add(entry, { createdAt, updatedAt, passwordChangedAt });
					imported++;
				} catch (caught) {
					// A full or locked vault stops the import. An item that does not fit the rules is counted and left out.
					if (caught instanceof VaultFileError) throw caught;
					failed++;
				}
			}
			return { imported, failed };
		});
	}

	/**
	 * The earlier copies of this vault that the device kept, the newest first. A copy that does not open with the
	 * key of the vault is left out, as it is nothing to go back to.
	 */
	async versions(): Promise<VaultVersion[]> {
		const vault = this.open();
		const key = vault.exportKey();
		try {
			const versions: VaultVersion[] = [];
			for (const time of await this.files.backups(this.username)) {
				const text = await this.files.readBackup(this.username, time);
				const copy = text === null ? null : await VaultFile.openWithKey(text, key).catch(() => null);
				if (copy?.id === this.vaultId) versions.push({ time, savedAt: Date.parse(copy.savedAt), items: copy.items.length });
				copy?.lock();
			}
			return versions;
		} finally {
			key.fill(0);
		}
	}

	/**
	 * Makes the vault what it was in an earlier copy from {@link versions}. The vault as it is now is put aside as
	 * an earlier copy by the save, so going back can be undone.
	 */
	async restoreVersion(time: number, masterPassword: string): Promise<void> {
		await this.confirm(masterPassword);
		const text = await this.files.readBackup(this.username, time);
		if (text === null) throw new VaultFilesError("missing");

		await this.change(async (vault) => {
			const key = vault.exportKey();
			try {
				const earlier = await VaultFile.openWithKey(text, key);
				try {
					vault.restore(earlier);
				} finally {
					earlier.lock();
				}
			} finally {
				key.fill(0);
			}
		});
	}

	/**
	 * Gives the vault a new master password and locks it. Every item is encrypted again with a new key, and the
	 * earlier copies of the file are removed, because the old password still opens them.
	 */
	async changeMasterPassword(
		currentPassword: string,
		newPassword: string,
		_otp: string,
		_pins: KdfPins,
		parameters?: Omit<KdfParameters, "salt">,
	): Promise<void> {
		await this.confirm(currentPassword);
		// What AutoFill left for the app was written with the password that is about to stop working.
		await this.exclusive(async () => (this.vault ? this.takeInbox(this.vault) : false));
		const settings = this.syncPlace;
		if (!settings) {
			await this.change((vault) => vault.changePassword(newPassword, parameters), { forgetBackups: true });
			return this.signOut();
		}

		// The other devices have to get the new password, and nothing of theirs may be lost by it. So the vault takes
		// in what the storage has first, and the storage gets the copy with the new password before this device keeps
		// it. When the storage can not be reached, or another device writes in between, the password stays as it was.
		const storage = LocalAccount.storage(settings);
		await this.synced(async (vault, key) => {
			if ((await this.takeIn(vault, key)).ahead) await this.save(vault, key);
			const before = await syncVault(vault, storage, await this.known(settings));
			await vault.changePassword(newPassword, parameters);
			const text = await LocalAccount.sealed(vault);
			const tag = await storage.write(text, before.state.tag);
			await this.save(vault, key, { forgetBackups: true });
			await this.note(settings, { base: text, tag });
			return false;
		});
		await this.signOut();
	}

	/**
	 * Deletes the vault file and the earlier copies of it from this device. A copy in a storage stays there, unless
	 * `also.storedCopy` asks for it to go too. That one is deleted first, and when it can not be, nothing is.
	 */
	async deleteAccount(_pins: KdfPins, masterPassword: string, also: { storedCopy?: boolean } = {}): Promise<void> {
		await this.confirm(masterPassword);
		const place = this.place;
		if (also.storedCopy && place) await LocalAccount.storage(place).remove();
		await this.exclusive(async () => {
			await this.files.remove(this.username);
			// A copy that AutoFill left for the app goes with the vault.
			const waiting = await this.files.inbox?.read(this.vaultId).catch(() => null);
			if (typeof waiting === "string") await this.files.inbox?.done(this.vaultId, waiting).catch(() => undefined);
		});
		this.lock();
	}

	async signOut(): Promise<void> {
		this.lock();
	}

	protected decryptRows(rows: StoredEncryptedEntry[]) {
		return this.open().decrypt(rows);
	}

	async startTotp(): Promise<TotpSetup> {
		throw noServer();
	}

	async confirmTotp(_code: string): Promise<string[] | null> {
		throw noServer();
	}

	async disableTotp(_masterPassword: string): Promise<void> {
		throw noServer();
	}

	async addYubiKey(_otp: string): Promise<string[] | null> {
		throw noServer();
	}

	async removeYubiKey(_id: string, _proof: string): Promise<void> {
		throw noServer();
	}

	async replaceBackupCodes(_masterPassword: string): Promise<string[]> {
		throw noServer();
	}

	async securityKeys(): Promise<SecurityKeyInfo[]> {
		return [];
	}

	async addSecurityKey(_name: string): Promise<string[] | null> {
		throw noServer();
	}

	async renameSecurityKey(_id: string, _name: string): Promise<void> {
		throw noServer();
	}

	async removeSecurityKey(_id: string, _masterPassword: string): Promise<void> {
		throw noServer();
	}

	async redeemLicense(_license: string): Promise<void> {
		throw noServer();
	}

	private open(): VaultFile {
		if (!this.vault) throw new VaultFileError("locked");
		return this.vault;
	}

	private async use(vault: VaultFile, sync = true): Promise<void> {
		if (vault.id !== this.vaultId) {
			vault.lock();
			throw new VaultFileError("different-vault");
		}
		if (this.vault !== vault) this.vault?.lock();
		this.vault = vault;
		this.folder = readFolderPlace(await this.files.readSync(this.username).catch(() => null), this.vaultId);
		await this.takeInbox(vault);
		// `syncedAt` stays unset until the vault synced with a storage: without one there is nothing it could be behind.
		if (this.vault) await this.show([...this.vault.items]);
		if (sync) this.syncSoon();
	}

	/**
	 * Takes in the copy of the vault that AutoFill changed, where AutoFill can not write the vault file itself. The
	 * two never met, so the later change of every item wins. Returns whether the vault changed. A copy that this
	 * vault can not read, such as one from before a new master password, is dropped.
	 */
	private async takeInbox(vault: VaultFile): Promise<boolean> {
		const inbox = this.files.inbox;
		if (!inbox) return false;
		const text = await inbox.read(this.vaultId).catch(() => null);
		if (text === null) return false;
		const taken = () => inbox.done(this.vaultId, text).catch(() => undefined);
		if (text === this.saved) return taken().then(() => false);

		const key = vault.exportKey();
		try {
			const copy = await VaultFile.openWithKey(text, key).catch(() => null);
			if (copy?.id !== vault.id) {
				copy?.lock();
				await taken();
				return false;
			}
			try {
				const report = vault.merge(copy);
				if (report.changed) await this.save(vault, key);
				await taken();
				return report.changed;
			} catch {
				// What could not be saved is not shown either. The copy stays where it is for the next time.
				const before = this.vault === vault ? await VaultFile.openWithKey(this.saved, key).catch(() => null) : null;
				if (before) {
					vault.lock();
					this.vault = before;
				}
				return false;
			} finally {
				copy.lock();
			}
		} finally {
			key.fill(0);
		}
	}

	private async confirm(masterPassword: string): Promise<void> {
		if (!(await this.open().verifyPassword(masterPassword))) throw new AccountError(ErrorCode.PASSWORD_INCORRECT);
	}

	private exclusive<T>(work: () => Promise<T>): Promise<T> {
		const result = this.queue.then(work, work);
		this.queue = result.catch(() => undefined);
		return result;
	}

	/** Reads the file as it is now. A file that is gone leaves the copy in memory, and the next save writes it again. */
	private async load(): Promise<void> {
		const file = await this.files.read(this.username);
		if (!file) return void (this.version = null);
		if (VaultFile.idOf(file.text) !== this.vaultId) throw new VaultFileError("different-vault");

		this.saved = file.text;
		this.version = file.version;
	}

	/**
	 * Changes the vault and saves it. When the change or the save fails, the vault goes back to what the file holds,
	 * so the app never shows something that is not saved.
	 */
	private async change<T>(work: (vault: VaultFile) => T | Promise<T>, options: { forgetBackups?: boolean } = {}): Promise<T> {
		const result = await this.attempt(async (vault, key) => {
			const result = await work(vault);
			await this.save(vault, key, options);
			return result;
		});
		this.syncSoon();
		return result;
	}

	/**
	 * Runs `work` on the vault when its turn comes. `key` is the vault key the file was last saved with. When the work
	 * fails, the vault in memory goes back to what the file holds.
	 */
	private attempt<T>(work: (vault: VaultFile, key: Uint8Array) => Promise<T>): Promise<T> {
		return this.exclusive(async () => {
			const vault = this.open();
			const key = vault.exportKey();
			try {
				return await work(vault, key);
			} catch (caught) {
				// A vault that was locked meanwhile has nothing to put back.
				if (this.vault === vault) {
					const before = await VaultFile.openWithKey(this.saved, key).catch(() => null);
					if (before) {
						vault.lock();
						this.vault = before;
					}
				}
				throw caught;
			} finally {
				key.fill(0);
				if (this.vault) await this.show([...this.vault.items]);
			}
		});
	}

	/**
	 * Runs work that talks to the storage, and keeps for {@link syncStatus} how it went. The work returns whether the
	 * vault took something in, or false when it did not get as far as syncing.
	 */
	private async synced(work: (vault: VaultFile, key: Uint8Array) => Promise<boolean>): Promise<boolean> {
		try {
			const pulled = await this.attempt((vault, key) => {
				this.report({ state: "syncing" });
				return work(vault, key);
			});
			if (this.syncPlace) {
				this.markSynced();
				this.report({ state: "synced", at: this.syncedAt!, pulled });
			} else this.report({ state: "off" });
			return pulled;
		} catch (caught) {
			this.report(this.locked ? { state: "off" } : { state: "failed", error: caught });
			throw caught;
		}
	}

	private report(status: SyncStatus): void {
		this.syncState = status;
		if (status.state === "synced") LocalAccount.lastSynced.set(this.vaultId, Date.now());
		for (const listener of this.syncListeners) listener();
	}

	/** Syncs after `delay` milliseconds, unless a sync is waiting already. */
	private syncSoon(delay = LocalAccount.syncDelay): void {
		if (this.syncTimer !== null || !this.place) return;
		this.syncTimer = setTimeout(() => {
			this.syncTimer = null;
			void this.syncQuietly();
		}, delay);
	}

	/** What this device and the storage last agreed on, or null before the first sync with this place. */
	private async known(settings: SyncPlace): Promise<SyncState | null> {
		return readSyncNote(await this.files.readSync(this.username).catch(() => null), this.vaultId, settings);
	}

	private async note(settings: SyncPlace, state: SyncState): Promise<void> {
		// Without the note the next sync still ends right. It only reads the whole copy once more.
		await this.files.writeSync(this.username, writeSyncNote(this.vaultId, settings, state)).catch(() => undefined);
	}

	/** Writes into the vault where it syncs to, when that is the same for every device. A folder is not. */
	private name(vault: VaultFile, place: SyncPlace): void {
		if (!isFolder(place)) vault.setSetting(SYNC_SETTING, writeStorageSettings(place));
	}

	/**
	 * Keeps the place this device was just told to sync with, and what the two agreed on. For a folder the note is
	 * the only thing that names it, so it has to be written. The same goes for the note that takes a folder's place.
	 */
	private async keep(place: SyncPlace, state: SyncState): Promise<void> {
		if (!isFolder(place) && !this.folder) return this.note(place, state);
		await this.files.writeSync(this.username, writeSyncNote(this.vaultId, place, state));
		this.folder = isFolder(place) ? place : null;
	}

	/**
	 * Writes the vault to its file. When something else saved the file since this device read it, its changes are
	 * taken in first and the save starts over, so neither side loses what it changed.
	 */
	private async save(vault: VaultFile, key: Uint8Array, options: { forgetBackups?: boolean } = {}): Promise<void> {
		for (let attempt = 1; ; attempt++) {
			const text = await LocalAccount.sealed(vault);
			try {
				this.version = await this.files.write(this.username, text, this.version, options);
				this.saved = text;
				return;
			} catch (caught) {
				if (!(caught instanceof VaultFilesError) || caught.reason !== "changed" || attempt >= SAVE_ATTEMPTS) throw caught;
				await this.takeIn(vault, key);
			}
		}
	}

	/**
	 * Takes in the file as it is on the device when it is not the one this device last saw. `key` is the vault key the
	 * file was last saved with. `ahead` says whether the vault in memory then holds something the file does not, and
	 * `changed` whether it took something in.
	 */
	private async takeIn(vault: VaultFile, key: Uint8Array): Promise<{ ahead: boolean; changed: boolean }> {
		const file = await this.files.read(this.username);
		if (!file) {
			const gone = this.version !== null;
			this.version = null;
			return { ahead: gone, changed: false };
		}
		if (file.version === this.version) return { ahead: false, changed: false };

		const theirs = await VaultFile.openWithKey(file.text, key);
		const base = await VaultFile.openWithKey(this.saved, key).catch(() => null);
		try {
			const report = vault.merge(theirs, base);
			this.saved = file.text;
			this.version = file.version;
			return { ahead: report.ahead, changed: report.changed };
		} finally {
			theirs.lock();
			base?.lock();
		}
	}
}
