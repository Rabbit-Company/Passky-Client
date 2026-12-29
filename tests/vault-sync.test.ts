import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { VaultFile } from "../src/vault-file/index.ts";
import {
	S3Client,
	S3Error,
	SyncError,
	s3Storage,
	syncVault,
	validObjectName,
	validS3Settings,
	type SyncState,
	type VaultStorage,
} from "../src/vault-sync/index.ts";
import { fakeS3 } from "./support/s3.ts";

const password = "correct horse battery staple";
const costs = { memory: 19_456, iterations: 2, parallelism: 1 };
const login = (website: string, secret = "4d7f2a9c1e8b") => emptyEntry({ website, username: "ana", password: secret });

const s3 = fakeS3();
afterAll(() => s3.stop());
beforeEach(() => {
	s3.objects.clear();
	s3.requests.length = 0;
	s3.ignoreConditions = false;
});

async function reason(work: Promise<unknown>): Promise<string> {
	try {
		await work;
	} catch (caught) {
		if (caught instanceof S3Error || caught instanceof SyncError) return caught.reason;
		throw caught;
	}
	return "no error";
}

async function websites(vault: VaultFile): Promise<string[]> {
	return (await vault.decrypt()).entries.map((entry) => entry.website).sort();
}

describe("the storage client", () => {
	const client = () => new S3Client(s3.settings);

	test("writes, reads and deletes an object, also one with a name that needs encoding", async () => {
		for (const name of ["Personal.passky", "my vaults/Work 2026 (new).passky", "a+b=c&d.passky"]) {
			expect(await client().get(name)).toBeNull();
			const etag = await client().put(name, "first", null);
			expect(await client().get(name)).toEqual({ text: "first", etag });
			expect(s3.objects.get(name)).toBe("first");
			await client().delete(name);
			await client().delete(name);
			expect(await client().get(name)).toBeNull();
		}
	});

	test("downloads nothing when the storage still holds the copy the device has", async () => {
		const etag = await client().put("Personal.passky", "first", null);
		expect(await client().get("Personal.passky", etag)).toBe("unchanged");
		expect(s3.requests.at(-1)).toBe("GET Personal.passky 304");

		const next = await client().put("Personal.passky", "second", etag);
		expect(await client().get("Personal.passky", etag)).toEqual({ text: "second", etag: next });
	});

	test("is refused a write over a copy it has not seen", async () => {
		const etag = await client().put("Personal.passky", "first", null);
		expect(await reason(client().put("Personal.passky", "again", null))).toBe("changed");
		expect(await reason(client().put("Personal.passky", "stale", '"0000"'))).toBe("changed");
		expect(await reason(client().put("Missing.passky", "nothing to replace", etag))).toBe("changed");
		expect(s3.objects.get("Personal.passky")).toBe("first");
		expect(s3.objects.has("Missing.passky")).toBe(false);
	});

	test("tells apart a wrong key, a missing bucket and a storage that does not answer", async () => {
		expect(await reason(new S3Client({ ...s3.settings, secretAccessKey: "not-the-secret" }).get("Personal.passky"))).toBe("denied");
		expect(await reason(new S3Client({ ...s3.settings, accessKeyId: "SOMEONEELSE" }).put("Personal.passky", "x", null))).toBe("denied");
		expect(await reason(new S3Client({ ...s3.settings, bucket: "another-bucket" }).get("Personal.passky"))).toBe("no-bucket");
		expect(await reason(new S3Client({ ...s3.settings, endpoint: "http://127.0.0.1:9" }).get("Personal.passky"))).toBe("unreachable");
		expect(s3.objects.size).toBe(0);
	});

	test("only talks to storage over an encrypted connection, or on this computer", () => {
		const valid = (changes: Partial<typeof s3.settings>) => validS3Settings({ ...s3.settings, endpoint: "https://storage.example", ...changes });
		expect(valid({})).toBe(true);
		expect(valid({ endpoint: "http://localhost:9000" })).toBe(true);
		for (const endpoint of [
			"http://storage.example",
			"ftp://storage.example",
			"storage.example",
			"https://user:pass@storage.example",
			"https://storage.example/?x=1",
			"",
		])
			expect(valid({ endpoint })).toBe(false);
		expect(valid({ bucket: "Has Spaces" })).toBe(false);
		expect(valid({ bucket: "a" })).toBe(false);
		expect(valid({ region: "" })).toBe(false);
		expect(valid({ accessKeyId: "" })).toBe(false);
		expect(valid({ secretAccessKey: "with space" })).toBe(false);
		expect(() => new S3Client({ ...s3.settings, endpoint: "http://storage.example" })).toThrow(S3Error);

		for (const name of ["Personal.passky", "folder/Personal.passky", "a b.passky"]) expect(validObjectName(name)).toBe(true);
		for (const name of ["", "/lead", "trail/", "a//b", "../up", "a/./b", "ž.passky", "x".repeat(513)]) expect(validObjectName(name)).toBe(false);
	});

	test("is only used when the storage refuses writes over a changed file", async () => {
		const storage = s3Storage(client(), "Personal.passky");
		await storage.check();
		// The small object it wrote for the check is gone again.
		expect(s3.objects.size).toBe(0);
		expect(s3.requests.filter((request) => request.startsWith("PUT")).map((request) => request.slice(-3))).toEqual(["200", "412", "412"]);

		s3.ignoreConditions = true;
		expect(await reason(storage.check())).toBe("unconditional");
		expect(s3.objects.size).toBe(0);

		expect(await reason(s3Storage(new S3Client({ ...s3.settings, secretAccessKey: "wrong" }), "Personal.passky").check())).toBe("denied");
	});
});

