import {
	ErrorCode,
	PasskyApiError,
	PasskyError,
	Validate,
	type Entry,
	type EntryTimes,
	type KdfParameters,
	type SharingClient,
	type StoredEncryptedEntry,
	type StoredEntry,
} from "@rabbit-company/passky-api";
import type { AuthenticationResponseJSON, CreationOptionsJSON, RegistrationResponseJSON, RequestOptionsJSON } from "@rabbit-company/webauthn";

import type { KdfPins } from "./kdf-pins.ts";
import type { VaultAnchors } from "./vault-anchors.ts";
import type { KeyValueStore } from "../platform/storage.ts";
import type { AccountSnapshot } from "./snapshot.ts";
import type { ExportFile } from "./exporters.ts";
import { withIdentityKind } from "./identities.ts";
import { deletedAt, markDeleted, passwordHistory, rememberPassword, removedForGoodAt, unmarkDeleted, withPasswordHistory } from "./item-history.ts";
import { entryTitle, withLoginName } from "./login-name.ts";

export function sessionEnded(error: unknown): boolean {
	return (error instanceof PasskyApiError && error.status === 401) || (error instanceof AccountError && error.code === ErrorCode.INVALID_TOKEN);
}

/** The server revoked the session, from another device or after a master password change, so it must not be renewed. */
export { sessionRevoked } from "@rabbit-company/passky-api";

export class AccountError extends Error {
	constructor(readonly code: ErrorCode) {
		super(new PasskyError(code).message);
	}
}

export interface SecurityKeys {
	register(options: CreationOptionsJSON, server: string): Promise<RegistrationResponseJSON>;
	authenticate(options: RequestOptionsJSON, server: string): Promise<AuthenticationResponseJSON>;
}

export interface Folder {
	name: string;
	count: number;
}

export interface AccountProfile {
	totp: boolean;
	yubiKeys: string[];
	securityKeys: number;
	backupCodes: number | null;
	maxPasswords: number | null;
	premiumExpires: string | null;
}

export interface Capabilities {
	entryFields: boolean;
	itemTypes: boolean;
	confirmsWithPassword: boolean;
	confirmsTotpSetup: boolean;
	securityKeys: boolean;
	backupCodes: boolean;
	yubiKeyRemoval: "otp" | "password";
	secondFactorForPasswordChange: boolean;
}

export interface TotpSetup {
	secret: string;
	uri: string;
	backupCodes: string[] | null;
}

export interface SecurityKeyInfo {
	id: string;
	name: string;
	created: string;
	lastUsed: string | null;
}

export interface SignInChallenge {
	methods: {
		code: boolean;
		backupCode: boolean;
		securityKey: boolean;
		securityKeyHere: boolean;
	};
	code(otp: string): Promise<Account>;
	backupCode(code: string): Promise<Account>;
	securityKey(): Promise<Account>;
}

export type SignInResult = { account: Account; challenge: null } | { account: null; challenge: SignInChallenge };

export interface SignInOptions {
	pins: KdfPins;
	securityKeys: SecurityKeys | null;
	/** Remembers the newest vault index revision per account, so a rolled back vault is noticed. */
	anchors?: VaultAnchors;
	/** `false` asks the server to keep the session working when the device changes networks. */
	ipBound?: boolean;
}

/**
 * The vault on the server does not match the encrypted index this device trusts. Until the person decides, the device
 * keeps showing its own copy and allows only deletions.
 */
export interface VaultProblem {
	/** The server sent an older vault than this device saw before, for example after a backup was restored. */
	older: boolean;
	/** Items the index lists that the server did not send. */
	missing: number;
	/** Items the server sent that the index does not list, or changed ones. */
	unexpected: number;
	/** The index is missing or does not decrypt. */
	damaged: boolean;
	/** Items on this device that the server no longer has in the same form. */
	restorable: number;
}

export type EntryChange = { id: number } & Partial<Entry>;

export function sortEntries(entries: StoredEntry[]): StoredEntry[] {
	return entries.sort((a, b) => Number(b.favorite) - Number(a.favorite) || entryTitle(a).localeCompare(entryTitle(b), undefined, { sensitivity: "base" }));
}

