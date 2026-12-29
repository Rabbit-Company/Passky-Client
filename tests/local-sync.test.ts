import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ErrorCode, emptyEntry } from "@rabbit-company/passky-api";

import { AccountError } from "../src/core/account.ts";
import { KdfPins } from "../src/core/kdf-pins.ts";
import { LocalAccount } from "../src/core/local-account.ts";
import { VaultFilesError } from "../src/core/vault-files.ts";
import {
	SYNC_SETTING,
	defaultObjectName,
	readStorageSettings,
	s3Opener,
	validStorageSettings,
	vaultNameOf,
	writeStorageSettings,
	type StorageSettings,
} from "../src/core/vault-storage.ts";
import { memoryStore } from "../src/platform/storage.ts";
import { VaultFile, VaultFileError } from "../src/vault-file/index.ts";
import { S3Error, SyncError } from "../src/vault-sync/index.ts";
import { fakeS3 } from "./support/s3.ts";
import { memoryVaultFiles, type MemoryVaultFiles } from "./support/vault-files.ts";

const password = "correct horse battery staple";
const newPassword = "a new and long master password";
const costs = { memory: 19_456, iterations: 2, parallelism: 1 };
const pins = new KdfPins(memoryStore());
const login = (website: string, secret = "4d7f2a9c1e8b") => emptyEntry({ website, username: "ana", password: secret });
const websites = (account: LocalAccount) => account.entries.map((entry) => entry.website).sort();

const s3 = fakeS3();
const place: StorageSettings = { ...s3.settings, object: "Personal.passky" };
const opened: LocalAccount[] = [];
afterAll(() => s3.stop());
beforeEach(() => {
	s3.objects.clear();
	s3.requests.length = 0;
	s3.ignoreConditions = false;
	LocalAccount.storage = s3Opener();
	// The tests sync when they say so. A sync on its own is asked for by the one test that is about it.
	LocalAccount.syncDelay = 3_600_000;
});
afterEach(() => {
	for (const account of opened.splice(0)) account.lock();
});

async function reason(work: Promise<unknown>): Promise<string> {
	try {
		await work;
	} catch (caught) {
		if (caught instanceof S3Error || caught instanceof SyncError || caught instanceof VaultFileError || caught instanceof VaultFilesError) return caught.reason;
		if (caught instanceof AccountError) return ErrorCode[caught.code]!;
		throw caught;
	}
	return "no error";
}

const keep = (account: LocalAccount) => (opened.push(account), account);

/** A device with a vault that syncs with the storage, and a second device that got the vault from there. */
async function twoDevices() {
	const laptopFiles = memoryVaultFiles();
	const laptop = keep(await LocalAccount.create(laptopFiles, "Personal", password, costs));
	await laptop.add(login("burrowgate.org"));
	await laptop.startSync(place, password);

	const phoneFiles = memoryVaultFiles();
	const phone = keep(await LocalAccount.download(phoneFiles, place, password));
	await phone.sync();
	return { laptop, laptopFiles, phone, phoneFiles };
}

const failedWith = (account: LocalAccount): string => {
	const status = account.syncStatus;
	return status.state === "failed" ? ((status.error as { reason?: string }).reason ?? "unknown") : status.state;
};

/** What the storage holds, read by somebody who has the master password. */
async function inStorage(secret = password): Promise<string[]> {
	const vault = await VaultFile.open(s3.objects.get("Personal.passky")!, secret);
	return (await vault.decrypt()).entries.map((entry) => entry.website).sort();
}

describe("where a vault is synced to", () => {
	test("is kept in the vault as text, and only what is whole is read back", () => {
		expect(readStorageSettings(writeStorageSettings(place))).toEqual(place);
		expect(validStorageSettings(place)).toBe(true);

		expect(readStorageSettings(null)).toBeNull();
		expect(readStorageSettings("")).toBeNull();
		expect(readStorageSettings("not json")).toBeNull();
		expect(readStorageSettings(JSON.stringify({ ...place, type: "webdav" }))).toBeNull();
		expect(readStorageSettings(JSON.stringify({ type: "s3", ...place, object: "../Personal.passky" }))).toBeNull();
		expect(readStorageSettings(JSON.stringify({ type: "s3", ...place, endpoint: "http://storage.example" }))).toBeNull();
		expect(readStorageSettings(JSON.stringify({ type: "s3", ...place, secretAccessKey: 7 }))).toBeNull();
		const { region: _region, ...partial } = place;
		expect(readStorageSettings(JSON.stringify({ type: "s3", ...partial }))).toBeNull();
	});

	test("names the file after the vault, and a vault after the file", () => {
		expect(defaultObjectName("Personal")).toBe("Personal.passky");
		expect(vaultNameOf("Personal.passky")).toBe("Personal");
		expect(vaultNameOf("vaults/2026/Work vault.passky")).toBe("Work vault");
		expect(vaultNameOf("backup.bin")).toBe("backup.bin");
	});
});

