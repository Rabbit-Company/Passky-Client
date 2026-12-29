import { describe, expect, test } from "bun:test";
import { createKdf, decryptEntry, emptyEntry, encryptEntry, formatKdf, parseKdf, type Entry } from "@rabbit-company/passky-api";

import { readContent, writeContent, type VaultContent } from "../../src/vault-file/format.ts";
import { VaultKeys, newItemId, passwordKey } from "../../src/vault-file/keys.ts";
import { MAX_VAULT_FILE, PADDING_BLOCK, VaultFile, VaultFileError } from "../../src/vault-file/index.ts";

const password = "correct horse battery staple";
const costs = { memory: 19_456, iterations: 2, parallelism: 1 };
const start = Date.parse("2026-03-01T10:00:00.000Z");

const login = (website: string, secret = "4d7f2a9c1e8b", more: Partial<Entry> = {}) => emptyEntry({ website, username: "ana", password: secret, ...more });

/** A clock the test moves by hand. */
function clock(time = start) {
	return { now: () => time, pass: (milliseconds: number) => (time += milliseconds), set: (value: number) => (time = value) };
}

async function plain(vault: VaultFile) {
	const { entries, damaged } = await vault.decrypt();
	expect(damaged).toEqual([]);
	return entries;
}

async function reason(work: Promise<unknown> | (() => unknown)): Promise<string> {
	try {
		await (typeof work === "function" ? work() : work);
	} catch (caught) {
		if (caught instanceof VaultFileError) return caught.reason;
		throw caught;
	}
	return "no error";
}

const parts = (text: string) => JSON.parse(text) as { format: string; version: number; id: string; kdf: string; key: string; body: string };
const withParts = (text: string, changes: Record<string, unknown>) => JSON.stringify({ ...parts(text), ...changes });
/** The same base64 with one bit of its first byte flipped. */
const flipped = (base64: string) => (base64[0] === "A" ? "B" : "A") + base64.slice(1);

