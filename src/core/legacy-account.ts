import Blake2b from "@rabbit-company/blake2b";
import {
  ErrorCode,
  PasskyServer,
  createKdf,
  decryptEntries,
  deriveKeys,
  encryptEntry,
  isKdfDowngrade,
  reencryptEntries,
  type AccountKeys,
  type EncryptedEntry,
  type Entry,
  type EntryTimes,
  type Failure,
  type KdfParameters,
  type Result,
  type Session,
  type StoredEncryptedEntry,
  type VaultKey,
} from "@rabbit-company/passky-api";

import {
  Account,
  AccountError,
  type AccountProfile,
  type Capabilities,
  type EntryChange,
  type SecurityKeyInfo,
  type SignInResult,
  type TotpSetup,
} from "./account.ts";
import type { KdfPins } from "./kdf-pins.ts";
import {
  SnapshotError,
  decodeKeys,
  encodeKeys,
  storedRows,
  type LegacySnapshot,
} from "./snapshot.ts";

type Success<T> = Extract<T, { error: ErrorCode.SUCCESS }>;

function unwrap<T extends Result<object>>(result: T): Success<T> {
  if (result.error !== ErrorCode.SUCCESS)
    throw new AccountError((result as Failure).error);

  return result as Success<T>;
}

function check(authenticationHash: string): string {
  return Blake2b.hash(authenticationHash, "passky-unlock");
}

function sameText(a: string, b: string): boolean {
  let difference = a.length ^ b.length;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1)
    difference |= (a.charCodeAt(index) || 0) ^ (b.charCodeAt(index) || 0);

  return difference === 0;
}

function unsupported(): AccountError {
  return new AccountError(ErrorCode.UNSUPPORTED_SERVER);
}

export class LegacyAccount extends Account {
  readonly capabilities: Capabilities;
  private vaultKey: VaultKey | null;
  private authenticationHash: string | null;
  private session: Session;

  private constructor(
    readonly api: PasskyServer,
    username: string,
    private kdf: string | null,
    entryFields: boolean,
    private unlockCheck: string,
    keys: AccountKeys,
    token: string,
    profile: AccountProfile,
  ) {
    super(api.url, username, profile);
    this.vaultKey = keys.vaultKey;
    this.authenticationHash = keys.authenticationHash;
    this.session = { username, token };
    this.capabilities = {
      entryFields,
      itemTypes: false,
      confirmsWithPassword: true,
      confirmsTotpSetup: false,
      securityKeys: false,
      backupCodes: false,
      yubiKeyRemoval: "otp",
      secondFactorForPasswordChange: true,
    };
  }

  static async signIn(
    api: PasskyServer,
    usernameInput: string,
    password: string,
    pins: KdfPins,
  ): Promise<SignInResult> {
    const username = usernameInput.trim().toLowerCase();
    const pinned = await pins.get(api.url, username);
    const { kdf, entryFields } = unwrap(await api.getKdf(username));

    if (isKdfDowngrade(pinned, kdf))
      throw new AccountError(ErrorCode.KDF_DOWNGRADE);

    const keys = await deriveKeys(username, password, kdf);
    const open = async (otp: string) => {
      const login = unwrap(
        await api.getToken(username, keys.authenticationHash, otp),
      );
      if (login.kdf !== kdf) throw new AccountError(ErrorCode.INVALID_RESPONSE);
      if (kdf !== null) await pins.set(api.url, username, kdf);

      const account = new LegacyAccount(
        api,
        username,
        kdf,
        entryFields,
        check(keys.authenticationHash),
        keys,
        login.token,
        {
          totp: login.twoFactor,
          yubiKeys: login.yubiKeys,
          securityKeys: 0,
          backupCodes: null,
          maxPasswords: login.maxPasswords < 0 ? null : login.maxPasswords,
          premiumExpires: login.premiumExpires,
        },
      );
      await account.show(login.passwords);

      return account;
    };

    try {
      return { account: await open(""), challenge: null };
    } catch (caught) {
      if (
        !(caught instanceof AccountError) ||
        caught.code !== ErrorCode.INVALID_OTP
      )
        throw caught;

      return {
        account: null,
        challenge: {
          methods: {
            code: true,
            backupCode: false,
            securityKey: false,
            securityKeyHere: false,
          },
          code: open,
          backupCode: () => Promise.reject(unsupported()),
          securityKey: () => Promise.reject(unsupported()),
        },
      };
    }
  }

