// A vault file that is open in memory: its items, and the keys while it is unlocked. See format.ts for the file.

import {
	DEFAULT_KDF,
	createKdf,
	decryptEntries,
	encryptChanges,
	encryptEntry,
	entryFields,
	entryTimes,
	itemHash,
	reencryptEntries,
	type DecryptedVault,
	type Entry,
	type EntryTimes,
	type KdfParameters,
	type StoredEncryptedEntry,
} from "@rabbit-company/passky-api";

import {
	MAX_EARLIER_KEYS,
	MAX_SETTING_VALUE,
	MAX_VAULT_ITEMS,
	MAX_VAULT_SETTINGS,
	VaultFileError,
	isSettingName,
	readContent,
	readHeader,
	writeContent,
	writeFile,
	type DeletedItem,
	type VaultContent,
	type VaultSetting,
} from "./format.ts";
import { VaultKeys, newItemId, newVaultId, passwordKey } from "./keys.ts";
import { mergeContents, type MergeConflict } from "./merge.ts";

export interface VaultFileOptions {
	/** The clock, in milliseconds since 1970. Tests set it. */
	now?: () => number;
}

export interface CreateOptions extends VaultFileOptions {
	/** The Argon2id costs of the master password. Defaults to those of a new Passky account. */
	costs?: Omit<KdfParameters, "salt">;
}

export interface UpdateOptions {
	/**
	 * Whether the change counts as a new password, which sets `passwordChangedAt`. Left out, a change of `password` or
	 * `data` counts, as on a Passky Server.
	 */
	passwordChanged?: boolean;
}

/**
 * How the vault key of another copy relates to the one of this vault: the same key, one that came after it with a
 * new master password, one this vault had before, or a key that has nothing to do with it.
 */
export type KeyRelation = "same" | "newer" | "older" | "unrelated";

export interface MergeReport {
	/** Whether this vault changed and should be shown and saved again. */
	changed: boolean;
	/** Whether this vault now holds something the other copy does not, so the other copy needs it. */
	ahead: boolean;
	conflicts: MergeConflict[];
}

const iso = (time: number): string => new Date(time).toISOString();
const parsed = (time: string | undefined): number => (time === undefined ? Number.NaN : Date.parse(time));

/**
 * A local vault. It is made with {@link VaultFile.create} or read with {@link VaultFile.open}, changed in memory, and
 * turned back into the text of a file with {@link VaultFile.seal}. Writing that text somewhere is up to the caller.
 */
export class VaultFile {
	private readonly clock: () => number;
	/** Tells the vault key of this vault from any other key, also while the vault is locked. */
	private mark: string;
	private current: VaultKeys | null;

	private constructor(
		/** Names this vault on every device that has a copy. */
		readonly id: string,
		private kdf: string,
		private wrapped: string,
		keys: VaultKeys,
		private content: VaultContent,
		options: VaultFileOptions,
	) {
		this.clock = options.now ?? Date.now;
		this.mark = keys.mark();
		this.current = keys;
	}

	/** Makes an empty vault that `password` opens. */
	static async create(password: string, options: CreateOptions = {}): Promise<VaultFile> {
		const id = newVaultId();
		const kdf = createKdf(options.costs ?? DEFAULT_KDF);
		const keys = VaultKeys.create();
		const key = await passwordKey(password, kdf);
		try {
			const wrapped = await keys.wrap(key, id, kdf);
			const content = { revision: 0, savedAt: iso((options.now ?? Date.now)()), items: [], deleted: [], settings: {}, earlierKeys: [] };
			return new VaultFile(id, kdf, wrapped, keys, content, options);
		} finally {
			key.fill(0);
		}
	}

	/** Opens the text of a vault file with the master password. */
	static async open(text: string, password: string, options: VaultFileOptions = {}): Promise<VaultFile> {
		const header = readHeader(text);
		const key = await passwordKey(password, header.kdf);
		let keys: VaultKeys;
		try {
			keys = await VaultKeys.unwrap(header.key, key, header.id, header.kdf);
		} finally {
			key.fill(0);
		}
		return VaultFile.read(header, keys, options);
	}

	/**
	 * Opens the text of a vault file with the vault key from {@link VaultFile.exportKey}, which a system keystore may
	 * hold. A key from before the master password was changed opens nothing, and gives `wrong-password`.
	 */
	static async openWithKey(text: string, key: Uint8Array, options: VaultFileOptions = {}): Promise<VaultFile> {
		const header = readHeader(text);
		const keys = VaultKeys.from(key);
		try {
			return await VaultFile.read(header, keys, options);
		} catch (caught) {
			throw caught instanceof VaultFileError && caught.reason === "damaged" ? new VaultFileError("wrong-password") : caught;
		}
	}