describe("a vault file", () => {
	test("keeps what was put into it and opens only with the master password", async () => {
		const vault = await VaultFile.create(password, { costs, now: clock().now });
		expect(vault.revision).toBe(0);
		await vault.add(login("burrowgate.org"));
		await vault.add(login("lanternfold.net", "Another-Secret-2", { folder: "Work", favorite: true, otp: "JBSWY3DPEHPK3PXP" }));
		await vault.add(emptyEntry({ website: "Alarm code", kind: "note", data: JSON.stringify({ text: "Front door 4417" }) }));

		const text = await vault.seal();
		expect(vault.revision).toBe(1);

		const opened = await VaultFile.open(text, password);
		expect(opened.id).toBe(vault.id);
		expect(opened.revision).toBe(1);
		expect(opened.savedAt).toBe(vault.savedAt);
		expect(opened.locked).toBe(false);
		expect(await plain(opened)).toEqual(await plain(vault));
		expect((await plain(opened)).map((entry) => [entry.website, entry.password, entry.folder, entry.favorite, entry.kind])).toEqual([
			["burrowgate.org", "4d7f2a9c1e8b", "", false, "login"],
			["lanternfold.net", "Another-Secret-2", "Work", true, "login"],
			["Alarm code", "", "", false, "note"],
		]);

		expect(await reason(VaultFile.open(text, "correct horse battery stapler"))).toBe("wrong-password");
		expect(await reason(VaultFile.open(text, ""))).toBe("no-password");
	});

	test("is never made without a master password", async () => {
		expect(await reason(VaultFile.create("", { costs }))).toBe("no-password");
		const vault = await VaultFile.create(password, { costs });
		expect(await reason(vault.changePassword("", costs))).toBe("no-password");
		expect(await VaultFile.open(await vault.seal(), password)).toBeInstanceOf(VaultFile);
	});

	test("gives every item an ID of its own that no JSON reader rounds", async () => {
		const ids = new Set(Array.from({ length: 2000 }, newItemId));
		expect(ids.size).toBe(2000);
		for (const id of ids) expect(Number.isSafeInteger(id) && id > 0).toBe(true);
		// The IDs use the whole range, so two devices do not pick the same one.
		expect([...ids].some((id) => id > 2 ** 52)).toBe(true);

		const vault = await VaultFile.create(password, { costs });
		const first = await vault.add(login("burrowgate.org"));
		vault.remove([first.id]);
		const second = await vault.add(login("burrowgate.org"));
		expect(second.id).not.toBe(first.id);
	});

	test("tells nothing to someone who holds the file but the size in steps", async () => {
		const vault = await VaultFile.create(password, { costs, now: clock().now });
		await vault.add(login("burrowgate.org", "4d7f2a9c1e8b", { username: "ana.novak" }));
		const one = await vault.seal();
		for (const name of ["lanternfold.net", "quillmoor.com", "emberwick.io"]) await vault.add(login(name));
		const four = await vault.seal();

		for (const text of [one, four]) {
			for (const secret of ["burrowgate", "ana.novak", "4d7f2a9c1e8b", "2026-03", "login", "website", "items"]) expect(text).not.toContain(secret);
			expect(Object.keys(parts(text))).toEqual(["format", "version", "id", "kdf", "key", "body"]);
		}
		// One item or four: the file is the same size.
		expect(four.length).toBe(one.length);
		// The content is a whole number of blocks, after the nonce in front of it and the tag behind it.
		expect((atob(parts(one).body).length - 24 - 16) % PADDING_BLOCK).toBe(0);

		// Saving the same vault twice gives two files that share nothing but what names the vault.
		const again = await vault.seal();
		expect(parts(again).body).not.toBe(parts(four).body);
		expect(parts(again).body.slice(0, 40)).not.toBe(parts(four).body.slice(0, 40));
		expect(parts(again).key).toBe(parts(four).key);
	});

	test("refuses a file that was changed anywhere", async () => {
		const vault = await VaultFile.create(password, { costs });
		await vault.add(login("burrowgate.org"));
		const text = await vault.seal();
		const { id, kdf, key, body } = parts(text);

		expect(await reason(VaultFile.open(withParts(text, { body: flipped(body) }), password))).toBe("damaged");
		expect(await reason(VaultFile.open(withParts(text, { body: body.slice(0, -8) }), password))).toBe("damaged");
		expect(await reason(VaultFile.open(withParts(text, { body: `${body.slice(0, 200)}${flipped(body.slice(200))}` }), password))).toBe("damaged");

		// The key is bound to the vault and to the costs it was made with, so neither can be swapped.
		expect(await reason(VaultFile.open(withParts(text, { key: flipped(key) }), password))).toBe("wrong-password");
		expect(await reason(VaultFile.open(withParts(text, { id: `${id.slice(0, -1)}${id.endsWith("A") ? "B" : "A"}` }), password))).toBe("wrong-password");
		const weaker = formatKdf({ ...parseKdf(kdf)!, iterations: 3 });
		expect(await reason(VaultFile.open(withParts(text, { kdf: weaker }), password))).toBe("wrong-password");
		expect(await reason(VaultFile.open(withParts(text, { kdf: createKdf(costs) }), password))).toBe("wrong-password");

		// The body of another vault with the same master password does not fit either.
		const other = await VaultFile.create(password, { costs });
		await other.add(login("quillmoor.com"));
		expect(await reason(VaultFile.open(withParts(text, { body: parts(await other.seal()).body }), password))).toBe("damaged");
	});

	test("refuses what is no vault file, and one from a newer Passky", async () => {
		const text = await (await VaultFile.create(password, { costs })).seal();

		for (const other of ["", "not json", "[]", "null", "42", '{"format":"other"}', JSON.stringify({ ...parts(text), format: "passky" })])
			expect(await reason(VaultFile.open(other, password))).toBe("not-a-vault");
		for (const version of [0, -1, 1.5, "1", null]) expect(await reason(VaultFile.open(withParts(text, { version }), password))).toBe("not-a-vault");

		expect(await reason(VaultFile.open(withParts(text, { version: 2 }), password))).toBe("newer-version");
		expect(await reason(VaultFile.open(withParts(text, { version: 2, extra: true }), password))).toBe("newer-version");

		expect(await reason(VaultFile.open(withParts(text, { extra: true }), password))).toBe("damaged");
		for (const field of ["id", "kdf", "key", "body"]) {
			const { [field]: _removed, ...rest } = parts(text) as Record<string, unknown>;
			expect(await reason(VaultFile.open(JSON.stringify(rest), password))).toBe("damaged");
			expect(await reason(VaultFile.open(withParts(text, { [field]: 7 }), password))).toBe("damaged");
		}
		expect(await reason(VaultFile.open(withParts(text, { id: "short" }), password))).toBe("damaged");
		expect(await reason(VaultFile.open(withParts(text, { body: "not base64!" }), password))).toBe("damaged");
		expect(await reason(VaultFile.open(withParts(text, { body: "" }), password))).toBe("damaged");

		expect(await reason(VaultFile.open(" ".repeat(MAX_VAULT_FILE + 1), password))).toBe("too-large");
	});

	test("refuses key derivation that is too cheap or too costly before it derives anything", async () => {
		const text = await (await VaultFile.create(password, { costs })).seal();
		const salt = parseKdf(parts(text).kdf)!.salt;

		for (const kdf of [
			`$argon2id$v=19$m=8,t=1,p=1$${salt}`,
			`$argon2id$v=19$m=9999999,t=3,p=4$${salt}`,
			`$argon2id$v=19$m=65536,t=99,p=4$${salt}`,
			"$argon2i$v=19$m=65536,t=3,p=4$",
			"",
		])
			expect(await reason(VaultFile.open(withParts(text, { kdf }), password))).toBe("unsafe-kdf");

		// A new vault is never made with costs below what Passky accepts.
		await expect(VaultFile.create(password, { costs: { memory: 8, iterations: 1, parallelism: 1 } })).rejects.toThrow();
	});
});

