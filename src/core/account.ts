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
import { withIdentityKind } from "./identities.ts";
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
	protected decrypted: StoredEntry[] = [];
	protected damagedIds: number[] = [];
	private pendingFolders = new Set<string>();
	/** Called after the entries were replaced, such as after a change or a refresh. */
	onEntriesChanged: (() => void) | null = null;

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

	get entries(): readonly StoredEntry[] {
		return this.decrypted;
	}

	get damaged(): readonly number[] {
		return this.damagedIds;
	}

	get folders(): Folder[] {
		const counts = new Map<string, number>();
		for (const name of this.pendingFolders) counts.set(name, 0);
		for (const entry of this.decrypted) if (entry.folder) counts.set(entry.folder, (counts.get(entry.folder) ?? 0) + 1);

		return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
	}

	encryptedEntries(): readonly StoredEncryptedEntry[] {
		return this.stored;
	}

	lock(): void {
		this.decrypted = [];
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
		this.damagedIds = vault.damaged;
		for (const entry of this.decrypted) this.pendingFolders.delete(entry.folder);
		this.onEntriesChanged?.();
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
	abstract update(id: number, entry: Entry): Promise<void>;
	abstract remove(id: number): Promise<void>;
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