	/**
	 * The ID of the vault in the text of a vault file, without opening it. Throws when the text is not a vault file
	 * this version reads.
	 */
	static idOf(text: string): string {
		return readHeader(text).id;
	}

	private static async read(header: ReturnType<typeof readHeader>, keys: VaultKeys, options: VaultFileOptions): Promise<VaultFile> {
		try {
			const content = readContent(await keys.open(header.body, header.id));
			return new VaultFile(header.id, header.kdf, header.key, keys, content, options);
		} catch (caught) {
			keys.destroy();
			throw caught;
		}
	}

	get locked(): boolean {
		return this.current === null;
	}

	/** Grows with every save. A copy with a lower revision than one this device saw before is an older copy. */
	get revision(): number {
		return this.content.revision;
	}

	/** When this revision was saved, as an ISO 8601 time. */
	get savedAt(): string {
		return this.content.savedAt;
	}

	/** The items, encrypted. They stay readable while the vault is locked, as they do for a Passky account. */
	get items(): readonly StoredEncryptedEntry[] {
		return this.content.items;
	}

	get deleted(): readonly DeletedItem[] {
		return this.content.deleted;
	}

	/**
	 * Decrypts items of this vault, all of them when none are given. Items that do not decrypt are listed in
	 * `damaged` by their IDs and do not stop the rest.
	 */
	decrypt(items: readonly StoredEncryptedEntry[] = this.content.items): Promise<DecryptedVault> {
		return decryptEntries([...items], this.unlocked().items);
	}

	/** A copy of the vault key, for a system keystore that unlocks the vault without the master password. */
	exportKey(): Uint8Array {
		return this.unlocked().export();
	}

	/** Forgets the keys. The items stay, encrypted. */
	lock(): void {
		this.current?.destroy();
		this.current = null;
	}

	/** Unlocks with the master password. Returns false when it is wrong. */
	async unlock(password: string): Promise<boolean> {
		const keys = await this.keysOf(password);
		if (!keys) return false;
		this.use(keys);
		return true;
	}

	/**
	 * Unlocks with the vault key from {@link VaultFile.exportKey}. Returns false for any other key, such as one from
	 * before the master password was changed.
	 */
	unlockWithKey(key: Uint8Array): boolean {
		let keys: VaultKeys;
		try {
			keys = VaultKeys.from(key);
		} catch {
			return false;
		}
		if (keys.mark() !== this.mark) {
			keys.destroy();
			return false;
		}
		this.use(keys);
		return true;
	}

	/** Whether `password` is the master password, without unlocking. */
	async verifyPassword(password: string): Promise<boolean> {
		const keys = await this.keysOf(password);
		keys?.destroy();
		return keys !== null;
	}

	/**
	 * Adds an item and returns it as it is stored. `times` are those of an item that comes from elsewhere, as in an
	 * import. Without them the item is new now.
	 */
	async add(entry: Entry, times: EntryTimes = {}): Promise<StoredEncryptedEntry> {
		const keys = this.unlocked();
		if (this.content.items.length >= MAX_VAULT_ITEMS) throw new VaultFileError("full");
		const encrypted = await encryptEntry(entry, keys.items);

		const now = this.clock();
		const given = [parsed(times.createdAt), parsed(times.updatedAt), parsed(times.passwordChangedAt)];
		const known = given.filter((time) => Number.isFinite(time));
		// As a Passky Server reads imported times: an item is never changed before it was created.
		const created = Number.isFinite(given[0]) ? given[0]! : known.length > 0 ? Math.min(...known) : now;
		const after = (time: number | undefined) => iso(Math.max(Number.isFinite(time) ? time! : created, created));

		const item: StoredEncryptedEntry = {
			id: this.freeId(),
			...encrypted,
			createdAt: iso(created),
			updatedAt: after(given[1]),
			passwordChangedAt: after(given[2]),
		};
		this.content.items.push(item);
		return item;
	}

	/** Changes fields of an item and returns it as it is stored. */
	async update(id: number, changes: Partial<Entry>, options: UpdateOptions = {}): Promise<StoredEncryptedEntry> {
		const keys = this.unlocked();
		const position = this.content.items.findIndex((item) => item.id === id);
		const current = this.content.items[position];
		if (!current) throw new VaultFileError("unknown-item");

		const fields = await encryptChanges(changes, keys.items, current);
		if (!entryFields.some((field) => fields[field] !== undefined)) return current;

		const at = iso(this.after(current.updatedAt));
		const passwordChanged = options.passwordChanged ?? (changes.password !== undefined || changes.data !== undefined);
		const item: StoredEncryptedEntry = { ...current, ...fields, updatedAt: at, ...(passwordChanged ? { passwordChangedAt: at } : {}) };
		this.content.items[position] = item;
		return item;
	}