describe("items in a vault file", () => {
	test("change with a time that only moves forward, also when the clock does not", async () => {
		const time = clock();
		const vault = await VaultFile.create(password, { costs, now: time.now });
		const added = await vault.add(login("burrowgate.org"));
		expect([added.createdAt, added.updatedAt, added.passwordChangedAt]).toEqual(Array(3).fill("2026-03-01T10:00:00.000Z"));

		// The clock stands still, and then is set back a day.
		const moved = await vault.update(added.id, { folder: "Work" });
		expect(moved.updatedAt).toBe("2026-03-01T10:00:00.001Z");
		time.set(start - 24 * 60 * 60 * 1000);
		const starred = await vault.update(added.id, { favorite: true });
		expect(starred.updatedAt).toBe("2026-03-01T10:00:00.002Z");
		// Neither was a new password.
		expect(starred.passwordChangedAt).toBe("2026-03-01T10:00:00.000Z");
		expect(starred.createdAt).toBe("2026-03-01T10:00:00.000Z");

		time.set(start + 60_000);
		const changed = await vault.update(added.id, { password: "Another-Secret-2" });
		expect([changed.updatedAt, changed.passwordChangedAt]).toEqual(["2026-03-01T10:01:00.000Z", "2026-03-01T10:01:00.000Z"]);

		// The caller may know better: giving a login a name changes `data` and is no new password.
		time.pass(60_000);
		const named = await vault.update(added.id, { data: JSON.stringify({ name: "Work mail" }) }, { passwordChanged: false });
		expect([named.updatedAt, named.passwordChangedAt]).toEqual(["2026-03-01T10:02:00.000Z", "2026-03-01T10:01:00.000Z"]);

		expect(await plain(vault)).toEqual([
			{
				...login("burrowgate.org", "Another-Secret-2", { folder: "Work", favorite: true, data: JSON.stringify({ name: "Work mail" }) }),
				id: added.id,
				...timesOf(named),
			},
		]);
		// A change of nothing changes nothing.
		expect(await vault.update(added.id, {})).toBe(named);
		expect(await reason(vault.update(added.id + 1, { folder: "Home" }))).toBe("unknown-item");
	});

	test("that come from elsewhere keep their times, put in order", async () => {
		const vault = await VaultFile.create(password, { costs, now: clock().now });

		const imported = await vault.add(login("burrowgate.org"), {
			createdAt: "2024-05-01T08:00:00.000Z",
			updatedAt: "2025-01-10T09:30:00.000Z",
			passwordChangedAt: "2024-11-02T12:00:00.000Z",
		});
		expect(timesOf(imported)).toEqual({
			createdAt: "2024-05-01T08:00:00.000Z",
			updatedAt: "2025-01-10T09:30:00.000Z",
			passwordChangedAt: "2024-11-02T12:00:00.000Z",
		});

		// Without a creation time the earliest known time stands in, and nothing is changed before it was created.
		const partial = await vault.add(login("lanternfold.net"), { updatedAt: "2025-01-10T09:30:00.000Z" });
		expect(timesOf(partial)).toEqual({
			createdAt: "2025-01-10T09:30:00.000Z",
			updatedAt: "2025-01-10T09:30:00.000Z",
			passwordChangedAt: "2025-01-10T09:30:00.000Z",
		});
		const backwards = await vault.add(login("quillmoor.com"), { createdAt: "2025-01-10T09:30:00.000Z", updatedAt: "2020-01-01T00:00:00.000Z" });
		expect(backwards.updatedAt).toBe("2025-01-10T09:30:00.000Z");
		const broken = await vault.add(login("emberwick.io"), { createdAt: "yesterday" });
		expect(broken.createdAt).toBe("2026-03-01T10:00:00.000Z");
	});

	test("that are deleted stay deleted in the file", async () => {
		const time = clock();
		const vault = await VaultFile.create(password, { costs, now: time.now });
		const kept = await vault.add(login("burrowgate.org"));
		const gone = await vault.add(login("lanternfold.net"));
		time.pass(5000);

		vault.remove([gone.id, 12345]);
		expect(vault.items.map((item) => item.id)).toEqual([kept.id]);
		expect(vault.deleted).toEqual([{ id: gone.id, deletedAt: "2026-03-01T10:00:05.000Z" }]);

		const opened = await VaultFile.open(await vault.seal(), password);
		expect(opened.items.map((item) => item.id)).toEqual([kept.id]);
		expect(opened.deleted).toEqual([{ id: gone.id, deletedAt: "2026-03-01T10:00:05.000Z" }]);
		expect(await reason(opened.update(gone.id, { folder: "Work" }))).toBe("unknown-item");
	});

	test("are refused when they are not what an item may be", async () => {
		const vault = await VaultFile.create(password, { costs });
		await expect(vault.add(login("x".repeat(100_000)))).rejects.toThrow();
		expect(vault.items).toHaveLength(0);
	});
});