describe("a local vault that syncs with a storage", () => {
	test("puts its file there and keeps where that is inside the vault", async () => {
		const files = memoryVaultFiles();
		const account = keep(await LocalAccount.create(files, "Personal", password, costs));
		await account.add(login("burrowgate.org"));
		expect(account.syncStatus).toEqual({ state: "off" });
		expect(account.storageSettings).toBeNull();
		expect(account.syncedAt).toBeNull();

		await account.startSync(place, password);
		expect(account.storageSettings).toEqual(place);
		expect(account.syncStatus.state).toBe("synced");
		expect(account.syncedAt).not.toBeNull();
		expect(await inStorage()).toEqual(["burrowgate.org"]);

		// The keys of the storage are part of the vault, so neither file shows them.
		for (const text of [files.files.get("Personal")!, s3.objects.get("Personal.passky")!, files.notes.get("Personal")!]) {
			expect(text).not.toContain(place.secretAccessKey);
			expect(text).not.toContain(place.accessKeyId);
			expect(text).not.toContain("burrowgate");
		}
		// The object made for the check is gone again.
		expect([...s3.objects.keys()]).toEqual(["Personal.passky"]);

		// The vault opens again with the setting, and syncs without being told where.
		account.lock();
		expect(account.syncStatus).toEqual({ state: "off" });
		expect(await account.unlock(password)).toBe(true);
		expect(account.syncStatus.state).toBe("waiting");
		await account.add(login("lanternfold.net"));
		expect(await account.sync()).toBe(false);
		expect(await inStorage()).toEqual(["burrowgate.org", "lanternfold.net"]);
	});

	test("is not set up with a wrong master password, wrong settings or a storage that would lose changes", async () => {
		const files = memoryVaultFiles();
		const account = keep(await LocalAccount.create(files, "Personal", password, costs));
		const before = files.files.get("Personal");

		expect(await reason(account.startSync(place, "not the master password"))).toBe("PASSWORD_INCORRECT");
		expect(await reason(account.startSync({ ...place, endpoint: "http://storage.example" }, password))).toBe("invalid-settings");
		expect(await reason(account.startSync({ ...place, object: "a//b" }, password))).toBe("invalid-settings");
		expect(await reason(account.startSync({ ...place, secretAccessKey: "wrong" }, password))).toBe("denied");
		expect(await reason(account.startSync({ ...place, bucket: "no-such-bucket" }, password))).toBe("no-bucket");
		expect(await reason(account.startSync({ ...place, endpoint: "http://127.0.0.1:1" }, password))).toBe("unreachable");

		s3.ignoreConditions = true;
		expect(await reason(account.startSync(place, password))).toBe("unconditional");

		expect(account.storageSettings).toBeNull();
		expect(account.syncStatus).toEqual({ state: "off" });
		expect(files.files.get("Personal")).toBe(before);
		expect(files.notes.size).toBe(0);
		expect(s3.objects.size).toBe(0);
	});

	test("does not take the place of another vault that is already there", async () => {
		const other = keep(await LocalAccount.create(memoryVaultFiles(), "Other", password, costs));
		await other.add(login("other-vault.example"));
		await other.startSync(place, password);
		const theirs = s3.objects.get("Personal.passky");

		const account = keep(await LocalAccount.create(memoryVaultFiles(), "Personal", password, costs));
		expect(await reason(account.startSync(place, password))).toBe("different-vault");
		expect(account.storageSettings).toBeNull();
		expect(s3.objects.get("Personal.passky")).toBe(theirs);
		expect(await reason(account.takeOverPassword(password, place))).toBe("different-vault");
		expect(account.storageSettings).toBeNull();
		expect(s3.objects.get("Personal.passky")).toBe(theirs);
	});

	test("reaches a second device, and the two take in what the other changed", async () => {
		const { laptop, phone, phoneFiles } = await twoDevices();
		expect(await phoneFiles.list()).toEqual(["Personal"]);
		expect(phone.vaultId).toBe(laptop.vaultId);
		expect(phone.storageSettings).toEqual(place);
		expect(websites(phone)).toEqual(["burrowgate.org"]);

		await laptop.add(login("from-laptop.example"));
		await phone.add(login("from-phone.example"));
		const id = phone.entries.find((entry) => entry.website === "burrowgate.org")!.id;
		await phone.removeMany([id]);

		expect(await laptop.sync()).toBe(false);
		expect(await phone.sync()).toBe(true);
		expect(await laptop.sync()).toBe(true);
		for (const device of [laptop, phone]) expect(websites(device)).toEqual(["from-laptop.example", "from-phone.example"]);
		expect(await inStorage()).toEqual(["from-laptop.example", "from-phone.example"]);

		// What was taken in is saved on the device too, not only shown.
		const saved = await VaultFile.open(phoneFiles.files.get("Personal")!, password);
		expect((await saved.decrypt()).entries.map((entry) => entry.website).sort()).toEqual(["from-laptop.example", "from-phone.example"]);

		// Nothing new: one small request, and neither file is written again.
		const [requests, writes] = [s3.requests.length, phoneFiles.writes.length];
		expect(await phone.sync()).toBe(false);
		expect(s3.requests.slice(requests)).toEqual(["GET Personal.passky 304"]);
		expect(phoneFiles.writes.length).toBe(writes);
	});

	test("syncs on its own soon after a change and when it is unlocked", async () => {
		const { laptop, phone } = await twoDevices();
		// The waits that began with the long delay end here, and the next ones are short.
		for (const device of [laptop, phone]) await device.sync();
		LocalAccount.syncDelay = 5;
		const until = async (done: () => boolean | Promise<boolean>) => {
			for (let tries = 0; tries < 400 && !(await done()); tries++) await Bun.sleep(5);
			expect(await done()).toBe(true);
		};

		await laptop.add(login("from-laptop.example"));
		await until(async () => (await inStorage()).includes("from-laptop.example"));

		phone.lock();
		expect(await phone.unlock(password)).toBe(true);
		await until(() => websites(phone).includes("from-laptop.example"));
		expect(phone.syncStatus).toMatchObject({ state: "synced", pulled: true });
	});

	test("tells whoever watches how the sync is going", async () => {
		const { laptop } = await twoDevices();
		const seen: string[] = [];
		const stop = laptop.watchSync(() => seen.push(laptop.syncStatus.state));

		await laptop.sync();
		expect(seen).toEqual(["syncing", "synced"]);

		LocalAccount.storage = () => {
			throw new S3Error("unreachable");
		};
		expect(await reason(laptop.sync())).toBe("unreachable");
		expect(seen).toEqual(["syncing", "synced", "syncing", "failed"]);
		expect(failedWith(laptop)).toBe("unreachable");

		stop();
		await laptop.syncQuietly();
		expect(seen.length).toBe(4);
	});

	test("stays usable while the storage can not be reached, and catches up afterwards", async () => {
		const { laptop, laptopFiles, phone } = await twoDevices();
		LocalAccount.storage = () => {
			throw new S3Error("unreachable");
		};

		await laptop.add(login("made-offline.example"));
		expect(await laptop.syncQuietly()).toBe(false);
		// A refresh still reads the file of the device, and does not fail over the storage.
		await laptop.refresh();
		expect(websites(laptop)).toEqual(["burrowgate.org", "made-offline.example"]);
		expect((await VaultFile.open(laptopFiles.files.get("Personal")!, password)).items.length).toBe(2);
		expect(failedWith(laptop)).toBe("unreachable");

		LocalAccount.storage = s3Opener();
		await laptop.sync();
		await phone.sync();
		expect(websites(phone)).toEqual(["burrowgate.org", "made-offline.example"]);
	});

	test("stops on one device without touching the copy in the storage", async () => {
		const { laptop, laptopFiles, phone } = await twoDevices();
		const stored = s3.objects.get("Personal.passky");

		await laptop.stopSync();
		expect(laptop.storageSettings).toBeNull();
		expect(laptop.syncStatus).toEqual({ state: "off" });
		expect(laptop.syncedAt).toBeNull();
		expect(laptopFiles.notes.size).toBe(0);

		const requests = s3.requests.length;
		await laptop.add(login("only-on-laptop.example"));
		expect(await laptop.sync()).toBe(false);
		await laptop.refresh();
		expect(s3.requests.length).toBe(requests);
		expect(s3.objects.get("Personal.passky")).toBe(stored);

		// The other device goes on, and the first one can join again later.
		await phone.add(login("from-phone.example"));
		await phone.sync();
		expect(phone.storageSettings).toEqual(place);
		await laptop.startSync(place, password);
		await phone.sync();
		for (const device of [laptop, phone]) expect(websites(device)).toEqual(["burrowgate.org", "from-phone.example", "only-on-laptop.example"]);
		expect(phone.storageSettings).toEqual(place);
	});
});