	/**
	 * Removes items for good and remembers that they were deleted, so the other copies of the vault lose them too.
	 * IDs that no item has are left out.
	 */
	remove(ids: readonly number[]): void {
		this.unlocked();
		const wanted = new Set(ids);
		const kept: StoredEncryptedEntry[] = [];
		for (const item of this.content.items) {
			if (!wanted.has(item.id)) kept.push(item);
			else this.content.deleted.push({ id: item.id, deletedAt: iso(this.after(item.updatedAt)) });
		}
		this.content.items = kept;
	}

	/**
	 * A setting of the vault, or null when it has none by this name. Settings belong to the vault and not to one
	 * device: they travel in the file, encrypted with everything else, so they may hold secrets.
	 */
	setting(name: string): string | null {
		this.unlocked();
		return this.own(name)?.value || null;
	}

	/** Sets a setting, or removes it with null. Returns whether that changed anything. */
	setSetting(name: string, value: string | null): boolean {
		this.unlocked();
		const text = value ?? "";
		if (!isSettingName(name) || text.length > MAX_SETTING_VALUE) throw new VaultFileError("invalid-setting");

		const current = this.own(name);
		if ((current?.value ?? "") === text) return false;
		if (!current && Object.keys(this.content.settings).length >= MAX_VAULT_SETTINGS) throw new VaultFileError("full");
		this.content.settings[name] = { value: text, changedAt: iso(this.after(current?.changedAt)) };
		return true;
	}

	/**
	 * Gives the vault a new master password. The vault key is replaced as well and every item is encrypted again,
	 * so the old password and keys from {@link VaultFile.exportKey} open nothing that is saved from now on.
	 */
	async changePassword(password: string, costs: Omit<KdfParameters, "salt"> = DEFAULT_KDF): Promise<void> {
		const current = this.unlocked();
		const kdf = createKdf(costs);
		const next = VaultKeys.create();
		const key = await passwordKey(password, kdf);
		try {
			// Each item is decrypted with the new key and compared before it replaces the old one, so nothing is lost.
			// The times are not encrypted and stay as they are: a new master password changes no item.
			const times = new Map(this.content.items.map((item) => [item.id, entryTimes(item)]));
			const items = (await reencryptEntries(this.content.items, current.items, next.items)).map((item) => ({ ...item, ...times.get(item.id) }));
			if (items.length !== this.content.items.length) throw new VaultFileError("damaged");
			const wrapped = await next.wrap(key, this.id, kdf);
			this.content.items = items;
			this.content.earlierKeys = [...this.content.earlierKeys, current.descent()].slice(-MAX_EARLIER_KEYS);
			this.kdf = kdf;
			this.wrapped = wrapped;
			this.use(next);
		} catch (caught) {
			next.destroy();
			throw caught;
		} finally {
			key.fill(0);
		}
	}

	/** How the vault key of `other`, an unlocked copy of this vault, relates to the key of this one. */
	keyRelation(other: VaultFile): KeyRelation {
		const current = this.unlocked();
		const theirs = other.unlocked();
		if (other.id !== this.id) throw new VaultFileError("different-vault");
		if (current.same(theirs)) return "same";
		if (other.content.earlierKeys.includes(current.descent())) return "newer";
		if (this.content.earlierKeys.includes(theirs.descent())) return "older";
		return "unrelated";
	}

	/**
	 * Takes over the master password and the vault key of another copy of this vault, after it was given a new master
	 * password on another device. Every item here is encrypted again with that key and keeps its times, so the two
	 * copies can be merged afterwards. `other` must be unlocked.
	 *
	 * Only a key that came after the one of this vault is taken over, and `not-newer` is thrown for any other. So a
	 * copy from before a password change, or one made by someone who knows an old master password, never brings this
	 * vault back to that password.
	 */
	async adoptKeys(other: VaultFile): Promise<void> {
		const current = this.unlocked();
		const theirs = other.unlocked();
		const relation = this.keyRelation(other);
		if (relation === "same") return;
		if (relation !== "newer") throw new VaultFileError("not-newer");

		const root = theirs.export();
		const next = VaultKeys.from(root);
		root.fill(0);
		try {
			const times = new Map(this.content.items.map((item) => [item.id, entryTimes(item)]));
			const items = (await reencryptEntries(this.content.items, current.items, next.items)).map((item) => ({ ...item, ...times.get(item.id) }));
			if (items.length !== this.content.items.length) throw new VaultFileError("damaged");
			this.content.items = items;
			this.content.earlierKeys = [...other.content.earlierKeys];
			this.kdf = other.kdf;
			this.wrapped = other.wrapped;
			this.use(next);
		} catch (caught) {
			next.destroy();
			throw caught;
		}
	}