const timesOf = (item: { createdAt?: string; updatedAt?: string; passwordChangedAt?: string }) => ({
	createdAt: item.createdAt,
	updatedAt: item.updatedAt,
	passwordChangedAt: item.passwordChangedAt,
});

describe("a locked vault file", () => {
	test("keeps its items encrypted and does nothing until the master password opens it", async () => {
		const vault = await VaultFile.create(password, { costs });
		const added = await vault.add(login("burrowgate.org"));
		const key = vault.exportKey();

		vault.lock();
		expect(vault.locked).toBe(true);
		expect(vault.items).toHaveLength(1);
		// The key that was handed out is a copy. The vault's own is wiped.
		expect(key.some((byte) => byte !== 0)).toBe(true);

		expect(await reason(() => vault.decrypt())).toBe("locked");
		expect(await reason(() => vault.exportKey())).toBe("locked");
		expect(await reason(() => vault.remove([added.id]))).toBe("locked");
		expect(await reason(vault.add(login("lanternfold.net")))).toBe("locked");
		expect(await reason(vault.update(added.id, { folder: "Work" }))).toBe("locked");
		expect(await reason(vault.seal())).toBe("locked");
		expect(await reason(vault.changePassword("Another master password 2"))).toBe("locked");

		expect(await vault.verifyPassword("wrong")).toBe(false);
		expect(vault.locked).toBe(true);
		expect(await vault.unlock("wrong")).toBe(false);
		expect(vault.locked).toBe(true);
		expect(await vault.verifyPassword(password)).toBe(true);
		expect(vault.locked).toBe(true);

		expect(await vault.unlock(password)).toBe(true);
		expect((await plain(vault))[0]!.website).toBe("burrowgate.org");
	});

	test("opens with its own vault key from a keystore, and with no other", async () => {
		const vault = await VaultFile.create(password, { costs });
		await vault.add(login("burrowgate.org"));
		const key = vault.exportKey();
		const text = await vault.seal();

		vault.lock();
		expect(vault.unlockWithKey(new Uint8Array(32))).toBe(false);
		expect(vault.unlockWithKey(crypto.getRandomValues(new Uint8Array(32)))).toBe(false);
		expect(vault.unlockWithKey(key.slice(0, 31))).toBe(false);
		expect(vault.locked).toBe(true);
		expect(vault.unlockWithKey(key)).toBe(true);
		expect((await plain(vault))[0]!.website).toBe("burrowgate.org");

		const opened = await VaultFile.openWithKey(text, key);
		expect((await plain(opened))[0]!.website).toBe("burrowgate.org");
		expect(await reason(VaultFile.openWithKey(text, crypto.getRandomValues(new Uint8Array(32))))).toBe("wrong-password");
		expect(await reason(VaultFile.openWithKey(text, new Uint8Array(16)))).toBe("damaged");
	});
});

