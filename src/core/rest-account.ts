import {
	ErrorCode,
	Passky,
	PasskyApiError,
	PasskySession as Session,
	createKdf,
	itemHash,
	vaultIsIntact,
	type AccountDetails,
	type Entry,
	type EntryTimes,
	type KdfParameters,
	type PasskySession,
	type SecondFactorChallenge,
	type SharingClient,
	type StoredEncryptedEntry,
} from "@rabbit-company/passky-api";

import {
	Account,
	AccountError,
	type AccountProfile,
	type Capabilities,
	type EntryChange,
	type SecurityKeyInfo,
	type SecurityKeys,
	type SignInChallenge,
	type SignInResult,
	type TotpSetup,
	type VaultProblem,
	sessionEnded,
} from "./account.ts";
import type { KdfPins } from "./kdf-pins.ts";
import type { KeyValueStore } from "../platform/storage.ts";
import { storedRows, type RestSnapshot } from "./snapshot.ts";
import type { VaultAnchors } from "./vault-anchors.ts";

const editableFields = ["website", "username", "password", "message", "folder", "favorite", "otp", "kind", "data"] as const satisfies readonly (keyof Entry)[];

function profileOf(details: AccountDetails): AccountProfile {
	return {
		totp: details.secondFactor.totp,
		yubiKeys: details.secondFactor.yubikeys,
		securityKeys: details.secondFactor.securityKeys,
		backupCodes: details.secondFactor.backupCodes,
		maxPasswords: details.passwords.max,
		premiumExpires: details.premiumExpires,
	};
}

/** A session label that did not save is left for the next try, but an ended session still has to reach the app. */
function labelFailed(error: unknown): void {
	if (sessionEnded(error)) throw error;
}

function noSecurityKeys(): PasskyApiError {
	return new PasskyApiError("SECURITY_KEY_UNAVAILABLE", "Security keys are not available on this device.");
}

export class RestAccount extends Account {
	readonly capabilities: Capabilities;
	private sharingClient: SharingClient | null = null;
	private sessionFeatures: boolean | null = null;
	private clientInfo: { client: string; version: string } | null = null;
	private labeledToken = "";
	/** What the last check of the vault found, with the server's items, while the person has not decided yet. */
	private problem: { found: VaultProblem; server: StoredEncryptedEntry[]; restorable: StoredEncryptedEntry[] } | null = null;

	private constructor(
		private session: PasskySession,
		server: string,
		private readonly securityKeyDevice: SecurityKeys | null,
		serverSupportsSecurityKeys: boolean,
		private readonly anchors: VaultAnchors | null,
	) {
		super(server, session.username, profileOf(session.account));
		this.capabilities = {
			entryFields: true,
			itemTypes: true,
			confirmsWithPassword: true,
			confirmsTotpSetup: true,
			securityKeys: serverSupportsSecurityKeys,
			backupCodes: true,
			yubiKeyRemoval: "password",
			secondFactorForPasswordChange: false,
		};
	}

	static async signIn(
		passky: Passky,
		server: string,
		username: string,
		password: string,
		pins: KdfPins,
		securityKeys: SecurityKeys | null,
		serverSupportsSecurityKeys: boolean,
		anchors: VaultAnchors | null = null,
		ipBound = true,
	): Promise<SignInResult> {
		const name = username.trim().toLowerCase();
		const login = await passky.signIn(name, password, {
			knownKdf: await pins.get(server, name),
			ipBound,
		});

		const open = async (session: PasskySession) => {
			if (session.kdf !== null) await pins.set(server, name, session.kdf);

			const account = new RestAccount(session, server, securityKeys, serverSupportsSecurityKeys, anchors);
			await account.refresh();
			return account;
		};

		if (login.session) return { account: await open(login.session), challenge: null };

		return {
			account: null,
			challenge: RestAccount.challenge(login.secondFactor, server, securityKeys, open),
		};
	}

	static async register(
		passky: Passky,
		server: string,
		username: string,
		email: string,
		password: string,
		pins: KdfPins,
		securityKeys: SecurityKeys | null,
		serverSupportsSecurityKeys: boolean,
		parameters?: Omit<KdfParameters, "salt">,
		anchors: VaultAnchors | null = null,
	): Promise<Account> {
		const name = username.trim().toLowerCase();
		const kdf = createKdf(parameters);

		await passky.register({
			username: name,
			email: email.trim(),
			password,
			kdf,
		});
		await pins.set(server, name, kdf);

		const result = await RestAccount.signIn(passky, server, name, password, pins, securityKeys, serverSupportsSecurityKeys, anchors);
		return result.account!;
	}