	/**
	 * Takes in the changes of another copy of this vault, which must be unlocked with the same vault key. `base` is
	 * the copy both were made from, when there is one. See {@link mergeContents} for which change wins.
	 */
	merge(other: VaultFile, base: VaultFile | null = null): MergeReport {
		const keys = this.unlocked();
		if (other.id !== this.id || (base && base.id !== this.id)) throw new VaultFileError("different-vault");
		if (!keys.same(other.unlocked())) throw new VaultFileError("different-vault");

		const { content, changed, ahead, conflicts } = mergeContents(this.content, other.content, base?.content ?? null);
		if (changed) this.content = content;
		else this.content.revision = content.revision;
		return { changed, ahead, conflicts };
	}

	/**
	 * Makes this vault hold what an earlier copy of it holds, such as a backup. `earlier` must be unlocked with the
	 * same vault key.
	 *
	 * Going back counts as a change made now: an item that comes back or goes back to how it was gets a new change
	 * time, and an item the earlier copy does not have is deleted now. So when this vault later meets another copy,
	 * the restored state wins over what that copy still has from before, and is not undone by it.
	 */
	restore(earlier: VaultFile): void {
		const keys = this.unlocked();
		if (earlier.id !== this.id || !keys.same(earlier.unlocked())) throw new VaultFileError("different-vault");

		const current = new Map(this.content.items.map((item) => [item.id, item]));
		const gone = new Map(this.content.deleted.map((entry) => [entry.id, entry.deletedAt]));
		const wanted = new Set(earlier.content.items.map((item) => item.id));
		const now = this.clock();

		const items = earlier.content.items.map((item): StoredEncryptedEntry => {
			const mine = current.get(item.id);
			if (mine && itemHash(mine) === itemHash(item)) return mine;
			// Later than the item or the deletion it replaces here, and than its own time.
			const before = [parsed(mine?.updatedAt), parsed(gone.get(item.id)), parsed(item.updatedAt)].filter((time) => Number.isFinite(time));
			return { ...item, updatedAt: iso(Math.max(now, ...before.map((time) => time + 1))) };
		});

		// A deletion stays known unless its item comes back. What the earlier copy does not have is deleted now.
		const deleted = this.content.deleted.filter((entry) => !wanted.has(entry.id));
		for (const entry of earlier.content.deleted) if (!current.has(entry.id) && !gone.has(entry.id)) deleted.push({ ...entry });
		for (const item of this.content.items) if (!wanted.has(item.id)) deleted.push({ id: item.id, deletedAt: iso(this.after(item.updatedAt)) });
		if (deleted.length > MAX_VAULT_ITEMS) throw new VaultFileError("full");

		this.content.items = items;
		this.content.deleted = deleted;
	}

	/**
	 * The text of the vault file as it is now, with the next revision. Every call encrypts anew, so two saves of the
	 * same vault share nothing a reader of the files could compare.
	 */
	async seal(): Promise<string> {
		const keys = this.unlocked();
		const content = { ...this.content, revision: this.content.revision + 1, savedAt: iso(this.after(this.content.savedAt)) };
		const body = await keys.seal(writeContent(content), this.id);
		// Only the count and the time are taken over, so a change made while this was encrypting is not undone.
		this.content.revision = content.revision;
		this.content.savedAt = content.savedAt;
		return writeFile({ id: this.id, kdf: this.kdf, key: this.wrapped, body });
	}

	/** The setting by this name. A name such as `constructor` must not find what every object has. */
	private own(name: string): VaultSetting | undefined {
		return Object.hasOwn(this.content.settings, name) ? this.content.settings[name] : undefined;
	}

	private unlocked(): VaultKeys {
		if (!this.current) throw new VaultFileError("locked");
		return this.current;
	}

	private use(keys: VaultKeys): void {
		if (this.current !== keys) this.current?.destroy();
		this.current = keys;
		this.mark = keys.mark();
	}

	private async keysOf(password: string): Promise<VaultKeys | null> {
		const key = await passwordKey(password, this.kdf);
		try {
			return await VaultKeys.unwrap(this.wrapped, key, this.id, this.kdf);
		} catch (caught) {
			if (caught instanceof VaultFileError && caught.reason === "wrong-password") return null;
			throw caught;
		} finally {
			key.fill(0);
		}
	}

	/** Now, but later than `previous`: a clock that was set back never makes a change look older than what it replaces. */
	private after(previous: string | undefined): number {
		const before = parsed(previous);
		return Number.isFinite(before) ? Math.max(this.clock(), before + 1) : this.clock();
	}

	private freeId(): number {
		const used = new Set([...this.content.items, ...this.content.deleted].map((entry) => entry.id));
		for (;;) {
			const id = newItemId();
			if (!used.has(id)) return id;
		}
	}
}