export abstract class Account {
	protected stored: StoredEncryptedEntry[] = [];
	/** Every item, also the ones in Recently deleted. */
	protected decrypted: StoredEntry[] = [];
	private live: StoredEntry[] = [];
	private trash: StoredEntry[] = [];
	protected damagedIds: number[] = [];
	private pendingFolders = new Set<string>();
	/** Called after the entries were replaced, such as after a change or a refresh. */
	onEntriesChanged: (() => void) | null = null;
	/**
	 * How often each saved password was seen in data breaches, 0 when never, as far as checked
	 * (src/core/breach.ts). Kept in memory only, and forgotten when the vault locks.
	 */
	readonly breaches = new Map<string, number>();
	private readonly lockListeners = new Set<() => void>();
	/** When this device last knew it had the vault as the server has it, or null when it never did. */
	syncedAt: number | null = null;

	protected constructor(
		readonly server: string,
		readonly username: string,
		public profile: AccountProfile,
	) {}

	abstract readonly capabilities: Capabilities;
	abstract get locked(): boolean;
	abstract get usesLegacySecurity(): boolean;

	get supportsEntryFields(): boolean {
		return this.capabilities.entryFields;
	}

	get canUpgradeSecurity(): boolean {
		return this.usesLegacySecurity && this.capabilities.entryFields;
	}

	get supportsSharing(): boolean {
		return false;
	}

	/** Whether this is a local vault, which lives in a file on the device and has no server. */
	get local(): boolean {
		return false;
	}

	async sharing(_store: KeyValueStore): Promise<SharingClient | null> {
		return null;
	}

	async setUpSharing(_masterPassword: string, _store: KeyValueStore): Promise<SharingClient> {
		throw new AccountError(ErrorCode.UNSUPPORTED_SERVER);
	}

	async stopSharing(_masterPassword: string, _store: KeyValueStore): Promise<void> {
		throw new AccountError(ErrorCode.UNSUPPORTED_SERVER);
	}

	async rememberSharing(_store: KeyValueStore): Promise<void> {}

	/**
	 * Starts a new server session after the old one expired, with the keys of the unlocked vault. Returns `null` when
	 * that is enough, or the second factor the account asks for. Throws when the account can not renew its session.
	 */
	async renewSession(): Promise<SignInChallenge | null> {
		throw new AccountError(ErrorCode.INVALID_TOKEN);
	}

	/** Set when the vault on the server does not match its index. */
	get vaultProblem(): VaultProblem | null {
		return null;
	}

	/** Accepts the vault as the server has it now. Only after the person agreed. */
	async keepServerVault(): Promise<void> {}

	/** Accepts the vault on the server and saves the items this device has that the server lost or changed. */
	async restoreFromDevice(): Promise<void> {}

	/**
	 * The items in use. Items in Recently deleted are left out, so search, autofill, passkeys, the SSH agent and the
	 * security overview never offer them.
	 */
	get entries(): readonly StoredEntry[] {
		return this.live;
	}

	/** The items in Recently deleted, the most recently deleted first. */
	get deletedEntries(): readonly StoredEntry[] {
		return this.trash;
	}

	/** Every item the server keeps, also the ones in Recently deleted. Only these count toward the plan's limit. */
	get storedCount(): number {
		return this.decrypted.length;
	}

	get damaged(): readonly number[] {
		return this.damagedIds;
	}

	get folders(): Folder[] {
		const counts = new Map<string, number>();
		for (const name of this.pendingFolders) counts.set(name, 0);
		for (const entry of this.live) if (entry.folder) counts.set(entry.folder, (counts.get(entry.folder) ?? 0) + 1);

		return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
	}

	encryptedEntries(): readonly StoredEncryptedEntry[] {
		return this.stored;
	}

	/**
	 * The file a local vault is kept in, to save a copy of it somewhere else. It stays encrypted, and only the master
	 * password reads it. Null for an account on a server, which has no file of its own.
	 */
	backupFile(): ExportFile | null {
		return null;
	}

	/** Calls `listener` every time the vault locks. Returns how to stop listening. */
	onLock(listener: () => void): () => void {
		this.lockListeners.add(listener);
		return () => this.lockListeners.delete(listener);
	}