	static async restore(snapshot: RestSnapshot, securityKeys: SecurityKeys | null, anchors: VaultAnchors | null = null): Promise<RestAccount> {
		const account = new RestAccount(Session.restore(snapshot.session), snapshot.server, securityKeys, snapshot.serverSupportsSecurityKeys === true, anchors);
		await account.show(storedRows(snapshot.stored));
		account.restoreSyncedAt(snapshot.syncedAt);
		return account;
	}

	snapshot(): RestSnapshot {
		return {
			kind: "rest",
			server: this.server,
			serverSupportsSecurityKeys: this.capabilities.securityKeys,
			session: this.session.snapshot(),
			stored: [...this.stored],
			...(this.syncedAt !== null ? { syncedAt: this.syncedAt } : {}),
		};
	}

	private static challenge(
		challenge: SecondFactorChallenge,
		server: string,
		securityKeys: SecurityKeys | null,
		open: (session: PasskySession) => Promise<Account>,
	): SignInChallenge {
		return {
			methods: {
				code: challenge.methods.includes("totp") || challenge.methods.includes("yubikey"),
				backupCode: challenge.methods.includes("backup-code"),
				securityKey: challenge.methods.includes("security-key"),
				securityKeyHere: challenge.methods.includes("security-key") && securityKeys !== null,
			},
			code: async (otp) => open(await challenge.submit({ otp })),
			backupCode: async (code) => open(await challenge.submit({ backupCode: code.trim() })),
			securityKey: async () => {
				if (!securityKeys) throw noSecurityKeys();
				return open(await challenge.useSecurityKey((options) => securityKeys.authenticate(options, server)));
			},
		};
	}

	override async renewSession(): Promise<SignInChallenge | null> {
		const reopen = async () => {
			if (this.clientInfo) await this.reportClient(this.clientInfo.client, this.clientInfo.version).catch(() => undefined);
			await this.refresh();
			return this;
		};
		const challenge = await this.session.renew();
		if (!challenge) return (await reopen(), null);
		return RestAccount.challenge(challenge, this.server, this.securityKeyDevice, reopen);
	}

