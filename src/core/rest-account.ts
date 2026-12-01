import {
  ErrorCode,
  Passky,
  PasskyApiError,
  PasskySession as Session,
  createKdf,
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
} from "./account.ts";
import type { KdfPins } from "./kdf-pins.ts";
import type { KeyValueStore } from "../platform/storage.ts";
import { storedRows, type RestSnapshot } from "./snapshot.ts";

const editableFields = [
  "website",
  "username",
  "password",
  "message",
  "folder",
  "favorite",
  "otp",
  "kind",
  "data",
] as const satisfies readonly (keyof Entry)[];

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

function noSecurityKeys(): PasskyApiError {
  return new PasskyApiError(
    "SECURITY_KEY_UNAVAILABLE",
    "Security keys are not available on this device.",
  );
}

export class RestAccount extends Account {
  readonly capabilities: Capabilities;
  private sharingClient: SharingClient | null = null;

  private constructor(
    private session: PasskySession,
    server: string,
    private readonly securityKeyDevice: SecurityKeys | null,
    serverSupportsSecurityKeys: boolean,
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
  ): Promise<SignInResult> {
    const name = username.trim().toLowerCase();
    const login = await passky.signIn(name, password, {
      knownKdf: await pins.get(server, name),
    });

    const open = async (session: PasskySession) => {
      if (session.kdf !== null) await pins.set(server, name, session.kdf);

      const account = new RestAccount(
        session,
        server,
        securityKeys,
        serverSupportsSecurityKeys,
      );
      await account.refresh();
      return account;
    };

    if (login.session)
      return { account: await open(login.session), challenge: null };

    return {
      account: null,
      challenge: RestAccount.challenge(
        login.secondFactor,
        server,
        securityKeys,
        open,
      ),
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

    const result = await RestAccount.signIn(
      passky,
      server,
      name,
      password,
      pins,
      securityKeys,
      serverSupportsSecurityKeys,
    );
    return result.account!;
  }

  static async restore(
    snapshot: RestSnapshot,
    securityKeys: SecurityKeys | null,
  ): Promise<RestAccount> {
    const account = new RestAccount(
      Session.restore(snapshot.session),
      snapshot.server,
      securityKeys,
      snapshot.serverSupportsSecurityKeys === true,
    );
    await account.show(storedRows(snapshot.stored));
    return account;
  }

  snapshot(): RestSnapshot {
    return {
      kind: "rest",
      server: this.server,
      serverSupportsSecurityKeys: this.capabilities.securityKeys,
      session: this.session.snapshot(),
      stored: [...this.stored],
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
        code:
          challenge.methods.includes("totp") ||
          challenge.methods.includes("yubikey"),
        backupCode: challenge.methods.includes("backup-code"),
        securityKey: challenge.methods.includes("security-key"),
        securityKeyHere:
          challenge.methods.includes("security-key") && securityKeys !== null,
      },
      code: async (otp) => open(await challenge.submit({ otp })),
      backupCode: async (code) =>
        open(await challenge.submit({ backupCode: code.trim() })),
      securityKey: async () => {
        if (!securityKeys) throw noSecurityKeys();
        return open(
          await challenge.useSecurityKey((options) =>
            securityKeys.authenticate(options, server),
          ),
        );
      },
    };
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

  private sharingKey(): string {
    return `sharing-revision:${this.server}:${this.username}`;
  }

  override async sharing(store: KeyValueStore): Promise<SharingClient | null> {
    if (this.sharingClient) return this.sharingClient;

    const known = Number(await store.get(this.sharingKey()));
    this.sharingClient = await this.session.sharing(
      Number.isSafeInteger(known) && known > 0 ? { knownRevision: known } : {},
    );
    await this.rememberSharing(store);
    return this.sharingClient;
  }

  override async setUpSharing(
    masterPassword: string,
    store: KeyValueStore,
  ): Promise<SharingClient> {
    this.sharingClient = await this.session.setUpSharing(masterPassword);
    await this.rememberSharing(store);
    return this.sharingClient;
  }

  override async stopSharing(
    masterPassword: string,
    store: KeyValueStore,
  ): Promise<void> {
    await this.session.stopSharing(masterPassword);
    this.sharingClient = null;
    await store.remove(this.sharingKey());
  }

  override async rememberSharing(store: KeyValueStore): Promise<void> {
    if (this.sharingClient)
      await store.set(this.sharingKey(), String(this.sharingClient.revision));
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

  async refresh(): Promise<void> {
    const vault = await this.session.passwords();
    await this.show(vault.encrypted);
    this.profile = profileOf(this.session.account);
  }

  async add(entry: Entry): Promise<void> {
    await this.session.addPassword(entry);
    await this.refresh();
  }

  async update(id: number, entry: Entry): Promise<void> {
    const current = this.find(id);
    const changes: EntryChange = { id };
    for (const field of editableFields)
      if (entry[field] !== current[field])
        Object.assign(changes, { [field]: entry[field] });
    if (Object.keys(changes).length === 1) return;

    await this.session.changePasswords([changes]);
    await this.refresh();
  }

  async remove(id: number): Promise<void> {
    await this.session.deletePassword(id);
    await this.refresh();
  }

  async removeAll(masterPassword: string): Promise<void> {
    await this.session.deleteAllPasswords(masterPassword);
    await this.refresh();
  }

  async import(
    entries: (Entry & EntryTimes)[],
  ): Promise<{ imported: number; failed: number }> {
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
    return (await this.session.securityKeys()).map(
      ({ id, name, created, lastUsed }) => ({ id, name, created, lastUsed }),
    );
  }

  async addSecurityKey(name: string): Promise<string[] | null> {
    const device = this.securityKeyDevice;
    if (!device) throw noSecurityKeys();

    const { backupCodes } = await this.session.addSecurityKey(name, (options) =>
      device.register(options, this.server),
    );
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
    super.lock();
  }

  async changeMasterPassword(
    currentPassword: string,
    newPassword: string,
    _otp: string,
    pins: KdfPins,
    parameters?: Omit<KdfParameters, "salt">,
  ): Promise<void> {
    await this.session.changeMasterPassword(
      currentPassword,
      newPassword,
      parameters,
    );
    if (this.session.kdf === null)
      throw new AccountError(ErrorCode.INVALID_RESPONSE);

    await pins.set(this.server, this.username, this.session.kdf);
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