	lock(): void {
		for (const listener of [...this.lockListeners]) listener();
		this.breaches.clear();
		this.decrypted = [];
		this.live = [];
		this.trash = [];
		this.damagedIds = [];
	}

	createFolder(name: string): string {
		const folder = name.trim();
		if (!folder || !Validate.folder(folder)) throw new AccountError(ErrorCode.INVALID_FOLDER);

		this.pendingFolders.add(folder);

		return folder;
	}

	async setFavorite(id: number, favorite: boolean): Promise<void> {
		this.find(id);
		await this.changeEntries([{ id, favorite }]);
	}

	async moveToFolder(id: number, folder: string): Promise<void> {
		if (this.find(id).folder === folder) return;
		await this.changeEntries([{ id, folder }]);
	}

	/** Gives logins a name, keeping everything else their data holds. */
	async nameLogins(names: readonly { id: number; name: string }[]): Promise<void> {
		const changes = names.map(({ id, name }) => ({ id, data: withLoginName(this.find(id).data, name) }));
		if (changes.length > 0) await this.changeEntries(changes);
	}

	async renameFolder(from: string, to: string): Promise<void> {
		if (this.pendingFolders.delete(from) && to) this.pendingFolders.add(to);

		const ids = this.decrypted.filter((entry) => entry.folder === from).map((entry) => entry.id);
		if (ids.length > 0) await this.changeEntries(ids.map((id) => ({ id, folder: to })));
	}

	async readBackup(encrypted: Omit<StoredEncryptedEntry, "id">[]): Promise<{ entries: (Entry & EntryTimes)[]; failed: number }> {
		const vault = await this.decryptRows(encrypted.map((entry, index) => ({ ...entry, id: index + 1 })));

		return {
			entries: vault.entries.map(({ id: _, ...entry }) => withIdentityKind(entry)),
			failed: vault.damaged.length,
		};
	}

	upgradeSecurity(password: string, otp: string, pins: KdfPins, parameters?: Omit<KdfParameters, "salt">): Promise<void> {
		return this.changeMasterPassword(password, password, otp, pins, parameters);
	}

	/** Saves the changed item. A login whose password changes keeps the old one in its history. */
	async update(id: number, entry: Entry): Promise<void> {
		const current = this.find(id);
		if (!this.capabilities.entryFields || entry.kind !== "login" || current.kind !== "login") return this.write(id, entry);

		const data = rememberPassword(entry.data, passwordHistory(current.data), current.password, entry.password);
		await this.write(id, { ...entry, data });
	}

	/** Forgets the earlier passwords of a login. */
	async clearPasswordHistory(id: number): Promise<void> {
		const current = this.find(id);
		if (passwordHistory(current.data).length === 0) return;
		await this.changeEntries([{ id, data: withPasswordHistory(current.data, []) }]);
	}

	/**
	 * Whether deleting the item moves it to Recently deleted. It does not on servers without item data, while the vault
	 * on the server does not match this device, or for an item whose data has no room for the mark. Those are deleted for
	 * good at once.
	 */
	canMoveToDeleted(entry: Pick<Entry, "data">): boolean {
		return this.capabilities.entryFields && this.vaultProblem === null && markDeleted(entry.data) !== null;
	}

	/** Moves the item to Recently deleted. It still counts toward the plan's limit until it is removed for good. */
	async moveToDeleted(id: number, now = Date.now()): Promise<void> {
		const current = this.find(id);
		const data = this.canMoveToDeleted(current) ? markDeleted(current.data, now) : null;
		if (data === null) throw new AccountError(ErrorCode.UNSUPPORTED_SERVER);
		await this.changeEntries([{ id, data }]);
	}

	/** Takes the item out of Recently deleted, back to its folder. */
	async restoreDeleted(id: number): Promise<void> {
		const current = this.find(id);
		if (deletedAt(current.data) === null) return;
		await this.changeEntries([{ id, data: unmarkDeleted(current.data) }]);
	}

	/** Removes every item in Recently deleted for good. */
	async emptyDeleted(): Promise<void> {
		await this.removeMany(this.trash.map((entry) => entry.id));
	}