	private async sessionRequest(method: "GET" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<Response> {
		// Signed with this device's key when the server bound the session to it.
		const response = await this.session.authorizedFetch(method, path, body);
		if (response.status === 401) {
			// Newer servers say when the session was revoked rather than expired.
			const body = (await response.json().catch(() => null)) as { error?: { details?: unknown } } | null;
			const details = body?.error?.details;
			throw new PasskyApiError("UNAUTHORIZED", "Sign in to continue.", 401, details && typeof details === "object" ? (details as Record<string, unknown>) : {});
		}
		return response;
	}

	async reportClient(client: string, version: string): Promise<void> {
		this.clientInfo = { client, version };
		let response = await this.sessionRequest("PATCH", "sessions/current", this.clientInfo);
		// A server older than this client does not know every kind of client yet, like iOS, so the session gets the
		// version and the unknown kind.
		if ((response.status === 400 || response.status === 422) && client !== "unknown")
			response = await this.sessionRequest("PATCH", "sessions/current", { client: "unknown", version });
		if (response.status === 404) {
			this.sessionFeatures = false;
			return;
		}
		if (!response.ok) throw new PasskyApiError("SERVER_UNREACHABLE", "Server could not label this session.", response.status);
		this.sessionFeatures = true;
		this.labeledToken = this.session.snapshot().token;
	}

	async checkForChanges(): Promise<boolean> {
		if (this.sessionFeatures === false) return false;
		// The label only names this device in the session list, so a failed label never stops the work after it.
		if (this.clientInfo && this.labeledToken !== this.session.snapshot().token)
			await this.reportClient(this.clientInfo.client, this.clientInfo.version).catch(labelFailed);
		if (this.sessionFeatures === null) {
			const response = await this.sessionRequest("GET", "sessions");
			if (response.status === 404) return ((this.sessionFeatures = false), false);
			if (!response.ok) throw new PasskyApiError("SERVER_UNREACHABLE", "Session check failed.", response.status);
			this.sessionFeatures = true;
		}
		const revision = this.session.vaultRevision;
		if (revision === 0) {
			const response = await this.sessionRequest("GET", "sessions");
			if (!response.ok) throw new PasskyApiError("SERVER_UNREACHABLE", "Session check failed.", response.status);
			return false;
		}
		const response = await this.sessionRequest("GET", `passwords?since=${revision}&check=1`);
		if (!response.ok) throw new PasskyApiError("SERVER_UNREACHABLE", "Vault check failed.", response.status);
		const result = (await response.json()) as { unchanged?: boolean; revision?: number };
		if (result.unchanged === true && result.revision === revision) {
			if (!this.problem) this.markSynced();
			return false;
		}
		await this.refresh();
		return true;
	}

	override async refreshIfChanged(): Promise<boolean> {
		if (await this.checkForChanges()) return true;
		// Older servers and vaults without an index can not tell whether something changed.
		if (this.sessionFeatures && this.session.vaultRevision > 0) return false;
		return super.refreshIfChanged();
	}

	async activeSessions(): Promise<
		{ id: string; client: string; version: string; createdAt: string; lastSeenAt: string; expiresAt: string; current: boolean; ipBound?: boolean }[] | null
	> {
		if (this.sessionFeatures === false) return null;
		// The label only names this device in the session list, so a failed label never stops the work after it.
		if (this.clientInfo && this.labeledToken !== this.session.snapshot().token)
			await this.reportClient(this.clientInfo.client, this.clientInfo.version).catch(labelFailed);
		const response = await this.sessionRequest("GET", "sessions");
		if (response.status === 404) return ((this.sessionFeatures = false), null);
		if (!response.ok) throw new PasskyApiError("SERVER_UNREACHABLE", "Sessions could not be loaded.", response.status);
		this.sessionFeatures = true;
		const result = (await response.json()) as { sessions?: unknown };
		return Array.isArray(result.sessions) ? result.sessions : [];
	}

	/** Whether the server keeps this session on the IP it signed in from. */
	get ipBound(): boolean {
		return this.session.ipBound;
	}

	/** Binds this session to the IP it uses now, so another network needs a new sign in. */
	async bindToIp(): Promise<void> {
		if (!this.session.ipBound) await this.session.bindToIp();
	}

	async revokeSession(id: string): Promise<void> {
		const response = await this.sessionRequest("DELETE", `sessions/${encodeURIComponent(id)}`);
		if (!response.ok) throw new PasskyApiError("SERVER_UNREACHABLE", "Session could not be revoked.", response.status);
	}

	async revokeAllSessions(): Promise<void> {
		const response = await this.sessionRequest("DELETE", "sessions");
		if (!response.ok) throw new PasskyApiError("SERVER_UNREACHABLE", "Sessions could not be revoked.", response.status);
	}

	get locked(): boolean {
		return this.session.locked;
	}

	get usesLegacySecurity(): boolean {
		return this.session.kdf === null;
	}

	override lock(): void {
		super.lock();
		this.session.lock();
		this.sharingClient = null;
	}

	override get supportsSharing(): boolean {
		return !this.usesLegacySecurity;
	}

	private serverCheck: Promise<boolean> | null = null;

	/**
	 * Sharing version 2 needs Passky Server 10.1 or newer. An older server refuses new sharing keys and still holds
	 * version 1 keys that this app no longer accepts, so say that the server needs an update instead.
	 */
	private async requireSharingServer(): Promise<void> {
		this.serverCheck ??= new Passky(this.server).info().then(
			(info) => supportsSharingV2(info.version),
			() => {
				this.serverCheck = null;
				return true;
			},
		);
		if (!(await this.serverCheck)) throw new PasskyApiError("SERVER_UPDATE_REQUIRED", "Sharing needs Passky Server 10.1 or newer.");
	}

	private sharingKey(): string {
		return `sharing-revision:${this.server}:${this.username}`;
	}

	/**
	 * The last sharing state revision this device saw, and the identity it belonged to. A plain number was stored by
	 * clients before sharing version 2. Its identity no longer exists, so it is ignored.
	 */
	private async knownSharing(store: KeyValueStore): Promise<{ knownRevision: number; knownIdentity: string } | Record<string, never>> {
		try {
			const known = JSON.parse((await store.get(this.sharingKey())) ?? "null");
			if (Number.isSafeInteger(known?.revision) && known.revision > 0 && typeof known.identity === "string")
				return { knownRevision: known.revision, knownIdentity: known.identity };
		} catch {}
		return {};
	}

	override async sharing(store: KeyValueStore): Promise<SharingClient | null> {
		if (this.sharingClient) return this.sharingClient;

		await this.requireSharingServer();
		this.sharingClient = await this.session.sharing(await this.knownSharing(store));
		await this.rememberSharing(store);
		return this.sharingClient;
	}

	override async setUpSharing(masterPassword: string, store: KeyValueStore): Promise<SharingClient> {
		await this.requireSharingServer();
		this.sharingClient = await this.session.setUpSharing(masterPassword);
		await this.rememberSharing(store);
		return this.sharingClient;
	}

	override async stopSharing(masterPassword: string, store: KeyValueStore): Promise<void> {
		await this.session.stopSharing(masterPassword);
		this.sharingClient = null;
		await store.remove(this.sharingKey());
	}

	override async rememberSharing(store: KeyValueStore): Promise<void> {
		if (this.sharingClient)
			await store.set(this.sharingKey(), JSON.stringify({ revision: this.sharingClient.revision, identity: this.sharingClient.identityId }));
	}

	async unlock(password: string): Promise<boolean> {
		if (!(await this.session.unlock(password))) return false;

		await this.show(this.stored);
		return true;
	}

	async unlockWith(keys: unknown): Promise<boolean> {
		let session: PasskySession;
		try {
			session = Session.restore({
				...this.session.snapshot(),
				keys: keys as RestSnapshot["session"]["keys"],
			});
		} catch {
			return false;
		}
		if (session.locked) return false;

		this.session = session;
		await this.show(this.stored);
		return true;
	}

	override get vaultProblem(): VaultProblem | null {
		return this.problem?.found ?? null;
	}

	/**
	 * Loads the vault and checks it against its index. When it does not match, this device keeps showing its own copy,
	 * which it checked before, until the person decides with {@link keepServerVault} or {@link restoreFromDevice}.
	 */
	async refresh(): Promise<void> {
		const knownRevision = Math.max((await this.anchors?.get(this.server, this.username)) ?? 0, this.session.vaultRevision);
		const vault = await this.session.passwords({ knownRevision });
		this.profile = profileOf(this.session.account);

		if (vaultIsIntact(vault.integrity) || this.stored.length === 0) {
			this.problem = null;
			if (!vault.integrity.older) await this.anchors?.set(this.server, this.username, this.session.vaultRevision);
			if (!vaultIsIntact(vault.integrity)) this.problem = this.found(vault.integrity, vault.encrypted, []);
			await this.show(vault.encrypted);
			if (!this.problem) this.markSynced();
			return;
		}

		const onServer = new Set(vault.encrypted.map(itemHash));
		const restorable = this.stored.filter((row) => !onServer.has(itemHash(row)));
		this.problem = this.found(vault.integrity, vault.encrypted, restorable);
	}

	private found(
		integrity: { older: boolean; missing: number; unexpected: number[]; damaged: boolean },
		server: StoredEncryptedEntry[],
		restorable: StoredEncryptedEntry[],
	): NonNullable<RestAccount["problem"]> {
		return {
			found: {
				older: integrity.older,
				missing: integrity.missing,
				unexpected: integrity.unexpected.length,
				damaged: integrity.damaged,
				restorable: restorable.length,
			},
			server,
			restorable,
		};
	}

	override async keepServerVault(): Promise<void> {
		const revision = await this.session.acceptVault();
		await this.anchors?.set(this.server, this.username, revision);
		this.problem = null;
		this.stored = [];
		await this.refresh();
	}

	override async restoreFromDevice(): Promise<void> {
		const problem = this.problem;
		if (!problem) return;

		const rows = await this.decryptRows(problem.restorable);
		const onServer = new Set(problem.server.map((row) => row.id));
		const revision = await this.session.acceptVault();
		await this.anchors?.set(this.server, this.username, revision);
		this.problem = null;

		for (const entry of rows.entries.filter((candidate) => onServer.has(candidate.id))) await this.session.updatePassword(entry.id, entry);
		const missing = rows.entries.filter((candidate) => !onServer.has(candidate.id)).map(({ id: _, ...entry }) => entry);
		if (missing.length > 0) await this.session.importPasswords(missing);

		this.stored = [];
		await this.refresh();
	}

	async add(entry: Entry): Promise<void> {
		await this.session.addPassword(entry);
		await this.refresh();
	}

	protected async write(id: number, entry: Entry): Promise<void> {
		const current = this.find(id);
		const changes: EntryChange = { id };
		for (const field of editableFields) if (entry[field] !== current[field]) Object.assign(changes, { [field]: entry[field] });
		if (Object.keys(changes).length === 1) return;

		await this.session.changePasswords([changes]);
		await this.refresh();
	}

	protected async removeRow(id: number): Promise<void> {
		await this.session.deletePassword(id);
	}

	async removeAll(masterPassword: string): Promise<void> {
		await this.session.deleteAllPasswords(masterPassword);
		await this.refresh();
	}

	async import(entries: (Entry & EntryTimes)[]): Promise<{ imported: number; failed: number }> {
		const imported = await this.session.importPasswords(entries);
		await this.refresh();

		return { imported, failed: 0 };
	}

	protected async changeEntries(changes: EntryChange[]): Promise<void> {
		await this.session.changePasswords(changes);
		await this.refresh();
	}

	protected decryptRows(rows: StoredEncryptedEntry[]) {
		return this.session.decrypt(rows);
	}

	async startTotp(): Promise<TotpSetup> {
		return { ...(await this.session.startTotp()), backupCodes: null };
	}

	async confirmTotp(code: string): Promise<string[] | null> {
		return this.after(await this.session.confirmTotp(code));
	}

	async disableTotp(masterPassword: string): Promise<void> {
		this.after(await this.session.removeTotp(masterPassword));
	}

	async addYubiKey(otp: string): Promise<string[] | null> {
		return this.after(await this.session.addYubiKey(otp));
	}

	async removeYubiKey(id: string, masterPassword: string): Promise<void> {
		this.after(await this.session.removeYubiKey(id, masterPassword));
	}

	async replaceBackupCodes(masterPassword: string): Promise<string[]> {
		return this.after(await this.session.replaceBackupCodes(masterPassword));
	}

	async securityKeys(): Promise<SecurityKeyInfo[]> {
		return (await this.session.securityKeys()).map(({ id, name, created, lastUsed }) => ({ id, name, created, lastUsed }));
	}

	async addSecurityKey(name: string): Promise<string[] | null> {
		const device = this.securityKeyDevice;
		if (!device) throw noSecurityKeys();

		const { backupCodes } = await this.session.addSecurityKey(name, (options) => device.register(options, this.server));
		return this.after(backupCodes);
	}

	async renameSecurityKey(id: string, name: string): Promise<void> {
		await this.session.renameSecurityKey(id, name);
	}

	async removeSecurityKey(id: string, masterPassword: string): Promise<void> {
		this.after(await this.session.removeSecurityKey(id, masterPassword));
	}

	async redeemLicense(license: string): Promise<void> {
		this.profile = profileOf(await this.session.redeemLicense(license));
	}

	async deleteAccount(pins: KdfPins, masterPassword: string): Promise<void> {
		await this.session.deleteAccount(masterPassword);
		await pins.forget(this.server, this.username);
		await this.anchors?.forget(this.server, this.username);
		super.lock();
	}

	async changeMasterPassword(
		currentPassword: string,
		newPassword: string,
		_otp: string,
		pins: KdfPins,
		parameters?: Omit<KdfParameters, "salt">,
	): Promise<void> {
		await this.session.changeMasterPassword(currentPassword, newPassword, parameters);
		if (this.session.kdf === null) throw new AccountError(ErrorCode.INVALID_RESPONSE);

		await pins.set(this.server, this.username, this.session.kdf);
		await this.anchors?.set(this.server, this.username, this.session.vaultRevision);
		await this.signOut();
	}

	verifyMasterPassword(password: string): Promise<boolean> {
		return this.session.verifyMasterPassword(password);
	}

	async signOut(): Promise<void> {
		super.lock();
		await this.session.signOut().catch(() => undefined);
	}

	private after<T>(value: T): T {
		this.profile = profileOf(this.session.account);
		return value;
	}
}

/** Whether a server version such as `10.1.0` is new enough for sharing version 2. Unknown formats are given the benefit of the doubt. */
export function supportsSharingV2(version: string): boolean {
	const [major, minor] = version.split(".").map(Number);
	if (!Number.isInteger(major) || !Number.isInteger(minor)) return true;
	return major! > 10 || (major === 10 && minor! >= 1);
}