describe("a new master password", () => {
	test("replaces the keys, so the old password and old keys open nothing saved after it", async () => {
		const vault = await VaultFile.create(password, { costs });
		await vault.add(login("burrowgate.org"));
		await vault.add(login("lanternfold.net", "Another-Secret-2"));
		const before = await vault.seal();
		const oldKey = vault.exportKey();
		const oldItems = vault.items.map((item) => ({ ...item }));

		await vault.changePassword("Another master password 2", costs);
		const after = await vault.seal();

		expect(vault.id).toBe(parts(before).id);
		expect(parts(after).kdf).not.toBe(parts(before).kdf);
		expect(parts(after).key).not.toBe(parts(before).key);
		expect(await reason(VaultFile.open(after, password))).toBe("wrong-password");
		expect(await reason(VaultFile.openWithKey(after, oldKey))).toBe("wrong-password");

		const opened = await VaultFile.open(after, "Another master password 2");
		expect((await plain(opened)).map((entry) => [entry.website, entry.password])).toEqual([
			["burrowgate.org", "4d7f2a9c1e8b"],
			["lanternfold.net", "Another-Secret-2"],
		]);
		// The items kept their IDs and times and were encrypted again.
		expect(opened.items.map((item) => [item.id, item.updatedAt])).toEqual(oldItems.map((item) => [item.id, item.updatedAt]));
		expect(opened.items.every((item, index) => item.password !== oldItems[index]!.password)).toBe(true);

		// The old password still opens the old key, but that key does not open the new body.
		expect(await reason(VaultFile.open(withParts(after, { kdf: parts(before).kdf, key: parts(before).key }), password))).toBe("damaged");
		// And the new items mean nothing to the old item key.
		const old = await VaultFile.open(before, password);
		expect((await old.decrypt(opened.items)).damaged).toHaveLength(2);

		vault.lock();
		expect(vault.unlockWithKey(oldKey)).toBe(false);
		expect(await vault.unlock(password)).toBe(false);
		expect(await vault.unlock("Another master password 2")).toBe(true);
	});

	test("leaves the vault as it was when it can not be given", async () => {
		const vault = await VaultFile.create(password, { costs });
		await vault.add(login("burrowgate.org"));
		const key = vault.exportKey();

		await expect(vault.changePassword("Another master password 2", { memory: 8, iterations: 1, parallelism: 1 })).rejects.toThrow();
		expect(vault.exportKey()).toEqual(key);
		expect(await VaultFile.open(await vault.seal(), password)).toBeInstanceOf(VaultFile);
	});
});