	/** Removes the items that waited in Recently deleted for long enough. Returns how many. */
	async removeExpired(now = Date.now()): Promise<number> {
		if (this.locked || this.vaultProblem) return 0;
		const due = this.trash.filter((entry) => now >= removedForGoodAt(deletedAt(entry.data)!)).map((entry) => entry.id);
		if (due.length > 0) await this.removeMany(due);
		return due.length;
	}

	/** Removes the item for good. */
	async remove(id: number): Promise<void> {
		await this.removeMany([id]);
	}

	/** Removes these items for good, then loads the vault once. */
	async removeMany(ids: readonly number[]): Promise<void> {
		if (ids.length === 0) return;
		try {
			for (const id of ids) await this.removeRow(id);
		} finally {
			await this.refresh();
		}
	}

	protected find(id: number): StoredEntry {
		const entry = this.decrypted.find((candidate) => candidate.id === id);
		if (!entry) throw new AccountError(ErrorCode.PASSWORD_NOT_OWNED);

		return entry;
	}

	protected async show(rows: StoredEncryptedEntry[]): Promise<void> {
		this.stored = rows;
		if (this.locked) return;

		const vault = await this.decryptRows(rows);
		this.decrypted = sortEntries(vault.entries.map(withIdentityKind));
		this.live = this.decrypted.filter((entry) => deletedAt(entry.data) === null);
		this.trash = this.decrypted
			.flatMap((entry) => {
				const at = deletedAt(entry.data);
				return at === null ? [] : [{ entry, at }];
			})
			.sort((a, b) => b.at - a.at)
			.map(({ entry }) => entry);
		this.damagedIds = vault.damaged;
		for (const entry of this.decrypted) this.pendingFolders.delete(entry.folder);
		this.onEntriesChanged?.();
	}

	/** Remembers that the vault on this device matches the server now. */
	protected markSynced(at = Date.now()): void {
		this.syncedAt = at;
	}

	/** Takes the sync time a saved copy of the vault had. */
	protected restoreSyncedAt(value: unknown): void {
		this.syncedAt = typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
	}

	protected abstract decryptRows(rows: StoredEncryptedEntry[]): Promise<{ entries: StoredEntry[]; damaged: number[] }>;
	protected abstract changeEntries(changes: EntryChange[]): Promise<void>;

	abstract unlock(password: string): Promise<boolean>;
	abstract unlockWith(keys: unknown): Promise<boolean>;
	abstract refresh(): Promise<void>;

	/** Loads the vault unless the server says that nothing changed. Returns whether it was loaded. */
	async refreshIfChanged(): Promise<boolean> {
		await this.refresh();
		return true;
	}

	abstract add(entry: Entry): Promise<void>;
	/** Saves the item as given and loads the vault. */
	protected abstract write(id: number, entry: Entry): Promise<void>;
	/** Deletes one item on the server, without loading the vault. */
	protected abstract removeRow(id: number): Promise<void>;
	abstract removeAll(masterPassword: string): Promise<void>;
	abstract import(entries: (Entry & EntryTimes)[]): Promise<{ imported: number; failed: number }>;

	abstract startTotp(): Promise<TotpSetup>;
	abstract confirmTotp(code: string): Promise<string[] | null>;
	abstract disableTotp(masterPassword: string): Promise<void>;
	abstract addYubiKey(otp: string): Promise<string[] | null>;
	abstract removeYubiKey(id: string, proof: string): Promise<void>;
	abstract replaceBackupCodes(masterPassword: string): Promise<string[]>;
	abstract securityKeys(): Promise<SecurityKeyInfo[]>;
	abstract addSecurityKey(name: string): Promise<string[] | null>;
	abstract renameSecurityKey(id: string, name: string): Promise<void>;
	abstract removeSecurityKey(id: string, masterPassword: string): Promise<void>;

	abstract redeemLicense(license: string): Promise<void>;
	abstract deleteAccount(pins: KdfPins, masterPassword: string): Promise<void>;
	abstract changeMasterPassword(
		currentPassword: string,
		newPassword: string,
		otp: string,
		pins: KdfPins,
		parameters?: Omit<KdfParameters, "salt">,
	): Promise<void>;
	abstract signOut(): Promise<void>;
	abstract verifyMasterPassword(password: string): Promise<boolean>;
	abstract snapshot(): AccountSnapshot;
}