  static async restore(snapshot: LegacySnapshot): Promise<LegacyAccount> {
    if (
      typeof snapshot.username !== "string" ||
      !/^[a-f0-9]{128}$/.test(snapshot.check) ||
      typeof snapshot.token !== "string" ||
      typeof snapshot.entryFields !== "boolean"
    )
      throw new SnapshotError();

    const keys = decodeKeys(snapshot.keys);
    if (keys && !sameText(check(keys.authenticationHash), snapshot.check))
      throw new SnapshotError();

    const account = new LegacyAccount(
      new PasskyServer(snapshot.server),
      snapshot.username,
      snapshot.kdf,
      snapshot.entryFields,
      snapshot.check,
      keys ?? {
        authenticationHash: "",
        vaultKey: { format: "legacy", key: "" },
      },
      snapshot.token,
      snapshot.profile,
    );
    if (!keys) account.lock();
    await account.show(storedRows(snapshot.stored));

    return account;
  }

  snapshot(): LegacySnapshot {
    return {
      kind: "legacy",
      server: this.api.url,
      username: this.username,
      kdf: this.kdf,
      entryFields: this.capabilities.entryFields,
      check: this.unlockCheck,
      token: this.session.token,
      keys: encodeKeys(
        this.vaultKey && this.authenticationHash
          ? {
              authenticationHash: this.authenticationHash,
              vaultKey: this.vaultKey,
            }
          : null,
      ),
      profile: this.profile,
      stored: [...this.stored],
    };
  }

  static async register(
    api: PasskyServer,
    usernameInput: string,
    email: string,
    password: string,
    pins: KdfPins,
    parameters?: Omit<KdfParameters, "salt">,
  ): Promise<Account> {
    const username = usernameInput.trim().toLowerCase();
    const { entryFields } = unwrap(await api.getKdf(username));
    const kdf = entryFields ? createKdf(parameters) : null;
    const keys = await deriveKeys(username, password, kdf);

    unwrap(
      await api.createAccount(
        username,
        keys.authenticationHash,
        email.trim(),
        kdf,
      ),
    );
    if (kdf) await pins.set(api.url, username, kdf);

    const result = await LegacyAccount.signIn(api, username, password, pins);
    return result.account!;
  }

  get locked(): boolean {
    return this.vaultKey === null;
  }

  get usesLegacySecurity(): boolean {
    return this.kdf === null;
  }

  override lock(): void {
    super.lock();
    this.vaultKey = null;
    this.authenticationHash = null;
  }

  async unlockWith(value: unknown): Promise<boolean> {
    let keys: ReturnType<typeof decodeKeys>;
    try {
      keys = decodeKeys(value);
    } catch {
      return false;
    }
    if (!keys || !sameText(check(keys.authenticationHash), this.unlockCheck))
      return false;

    this.vaultKey = keys.vaultKey;
    this.authenticationHash = keys.authenticationHash;
    await this.show(this.stored);

    return true;
  }

  async unlock(password: string): Promise<boolean> {
    const keys = await deriveKeys(this.username, password, this.kdf);
    if (!sameText(check(keys.authenticationHash), this.unlockCheck))
      return false;

    this.vaultKey = keys.vaultKey;
    this.authenticationHash = keys.authenticationHash;
    await this.show(this.stored);

    return true;
  }

  async refresh(): Promise<void> {
    const { passwords } = unwrap(
      await this.call((session) => this.api.getPasswords(session)),
    );
    await this.show(passwords);
  }

  async add(entry: Entry): Promise<void> {
    const encrypted = await encryptEntry(entry, this.key());
    unwrap(
      await this.call((session) => this.api.savePassword(session, encrypted)),
    );
    await this.refresh();
  }

  async update(id: number, entry: Entry): Promise<void> {
    const encrypted = await encryptEntry(entry, this.key());
    unwrap(
      await this.call((session) =>
        this.api.editPassword(session, { ...encrypted, id }),
      ),
    );
    await this.refresh();
  }

  async remove(id: number): Promise<void> {
    unwrap(await this.call((session) => this.api.deletePassword(session, id)));
    await this.refresh();
  }

  async removeAll(masterPassword: string): Promise<void> {
    await this.confirm(masterPassword);
    unwrap(await this.call((session) => this.api.deletePasswords(session)));
    await this.refresh();
  }

  async import(
    entries: (Entry & EntryTimes)[],
  ): Promise<{ imported: number; failed: number }> {
    const key = this.key();
    const encrypted: EncryptedEntry[] = [];
    for (const entry of entries) encrypted.push(await encryptEntry(entry, key));

    const summary = unwrap(
      await this.call((session) =>
        this.api.importPasswords(session, encrypted),
      ),
    );
    await this.refresh();

    return { imported: summary.imported, failed: summary.failed };
  }

  protected async changeEntries(changes: EntryChange[]): Promise<void> {
    const key = this.key();

    for (const { id, ...fields } of changes) {
      const { id: _, ...plain } = this.find(id);
      const encrypted = await encryptEntry({ ...plain, ...fields }, key);
      unwrap(
        await this.call((session) =>
          this.api.editPassword(session, { ...encrypted, id }),
        ),
      );
    }

    await this.refresh();
  }