describe("an older copy of a vault file", () => {
	test("opens, and shows by its revision that it is older", async () => {
		const vault = await VaultFile.create(password, { costs, now: clock().now });
		await vault.add(login("burrowgate.org"));
		const older = await vault.seal();
		await vault.add(login("lanternfold.net"));
		const newer = await vault.seal();

		// Nobody can make a file with a revision of their choice: the revision is inside the sealed content.
		expect(older).not.toContain("revision");
		const [first, second] = [await VaultFile.open(older, password), await VaultFile.open(newer, password)];
		expect([first.revision, second.revision]).toEqual([1, 2]);
		expect(Date.parse(second.savedAt)).toBeGreaterThan(Date.parse(first.savedAt));
		expect(first.items).toHaveLength(1);
	});
});

describe("the content of a vault file", () => {
	const item = (id: number, more: Record<string, unknown> = {}) => ({
		id,
		website: "AAAA",
		username: "AAAA",
		password: "AAAA",
		message: "AAAA",
		folder: "",
		favorite: "",
		otp: "",
		kind: "",
		data: "",
		createdAt: "2026-03-01T10:00:00.000Z",
		updatedAt: "2026-03-01T10:00:00.000Z",
		passwordChangedAt: "2026-03-01T10:00:00.000Z",
		...more,
	});
	const content = (more: Record<string, unknown> = {}) => ({
		revision: 3,
		savedAt: "2026-03-01T10:00:00.000Z",
		items: [item(1), item(2)],
		deleted: [{ id: 3, deletedAt: "2026-03-01T10:00:00.000Z" }],
		settings: { sync: { value: "somewhere", changedAt: "2026-03-01T10:00:00.000Z" } },
		earlierKeys: ["q".repeat(43) + "="],
		...more,
	});
	const damaged = (value: unknown) => {
		try {
			readContent(JSON.stringify(value));
		} catch (caught) {
			return caught instanceof VaultFileError && caught.reason === "damaged";
		}
		return false;
	};

	test("reads back exactly, with its padding", () => {
		const written = writeContent(content() as VaultContent);
		expect(new TextEncoder().encode(written).length).toBe(PADDING_BLOCK);
		expect(readContent(written)).toEqual(content() as VaultContent);
		// Content that fills a block exactly gets no padding, and one byte more gets a whole block.
		const filler = (size: number) => content({ items: [item(1, { message: "A".repeat(size) })] }) as VaultContent;
		const empty = new TextEncoder().encode(JSON.stringify(filler(0))).length;
		expect(writeContent(filler(PADDING_BLOCK - empty)).length).toBe(PADDING_BLOCK);
		expect(writeContent(filler(PADDING_BLOCK - empty + 1)).length).toBe(2 * PADDING_BLOCK);
	});

	test("is refused when a faulty writer made it", () => {
		expect(damaged(content())).toBe(false);
		for (const wrong of [
			content({ revision: 0 }),
			content({ revision: 1.5 }),
			content({ revision: "3" }),
			content({ savedAt: "yesterday" }),
			content({ items: "none" }),
			content({ deleted: null }),
			content({ extra: 1 }),
			content({ items: [item(1), item(1)] }),
			content({ items: [item(3)] }),
			content({
				deleted: [
					{ id: 3, deletedAt: "2026-03-01T10:00:00.000Z" },
					{ id: 3, deletedAt: "2026-03-02T10:00:00.000Z" },
				],
			}),
			content({ items: [item(0)] }),
			content({ items: [item(-4)] }),
			content({ items: [item(2 ** 53)] }),
			content({ items: [item(1.5)] }),
			content({ items: [item(1, { website: "" })] }),
			content({ items: [item(1, { password: "" })] }),
			content({ items: [item(1, { folder: 7 })] }),
			content({ items: [item(1, { extra: "x" })] }),
			content({ items: [item(1, { updatedAt: "yesterday" })] }),
			content({ items: [item(1, { createdAt: undefined })] }),
			content({ items: [null] }),
			content({ earlierKeys: undefined }),
			content({ earlierKeys: "q".repeat(43) + "=" }),
			content({ earlierKeys: ["short"] }),
			content({ earlierKeys: [7] }),
			content({ earlierKeys: Array.from({ length: 65 }, () => "q".repeat(43) + "=") }),
			content({ settings: undefined }),
			content({ settings: [] }),
			content({ settings: { Sync: { value: "x", changedAt: "2026-03-01T10:00:00.000Z" } } }),
			content({ settings: { sync: { value: 1, changedAt: "2026-03-01T10:00:00.000Z" } } }),
			content({ settings: { sync: { value: "x" } } }),
			content({ settings: { sync: { value: "x", changedAt: "2026-03-01T10:00:00.000Z", by: "ana" } } }),
			content({ settings: { sync: { value: "x".repeat(8193), changedAt: "2026-03-01T10:00:00.000Z" } } }),
			content({ deleted: [{ id: 3 }] }),
			content({ deleted: [{ id: 3, deletedAt: "2026-03-01T10:00:00.000Z", by: "ana" }] }),
			[],
			null,
		])
			expect(damaged(wrong)).toBe(true);
		expect(() => readContent("{")).toThrow(VaultFileError);
	});

	test("that the right key sealed but that is not a vault is refused as damaged", async () => {
		const vault = await VaultFile.create(password, { costs });
		const text = await vault.seal();
		const { id, kdf, key } = parts(text);
		const keys = await VaultKeys.unwrap(key, await passwordKey(password, kdf), id, kdf);

		const body = await keys.seal(JSON.stringify(content({ items: [item(1), item(1)] })), id);
		expect(await reason(VaultFile.open(withParts(text, { body }), password))).toBe("damaged");
		// Sealed for another vault, the same content does not open at all.
		const elsewhere = await keys.seal(writeContent(content() as VaultContent), `${id.slice(0, -1)}${id.endsWith("A") ? "B" : "A"}`);
		expect(await reason(VaultFile.open(withParts(text, { body: elsewhere }), password))).toBe("damaged");
	});
});