describe("getting a vault from a storage", () => {
	test("keeps nothing that the master password does not open", async () => {
		await twoDevices();
		const files = memoryVaultFiles();

		expect(await reason(LocalAccount.download(files, place, "not the master password"))).toBe("wrong-password");
		expect(await reason(LocalAccount.download(files, { ...place, object: "Nothing.passky" }, password))).toBe("missing");
		expect(await reason(LocalAccount.download(files, { ...place, secretAccessKey: "wrong" }, password))).toBe("denied");
		s3.objects.set("Notes.passky", "not a vault");
		expect(await reason(LocalAccount.download(files, { ...place, object: "Notes.passky" }, password))).toBe("not-a-vault");

		expect(await files.list()).toEqual([]);
		expect(files.notes.size).toBe(0);
	});

	test("gives the vault a free name and tells it where it came from", async () => {
		const { laptop } = await twoDevices();
		const files = memoryVaultFiles();
		keep(await LocalAccount.create(files, "Personal", password, costs));

		// The file was moved in the bucket, so the vault still names the old place.
		s3.objects.set("moved/Personal.passky", s3.objects.get("Personal.passky")!);
		const moved = { ...place, object: "moved/Personal.passky" };
		const account = keep(await LocalAccount.download(files, moved, password));
		expect(account.username).toBe("Personal 2");
		expect(account.vaultId).toBe(laptop.vaultId);
		expect(account.storageSettings).toEqual(moved);
		expect(websites(account)).toEqual(["burrowgate.org"]);

		const named = keep(await LocalAccount.download(files, place, password, "From the laptop"));
		expect(named.username).toBe("From the laptop");
		expect((await files.list()).sort()).toEqual(["From the laptop", "Personal", "Personal 2"]);
	});
});