  protected decryptRows(rows: StoredEncryptedEntry[]) {
    return decryptEntries(rows, this.key());
  }

  async startTotp(): Promise<TotpSetup> {
    const setup = unwrap(
      await this.call((session) => this.api.enableTwoFactor(session)),
    );
    this.profile = { ...this.profile, totp: true };

    return {
      secret: setup.secret,
      uri: setup.uri,
      backupCodes: setup.backupCodes,
    };
  }

  confirmTotp(): Promise<string[] | null> {
    return Promise.resolve(null);
  }

  async disableTotp(masterPassword: string): Promise<void> {
    await this.confirm(masterPassword);
    unwrap(await this.call((session) => this.api.disableTwoFactor(session)));
    this.profile = { ...this.profile, totp: false };
  }

  async addYubiKey(otp: string): Promise<string[] | null> {
    const result = unwrap(
      await this.call((session) => this.api.addYubiKey(session, otp)),
    );
    this.profile = { ...this.profile, yubiKeys: result.yubiKeys };

    return result.backupCodes;
  }

  async removeYubiKey(_id: string, otp: string): Promise<void> {
    const result = unwrap(
      await this.call((session) => this.api.removeYubiKey(session, otp)),
    );
    this.profile = { ...this.profile, yubiKeys: result.yubiKeys };
  }

  replaceBackupCodes(): Promise<string[]> {
    return Promise.reject(unsupported());
  }

  securityKeys(): Promise<SecurityKeyInfo[]> {
    return Promise.resolve([]);
  }

  addSecurityKey(): Promise<string[] | null> {
    return Promise.reject(unsupported());
  }

  renameSecurityKey(): Promise<void> {
    return Promise.reject(unsupported());
  }

  removeSecurityKey(): Promise<void> {
    return Promise.reject(unsupported());
  }

  async redeemLicense(license: string): Promise<void> {
    const result = unwrap(
      await this.call((session) => this.api.upgradeAccount(session, license)),
    );
    this.profile = {
      ...this.profile,
      maxPasswords: result.maxPasswords < 0 ? null : result.maxPasswords,
      premiumExpires: result.premiumExpires,
    };
  }

  async deleteAccount(pins: KdfPins, masterPassword: string): Promise<void> {
    await this.confirm(masterPassword);
    unwrap(await this.call((session) => this.api.deleteAccount(session)));
    await pins.forget(this.api.url, this.username);
    this.lock();
  }

  async changeMasterPassword(
    currentPassword: string,
    newPassword: string,
    otp: string,
    pins: KdfPins,
    parameters?: Omit<KdfParameters, "salt">,
  ): Promise<void> {
    const current = await this.confirm(currentPassword);

    const latest = unwrap(
      await this.call((session) => this.api.getPasswords(session)),
    ).passwords;
    const kdf = createKdf(parameters);
    if (isKdfDowngrade(this.kdf, kdf))
      throw new AccountError(ErrorCode.KDF_DOWNGRADE);

    const next = await deriveKeys(this.username, newPassword, kdf);
    const reencrypted = await reencryptEntries(
      latest,
      current.vaultKey,
      next.vaultKey,
    );

    unwrap(
      await this.api.changeMasterPassword(
        this.username,
        current.authenticationHash,
        otp,
        next.authenticationHash,
        kdf,
        reencrypted,
      ),
    );
    await pins.set(this.api.url, this.username, kdf);
    this.lock();
  }

  async verifyMasterPassword(password: string): Promise<boolean> {
    try {
      await this.confirm(password);
      return true;
    } catch (caught) {
      if (
        caught instanceof AccountError &&
        caught.code === ErrorCode.PASSWORD_INCORRECT
      )
        return false;
      throw caught;
    }
  }

  async signOut(): Promise<void> {
    this.lock();
  }

  private async confirm(password: string): Promise<AccountKeys> {
    const keys = await deriveKeys(this.username, password, this.kdf);
    if (!sameText(check(keys.authenticationHash), this.unlockCheck))
      throw new AccountError(ErrorCode.PASSWORD_INCORRECT);

    return keys;
  }

  private key(): VaultKey {
    if (!this.vaultKey) throw new AccountError(ErrorCode.INVALID_TOKEN);

    return this.vaultKey;
  }

  private async call<T extends Result<object>>(
    action: (session: Session) => Promise<T>,
  ): Promise<T> {
    this.key();
    const first = await action(this.session);
    if (
      first.error !== ErrorCode.INVALID_TOKEN ||
      this.profile.totp ||
      this.profile.yubiKeys.length > 0 ||
      !this.authenticationHash
    )
      return first;

    const login = await this.api.getToken(
      this.username,
      this.authenticationHash,
    );
    if (login.error !== ErrorCode.SUCCESS) return first;

    this.session = { username: this.username, token: login.token };

    return action(this.session);
  }
}