describe("the keys of a vault", () => {
	test("are wiped when the vault locks, and leave nothing to encrypt with", async () => {
		const keys = VaultKeys.create();
		const item = keys.items;
		const copy = keys.export();
		expect(item.format === "xchacha20poly1305" && item.key.length).toBe(32);
		const sealed = await encryptEntry(login("burrowgate.org"), item);
		const held = item.format === "xchacha20poly1305" ? item.key : new Uint8Array();

		keys.destroy();
		expect(held.every((byte) => byte === 0)).toBe(true);
		// Whoever kept hold of the key object can not go on encrypting with a key of zeros: it has no key at all.
		expect(item.format === "xchacha20poly1305" && item.key.length).toBe(0);
		await expect(encryptEntry(login("lanternfold.net"), item)).rejects.toThrow();
		await expect(decryptEntry(sealed, item)).rejects.toThrow();

		// The three keys are different, and each vault has its own.
		const again = VaultKeys.from(copy);
		expect(again.same(VaultKeys.from(copy))).toBe(true);
		expect(again.same(VaultKeys.create())).toBe(false);
		expect(again.mark()).not.toBe(VaultKeys.create().mark());
		const itemKey = again.items.format === "xchacha20poly1305" ? again.items.key : new Uint8Array();
		expect(itemKey).not.toEqual(copy);
		expect(await decryptEntry(sealed, again.items)).toMatchObject({ website: "burrowgate.org" });
	});
});

describe("the vault file code", () => {
	test("imports nothing from the rest of Passky, so it can become a package of its own", async () => {
		const folder = new URL("../../src/vault-file/", import.meta.url);
		const files = [...new Bun.Glob("*.ts").scanSync(folder.pathname)];
		expect(files.sort()).toEqual(["format.ts", "index.ts", "keys.ts", "merge.ts", "vault.ts"]);
		for (const file of files) {
			const source = await Bun.file(new URL(file, folder)).text();
			const imports = [...source.matchAll(/from "([^"]+)"/g)].map((match) => match[1]!);
			for (const path of imports) expect(path.startsWith("./") || path.startsWith("@rabbit-company/")).toBe(true);
		}
	});
});