describe("a new master password for a vault that syncs", () => {
	test("goes to the storage first, and the other device follows with it and loses nothing", async () => {
		const { laptop, laptopFiles, phone, phoneFiles } = await twoDevices();
		await phone.add(login("made-on-phone.example"));
		await phone.sync();
		await phone.add(login("not-yet-synced.example"));

		await laptop.changeMasterPassword(password, newPassword, "", pins, costs);
		expect(laptop.locked).toBe(true);
		// What the phone had synced was taken in before the change, so the new copy has it.
		expect(await inStorage(newPassword)).toEqual(["burrowgate.org", "made-on-phone.example"]);
		await expect(VaultFile.open(s3.objects.get("Personal.passky")!, password)).rejects.toThrow();
		await expect(VaultFile.open(laptopFiles.files.get("Personal")!, password)).rejects.toThrow();
		expect(laptopFiles.writes.at(-1)!.options).toEqual({ forgetBackups: true });

		expect(await reason(phone.sync())).toBe("other-key");
		expect(failedWith(phone)).toBe("other-key");
		expect(websites(phone)).toEqual(["burrowgate.org", "made-on-phone.example", "not-yet-synced.example"]);

		// A password that does not open the copy changes nothing, not even what the last sync said.
		expect(await phone.takeOverPassword("not the master password")).toBe(false);
		expect(await phone.takeOverPassword(password)).toBe(false);
		expect(failedWith(phone)).toBe("other-key");

		expect(await phone.takeOverPassword(newPassword)).toBe(true);
		expect(phone.syncStatus.state).toBe("synced");
		expect(websites(phone)).toEqual(["burrowgate.org", "made-on-phone.example", "not-yet-synced.example"]);
		expect(await phone.verifyMasterPassword(newPassword)).toBe(true);
		expect(await phone.verifyMasterPassword(password)).toBe(false);
		await expect(VaultFile.open(phoneFiles.files.get("Personal")!, password)).rejects.toThrow();
		expect(phoneFiles.writes.at(-1)!.options).toEqual({ forgetBackups: true });
		expect(await inStorage(newPassword)).toEqual(["burrowgate.org", "made-on-phone.example", "not-yet-synced.example"]);

		expect(await laptop.unlock(newPassword)).toBe(true);
		await laptop.sync();
		expect(websites(laptop)).toEqual(["burrowgate.org", "made-on-phone.example", "not-yet-synced.example"]);
		expect(await phone.sync()).toBe(false);
	});

	test("is not set while the storage can not be reached or another device is writing", async () => {
		const { laptop, laptopFiles, phone } = await twoDevices();
		const stored = s3.objects.get("Personal.passky");

		LocalAccount.storage = () => {
			throw new S3Error("unreachable");
		};
		expect(await reason(laptop.changeMasterPassword(password, newPassword, "", pins, costs))).toBe("unreachable");
		LocalAccount.storage = s3Opener();
		expect(laptop.locked).toBe(false);
		expect(await laptop.verifyMasterPassword(password)).toBe(true);
		expect((await VaultFile.open(laptopFiles.files.get("Personal")!, password)).items.length).toBe(1);
		expect(s3.objects.get("Personal.passky")).toBe(stored);

		// Another device writes after this one looked and before it puts the new copy there.
		const real = s3Opener();
		LocalAccount.storage = (settings) => {
			const storage = real(settings);
			let raced = false;
			return {
				...storage,
				async write(text, replaces) {
					if (!raced) {
						raced = true;
						LocalAccount.storage = real;
						await phone.add(login("in-between.example"));
						await phone.sync();
						LocalAccount.storage = () => ({ ...storage, write: this.write });
					}
					return storage.write(text, replaces);
				},
			};
		};
		expect(await reason(laptop.changeMasterPassword(password, newPassword, "", pins, costs))).toBe("changed");
		LocalAccount.storage = real;
		expect(await laptop.verifyMasterPassword(password)).toBe(true);
		expect(await inStorage()).toEqual(["burrowgate.org", "in-between.example"]);

		// The next try takes that in and goes through.
		await laptop.changeMasterPassword(password, newPassword, "", pins, costs);
		expect(await inStorage(newPassword)).toEqual(["burrowgate.org", "in-between.example"]);
	});

	test("is never taken back by an old copy that someone put in the storage", async () => {
		const { laptop, laptopFiles, phone } = await twoDevices();
		const old = s3.objects.get("Personal.passky")!;
		await laptop.changeMasterPassword(password, newPassword, "", pins, costs);
		expect(await laptop.unlock(newPassword)).toBe(true);
		await laptop.add(login("after-the-change.example"));
		await laptop.sync();
		phone.lock();

		// Someone who knows the old master password and can write to the bucket puts the old copy back.
		s3.objects.set("Personal.passky", old);
		expect(await reason(laptop.sync())).toBe("other-key");
		// Asked for the master password of that copy, the owner tries the old one as well.
		expect(await laptop.takeOverPassword("not the master password")).toBe(false);
		expect(await reason(laptop.takeOverPassword(password))).toBe("older-copy");
		expect(failedWith(laptop)).toBe("older-copy");

		// The same with a copy they wrote themselves, with a new key under the old password.
		const forged = await VaultFile.open(old, password);
		await forged.add(login("planted.example"));
		await forged.changePassword(password, costs);
		s3.objects.set("Personal.passky", await forged.seal());
		expect(await reason(laptop.takeOverPassword(password))).toBe("older-copy");

		expect(await laptop.verifyMasterPassword(newPassword)).toBe(true);
		expect(await laptop.verifyMasterPassword(password)).toBe(false);
		expect(websites(laptop)).toEqual(["after-the-change.example", "burrowgate.org"]);
		await expect(VaultFile.open(laptopFiles.files.get("Personal")!, password)).rejects.toThrow();

		// The owner puts the vault of the device in its place, which takes the master password.
		expect(await reason(laptop.replaceStoredCopy(password))).toBe("PASSWORD_INCORRECT");
		await laptop.replaceStoredCopy(newPassword);
		expect(laptop.syncStatus.state).toBe("synced");
		expect(await inStorage(newPassword)).toEqual(["after-the-change.example", "burrowgate.org"]);
		expect(await laptop.sync()).toBe(false);
	});
});