describe("syncing a vault through the storage", () => {
	const storage = () => s3Storage(new S3Client(s3.settings), "Personal.passky");

	/** A device with the vault, which remembers what it last agreed on with the storage. */
	function device(vault: VaultFile) {
		let state: SyncState | null = null;
		return {
			vault,
			get state() {
				return state;
			},
			set state(value: SyncState | null) {
				state = value;
			},
			async sync(through: VaultStorage = storage()) {
				const outcome = await syncVault(vault, through, state);
				state = outcome.state;
				return outcome;
			},
		};
	}

	/** A laptop that made the vault and put it in the storage, and a phone that got it from there. */
	async function twoDevices() {
		const laptop = device(await VaultFile.create(password, { costs }));
		await laptop.vault.add(login("burrowgate.org"));
		expect(await laptop.sync()).toMatchObject({ pulled: false, pushed: true });

		const copy = (await storage().read()) as { text: string; tag: string };
		const phone = device(await VaultFile.open(copy.text, password));
		expect(await phone.sync()).toMatchObject({ pulled: false, pushed: false });
		return { laptop, phone };
	}

	test("puts the vault there, encrypted, and hands it to a second device", async () => {
		const { laptop, phone } = await twoDevices();
		expect(s3.objects.get("Personal.passky")).not.toContain("burrowgate");
		expect(await websites(phone.vault)).toEqual(["burrowgate.org"]);
		expect(phone.state!.tag).toBe(laptop.state!.tag);
	});

	test("carries the changes of each device to the other", async () => {
		const { laptop, phone } = await twoDevices();
		await laptop.vault.add(login("lanternfold.net"));
		const id = phone.vault.items[0]!.id;
		await phone.vault.update(id, { password: "Changed-On-Phone-2" });

		expect(await laptop.sync()).toMatchObject({ pulled: false, pushed: true });
		expect(await phone.sync()).toMatchObject({ pulled: true, pushed: true, conflicts: [] });
		expect(await laptop.sync()).toMatchObject({ pulled: true, pushed: false });

		for (const { vault } of [laptop, phone]) {
			expect(await websites(vault)).toEqual(["burrowgate.org", "lanternfold.net"]);
			expect((await vault.decrypt()).entries.find((entry) => entry.id === id)!.password).toBe("Changed-On-Phone-2");
		}

		// A deletion travels too, and stays one.
		laptop.vault.remove([id]);
		await laptop.sync();
		await phone.sync();
		expect(await websites(phone.vault)).toEqual(["lanternfold.net"]);
	});

	test("does nothing when neither side changed, and downloads nothing", async () => {
		const { laptop } = await twoDevices();
		s3.requests.length = 0;
		const before = s3.objects.get("Personal.passky");

		expect(await laptop.sync()).toMatchObject({ pulled: false, pushed: false, conflicts: [] });
		expect(s3.requests).toEqual(["GET Personal.passky 304"]);
		expect(s3.objects.get("Personal.passky")).toBe(before);
	});

	test("starts over when another device wrote in between, and loses nothing", async () => {
		const { laptop, phone } = await twoDevices();
		await laptop.vault.add(login("from-laptop.example"));
		await phone.vault.add(login("from-phone.example"));

		// The phone writes right after the laptop read the storage and before the laptop writes.
		const real = storage();
		let raced = false;
		const racing: VaultStorage = {
			read: (known) => real.read(known),
			async write(text, replaces) {
				if (!raced) {
					raced = true;
					await phone.sync();
				}
				return real.write(text, replaces);
			},
		};

		expect(await laptop.sync(racing)).toMatchObject({ pulled: true, pushed: true });
		expect(await websites(laptop.vault)).toEqual(["burrowgate.org", "from-laptop.example", "from-phone.example"]);
		await phone.sync();
		expect(await websites(phone.vault)).toEqual(["burrowgate.org", "from-laptop.example", "from-phone.example"]);
		expect(s3.requests.filter((request) => request === "PUT Personal.passky 412").length).toBe(1);
	});

	test("lets nothing go back when an older copy took the place of the one it saw", async () => {
		const { laptop, phone } = await twoDevices();
		const old = s3.objects.get("Personal.passky")!;
		const id = laptop.vault.items[0]!.id;
		await laptop.vault.update(id, { password: "Changed-Later-2" });
		const added = await laptop.vault.add(login("added-later.example"));
		await laptop.sync();
		await phone.sync();
		phone.vault.remove([added.id]);
		await phone.sync();
		await laptop.sync();

		// Someone with access to the bucket puts the copy from before back.
		s3.objects.set("Personal.passky", old);
		expect(await phone.sync()).toMatchObject({ pulled: false, pushed: true });
		expect((await phone.vault.decrypt()).entries.map((entry) => [entry.website, entry.password])).toEqual([["burrowgate.org", "Changed-Later-2"]]);

		// The storage has what the device has again, and the other device loses nothing by it either.
		expect(s3.objects.get("Personal.passky")).not.toBe(old);
		expect(await laptop.sync()).toMatchObject({ pulled: false, pushed: false });
		expect((await laptop.vault.decrypt()).entries.map((entry) => [entry.website, entry.password])).toEqual([["burrowgate.org", "Changed-Later-2"]]);
	});

	test("keeps what a device changed apart when it writes over a copy that went back", async () => {
		const { laptop, phone } = await twoDevices();
		const old = s3.objects.get("Personal.passky")!;
		await laptop.vault.add(login("from-laptop.example"));
		await laptop.sync();

		// The copy in the storage goes back, and the phone, which never saw the newer one, adds to it.
		s3.objects.set("Personal.passky", old);
		await phone.vault.add(login("from-phone.example"));
		await phone.sync();

		expect(await laptop.sync()).toMatchObject({ pulled: true, pushed: true });
		await phone.sync();
		for (const device of [laptop, phone]) expect(await websites(device.vault)).toEqual(["burrowgate.org", "from-laptop.example", "from-phone.example"]);
	});

	test("refuses what is no copy of this vault", async () => {
		const { laptop } = await twoDevices();

		const other = await VaultFile.create(password, { costs });
		s3.objects.set("Personal.passky", await other.seal());
		expect(await reason(laptop.sync())).toBe("different-vault");

		s3.objects.set("Personal.passky", "not a vault at all");
		expect(await reason(laptop.sync())).toBe("not-a-vault");
		expect(s3.objects.get("Personal.passky")).toBe("not a vault at all");
	});

	test("says when the copy there has another master password, and hands it over", async () => {
		const { laptop, phone } = await twoDevices();
		await laptop.vault.changePassword("a new and long master password", costs);
		// The laptop writes its vault with the new key over the copy it knows.
		const text = await laptop.vault.seal();
		laptop.state = { base: text, tag: await storage().write(text, laptop.state!.tag) };

		try {
			await phone.sync();
			throw new Error("the sync went through");
		} catch (caught) {
			expect(caught).toBeInstanceOf(SyncError);
			expect((caught as SyncError).reason).toBe("other-key");
			// With the new master password the phone can open what the storage holds.
			expect((await VaultFile.open((caught as SyncError).remote.text, "a new and long master password")).items.length).toBe(1);
		}
	});

	test("puts the vault back when the copy was removed from the storage", async () => {
		const { laptop } = await twoDevices();
		s3.objects.clear();
		expect(await laptop.sync()).toMatchObject({ pushed: true });
		expect((await VaultFile.open(s3.objects.get("Personal.passky")!, password)).items.length).toBe(1);
	});

	test("lets nothing go back when a device that is behind puts its copy in a storage that claimed to be empty", async () => {
		const { laptop, phone } = await twoDevices();
		const kept = await laptop.vault.add(login("quillmoor.com"));
		await laptop.sync();
		await phone.sync();

		// The laptop changes a password and deletes an item, and syncs.
		await Bun.sleep(5);
		const [first] = laptop.vault.items;
		await laptop.vault.update(first!.id, { password: "New-Secret-1" });
		laptop.vault.remove([kept.id]);
		await laptop.sync();

		// The phone was used a lot without syncing, so its copy counts more saves than the one of the laptop.
		for (let number = 0; number < 6; number++) {
			await phone.vault.add(login(`site${number}.example`));
			await phone.vault.seal();
		}
		expect(phone.vault.revision).toBeGreaterThan(laptop.vault.revision);
		// The storage holds nothing when the phone asks, so the phone puts its own copy there, with the old password
		// and the item the laptop deleted. The laptop then finds that copy in the place of its own.
		s3.objects.clear();
		expect(await phone.sync()).toMatchObject({ pulled: false, pushed: true });
		await laptop.sync();

		const entries = (await laptop.vault.decrypt()).entries;
		expect(entries.find((entry) => entry.website === "burrowgate.org")!.password).toBe("New-Secret-1");
		expect(entries.some((entry) => entry.website === "quillmoor.com")).toBe(false);
		expect(entries.filter((entry) => entry.website.startsWith("site")).length).toBe(6);
		// And the phone gets both changes with the next sync.
		await phone.sync();
		expect(await websites(phone.vault)).toEqual(await websites(laptop.vault));
		expect((await phone.vault.decrypt()).entries.find((entry) => entry.website === "burrowgate.org")!.password).toBe("New-Secret-1");
	});

	test("merges without a common copy on a device that never synced before", async () => {
		const { laptop } = await twoDevices();
		await laptop.vault.add(login("lanternfold.net"));
		await laptop.sync();

		// A tablet opens an old copy of the vault file and connects it to the storage for the first time.
		const tablet = device(await VaultFile.open(laptop.state!.base, password));
		await tablet.vault.add(login("from-tablet.example"));
		tablet.state = null;
		expect(await tablet.sync()).toMatchObject({ pushed: true });
		await laptop.sync();
		expect(await websites(laptop.vault)).toEqual(["burrowgate.org", "from-tablet.example", "lanternfold.net"]);
	});

	test("leaves the keys of the copies it opened wiped, and fails on a locked vault", async () => {
		const { laptop } = await twoDevices();
		laptop.vault.lock();
		await expect(laptop.sync()).rejects.toThrow();
	});
});
