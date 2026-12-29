import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { KdfPins } from "../src/core/kdf-pins.ts";
import { LocalAccount } from "../src/core/local-account.ts";
import { VaultFilesError } from "../src/core/vault-files.ts";
import {
	FolderError,
	SYNC_SETTING,
	fileNameOf,
	readFolderPlace,
	s3Opener,
	validPlace,
	writeSyncNote,
	type StorageSettings,
} from "../src/core/vault-storage.ts";
import { memoryStore } from "../src/platform/storage.ts";
import { VaultFile, VaultFileError } from "../src/vault-file/index.ts";
import { S3Error, SyncError } from "../src/vault-sync/index.ts";
import { fakeS3 } from "./support/s3.ts";
import { memoryVaultFiles, type MemoryVaultFiles } from "./support/vault-files.ts";
import { memoryFolders, type MemoryFolders } from "./support/vault-folders.ts";

const password = "correct horse battery staple";
const newPassword = "a new and long master password";
const costs = { memory: 19_456, iterations: 2, parallelism: 1 };
const pins = new KdfPins(memoryStore());
const login = (website: string, secret = "4d7f2a9c1e8b") => emptyEntry({ website, username: "ana", password: secret });
const websites = (account: LocalAccount) => account.entries.map((entry) => entry.website).sort();
/** The file as both devices see it. The program that carries the folder is not part of the test. */
const place = { path: "/Users/ana/Dropbox/Passky/Personal.passky" };

const s3 = fakeS3();
const opened: LocalAccount[] = [];
let folders: MemoryFolders;

afterAll(() => s3.stop());
beforeEach(() => {
	folders = memoryFolders();
	s3.objects.clear();
	s3.requests.length = 0;
	LocalAccount.storage = s3Opener(null, folders.open);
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
		if (caught instanceof FolderError) return "folder";
		throw caught;
	}
	return "no error";
}

const keep = (account: LocalAccount) => (opened.push(account), account);
/** How many items the copy in the folder holds. */
const inFolder = async (opens = password) => (await VaultFile.open(folders.files.get(place.path)!, opens)).items.length;

/** A device with a vault that syncs through the folder, and a second device that opened the file from there. */
async function two() {
	const laptopFiles = memoryVaultFiles();
	const laptop = keep(await LocalAccount.create(laptopFiles, "Personal", password, costs));
	await laptop.add(login("burrowgate.org"));
	await laptop.startSync(place, password);
	const desktopFiles = memoryVaultFiles();
	const desktop = keep(await LocalAccount.download(desktopFiles, place, password));
	return { laptop, laptopFiles, desktop, desktopFiles };
}

describe("a place in a folder", () => {
	test("is a full path to a vault file", () => {
		expect(validPlace(place)).toBe(true);
		expect(validPlace({ path: "C:\\Users\\ana\\Dropbox\\Personal.passky" })).toBe(true);
		for (const path of ["", ".passky", "/Users/ana/Dropbox/.passky", "/Users/ana/notes.txt", `/x/${"a".repeat(5000)}.passky`, "/x/a\0.passky"])
			expect(validPlace({ path })).toBe(false);
		expect(fileNameOf(place.path)).toBe("Personal.passky");
		expect(fileNameOf("C:\\Users\\ana\\Dropbox\\Work.passky")).toBe("Work.passky");
	});

	test("is kept by the device in its note, for this vault only", () => {
		const note = writeSyncNote("vault-1", place, { base: "b", tag: "t" });
		expect(readFolderPlace(note, "vault-1")).toEqual(place);
		expect(readFolderPlace(note, "vault-2")).toBeNull();
		expect(readFolderPlace(null, "vault-1")).toBeNull();
		expect(readFolderPlace("{", "vault-1")).toBeNull();
		// The note of an S3 storage names no folder, and a note that was changed by hand is not followed.
		expect(readFolderPlace(writeSyncNote("vault-1", { ...s3.settings, object: "Personal.passky" }, { base: "b", tag: "t" }), "vault-1")).toBeNull();
		expect(readFolderPlace(JSON.stringify({ ...JSON.parse(note), folder: "/etc/other.passky" }), "vault-1")).toBeNull();
		expect(readFolderPlace(JSON.stringify({ ...JSON.parse(note), folder: "/etc/passwd", place: "folder\n/etc/passwd" }), "vault-1")).toBeNull();
	});
});

describe("the sync of a local vault through a folder", () => {
	test("puts an encrypted copy in the folder, and keeps where that is on the device and not in the vault", async () => {
		const files = memoryVaultFiles();
		const account = keep(await LocalAccount.create(files, "Personal", password, costs));
		await account.add(login("burrowgate.org"));
		expect(account.syncPlace).toBeNull();

		await account.startSync(place, password);
		expect(account.syncPlace).toEqual(place);
		expect(account.syncStatus.state).toBe("synced");
		const copy = folders.files.get(place.path)!;
		expect(copy).not.toContain("burrowgate");
		const inFolder = await VaultFile.open(copy, password);
		expect(inFolder.items.length).toBe(1);
		// Every device has the folder somewhere else, so the vault itself does not say where it is.
		expect(inFolder.setting(SYNC_SETTING)).toBeNull();
		expect(account.storageSettings).toBeNull();
		expect(copy).not.toContain("Dropbox");
		expect(readFolderPlace(files.notes.get("Personal")!, account.vaultId)).toEqual(place);
	});

	test("is not set up with a wrong master password or where the device has no folders", async () => {
		const account = keep(await LocalAccount.create(memoryVaultFiles(), "Personal", password, costs));
		await expect(account.startSync(place, "not the password")).rejects.toThrow();
		expect(await reason(account.startSync({ path: "/Users/ana/notes.txt" }, password))).toBe("invalid-settings");
		LocalAccount.storage = s3Opener();
		expect(await reason(account.startSync(place, password))).toBe("invalid-settings");
		expect(account.syncPlace).toBeNull();
		expect(folders.files.size).toBe(0);
	});

	test("is not started when the device can not keep where the folder is", async () => {
		const files = memoryVaultFiles();
		const account = keep(await LocalAccount.create(files, "Personal", password, costs));
		const writeSync = files.writeSync;
		files.writeSync = async () => {
			throw new VaultFilesError("failed", "No space left on device");
		};
		expect(await reason(account.startSync(place, password))).toBe("failed");
		expect(account.syncPlace).toBeNull();
		expect(account.syncStatus.state).toBe("off");
		files.writeSync = writeSync;
		await account.startSync(place, password);
		expect(account.syncPlace).toEqual(place);
	});

	test("reaches a second device, and the two take in what the other changed", async () => {
		const { laptop, desktop, desktopFiles } = await two();
		expect(desktop.username).toBe("Personal");
		expect(desktop.vaultId).toBe(laptop.vaultId);
		expect(desktop.syncPlace).toEqual(place);
		expect(websites(desktop)).toEqual(["burrowgate.org"]);
		expect(readFolderPlace(desktopFiles.notes.get("Personal")!, desktop.vaultId)).toEqual(place);

		await laptop.add(login("from-laptop.example"));
		await desktop.add(login("from-desktop.example"));
		const shared = laptop.entries.find((entry) => entry.website === "burrowgate.org")!;
		await laptop.update(shared.id, { ...shared, password: "Changed-First-1" });
		await Bun.sleep(5);
		const theirs = desktop.entries.find((entry) => entry.website === "burrowgate.org")!;
		await desktop.update(theirs.id, { ...theirs, password: "Changed-Later-2" });

		await laptop.sync();
		expect(await desktop.sync()).toBe(true);
		expect(await laptop.sync()).toBe(true);
		for (const device of [laptop, desktop]) {
			expect(websites(device)).toEqual(["burrowgate.org", "from-desktop.example", "from-laptop.example"]);
			// Both changed the same login. The later change is the one that stays.
			expect(device.entries.find((entry) => entry.website === "burrowgate.org")!.password).toBe("Changed-Later-2");
		}
		// With nothing new, the file is read and left alone.
		const before = folders.files.get(place.path);
		expect(await laptop.sync()).toBe(false);
		expect(folders.files.get(place.path)).toBe(before);
	});

	test("goes on after the vault was locked, closed and opened again", async () => {
		const { laptop, laptopFiles, desktop } = await two();
		laptop.lock();
		expect(laptop.syncPlace).toBeNull();
		expect(laptop.syncStatus.state).toBe("off");
		await desktop.add(login("while-locked.example"));
		await desktop.sync();

		expect(await laptop.unlock(password)).toBe(true);
		expect(laptop.syncPlace).toEqual(place);
		expect(await laptop.sync()).toBe(true);
		expect(websites(laptop)).toContain("while-locked.example");

		laptop.lock();
		const again = keep(await LocalAccount.open(laptopFiles, "Personal", password));
		expect(again.syncPlace).toEqual(place);
		await again.add(login("after-restart.example"));
		await again.sync();
		await desktop.sync();
		expect(websites(desktop)).toContain("after-restart.example");
	});

	test("syncs on its own soon after a change", async () => {
		const { laptop, desktop } = await two();
		LocalAccount.syncDelay = 5;
		await laptop.add(login("soon.example"));
		const started = Date.now();
		while ((await VaultFile.open(folders.files.get(place.path)!, password)).items.length < 2) {
			if (Date.now() - started > 5_000) throw new Error("timed out");
			await Bun.sleep(10);
		}
		LocalAccount.syncDelay = 3_600_000;
		await desktop.sync();
		expect(websites(desktop)).toContain("soon.example");
	});

	test("stays usable while the folder is gone, and catches up when it is back", async () => {
		const { laptop, desktop } = await two();
		folders.unplugged = true;
		await laptop.add(login("without-the-folder.example"));
		expect(await reason(laptop.sync())).toBe("folder");
		expect(laptop.syncStatus.state).toBe("failed");
		expect(await laptop.syncQuietly()).toBe(false);
		expect(websites(laptop)).toContain("without-the-folder.example");

		folders.unplugged = false;
		await laptop.sync();
		expect(laptop.syncStatus.state).toBe("synced");
		await desktop.sync();
		expect(websites(desktop)).toContain("without-the-folder.example");
	});

	test("loses nothing when an old copy of the file comes back, or the file is deleted", async () => {
		const { laptop, desktop } = await two();
		const old = folders.files.get(place.path)!;
		await laptop.add(login("newer.example"));
		const removed = laptop.entries.find((entry) => entry.website === "burrowgate.org")!;
		await laptop.removeMany([removed.id]);
		await laptop.sync();
		await desktop.sync();

		// The program that carries the folder brings back the file from before, as after a conflict or a restore.
		folders.files.set(place.path, old);
		await laptop.sync();
		expect(websites(laptop)).toEqual(["newer.example"]);
		expect(await inFolder()).toBe(1);

		folders.files.delete(place.path);
		await desktop.sync();
		expect(websites(desktop)).toEqual(["newer.example"]);
		expect(await inFolder()).toBe(1);
	});

	test("does not touch a file that is another vault or no vault", async () => {
		const account = keep(await LocalAccount.create(memoryVaultFiles(), "Personal", password, costs));
		const other = keep(await LocalAccount.create(memoryVaultFiles(), "Other", password, costs));
		await other.startSync(place, password);
		const theirs = folders.files.get(place.path);

		expect(await reason(account.startSync(place, password))).toBe("different-vault");
		expect(folders.files.get(place.path)).toBe(theirs);
		expect(account.syncPlace).toBeNull();

		folders.files.set(place.path, "holiday photos");
		expect(await reason(account.startSync(place, password))).toBe("not-a-vault");
		expect(folders.files.get(place.path)).toBe("holiday photos");
		await expect(LocalAccount.download(memoryVaultFiles(), place, password)).rejects.toThrow();
		await expect(LocalAccount.download(memoryVaultFiles(), { path: "/Users/ana/Dropbox/Passky/Nothing.passky" }, password)).rejects.toThrow();
	});

	test("opens only with the master password, and keeps nothing on the device when it does not", async () => {
		await two();
		const files = memoryVaultFiles();
		await expect(LocalAccount.download(files, place, "not the password")).rejects.toThrow();
		expect(await files.list()).toEqual([]);
		expect(files.notes.size).toBe(0);
	});

	test("carries a new master password to the other device, which asks for it and loses nothing", async () => {
		const { laptop, desktop } = await two();
		await desktop.add(login("before-the-change.example"));
		await desktop.sync();
		await laptop.changeMasterPassword(password, newPassword, "", pins, costs);
		expect(laptop.locked).toBe(true);
		expect(await inFolder(newPassword)).toBe(2);
		await expect(VaultFile.open(folders.files.get(place.path)!, password)).rejects.toThrow();

		await desktop.add(login("after-the-change.example"));
		expect(await reason(desktop.sync())).toBe("other-key");
		expect(await desktop.takeOverPassword("not the password")).toBe(false);
		expect(await desktop.takeOverPassword(newPassword)).toBe(true);
		expect(websites(desktop)).toEqual(["after-the-change.example", "before-the-change.example", "burrowgate.org"]);
		expect(desktop.syncPlace).toEqual(place);

		expect(await laptop.unlock(newPassword)).toBe(true);
		await laptop.sync();
		expect(websites(laptop)).toEqual(websites(desktop));
	});

	test("does not change the master password while the folder is gone", async () => {
		const { laptop, laptopFiles } = await two();
		const before = laptopFiles.files.get("Personal");
		folders.unplugged = true;
		expect(await reason(laptop.changeMasterPassword(password, newPassword, "", pins, costs))).toBe("folder");
		expect(laptopFiles.files.get("Personal")).toBe(before);
		expect(laptop.locked).toBe(false);
		laptop.lock();
		expect(await laptop.unlock(password)).toBe(true);
	});

	test("is not taken back to an old master password by a file that someone put in the folder", async () => {
		const { laptop, desktop } = await two();
		const old = folders.files.get(place.path)!;
		await laptop.changeMasterPassword(password, newPassword, "", pins, costs);
		expect(await desktop.takeOverPassword(newPassword)).toBe(true);
		await desktop.add(login("kept.example"));
		await desktop.sync();

		// Someone who knows the old master password and can write to the folder puts the old file back.
		folders.files.set(place.path, old);
		expect(await reason(desktop.sync())).toBe("other-key");
		expect(await reason(desktop.takeOverPassword(password))).toBe("older-copy");
		expect(websites(desktop)).toContain("kept.example");
		await desktop.replaceStoredCopy(newPassword);
		expect((await VaultFile.open(folders.files.get(place.path)!, newPassword)).items.length).toBe(2);
		expect(desktop.syncPlace).toEqual(place);
	});

	test("stops on one device and leaves the file and the other device alone", async () => {
		const { laptop, laptopFiles, desktop } = await two();
		const copy = folders.files.get(place.path);
		await laptop.stopSync();
		expect(laptop.syncPlace).toBeNull();
		expect(laptop.syncStatus.state).toBe("off");
		expect(laptopFiles.notes.has("Personal")).toBe(false);
		expect(folders.files.get(place.path)).toBe(copy);

		await laptop.add(login("not-synced.example"));
		expect(await laptop.sync()).toBe(false);
		await desktop.sync();
		expect(websites(desktop)).toEqual(["burrowgate.org"]);
		laptop.lock();
		expect(await laptop.unlock(password)).toBe(true);
		expect(laptop.syncPlace).toBeNull();
	});

	test("comes before the storage that the vault names for all its devices, and gives way when that is set again", async () => {
		const storage: StorageSettings = { ...s3.settings, object: "Personal.passky" };
		const files = memoryVaultFiles();
		const account = keep(await LocalAccount.create(files, "Personal", password, costs));
		await account.startSync(storage, password);
		expect(account.syncPlace).toEqual(storage);

		await account.startSync(place, password);
		expect(account.syncPlace).toEqual(place);
		// The other devices of the vault still find the storage in it.
		expect(account.storageSettings).toEqual(storage);
		const requests = s3.requests.length;
		await account.add(login("through-the-folder.example"));
		await account.sync();
		expect(s3.requests.length).toBe(requests);
		expect((await VaultFile.open(folders.files.get(place.path)!, password)).items.length).toBe(1);

		await account.startSync(storage, password);
		expect(account.syncPlace).toEqual(storage);
		expect(readFolderPlace(files.notes.get("Personal")!, account.vaultId)).toBeNull();
		account.lock();
		expect(await account.unlock(password)).toBe(true);
		expect(account.syncPlace).toEqual(storage);
	});

	test("never runs inside AutoFill", async () => {
		const { laptopFiles } = await two();
		const requests = folders.requests.length;
		const filling = keep(await LocalAccount.open(Object.assign(laptopFiles, { offline: true }), "Personal", password));
		expect(filling.syncStatus.state).toBe("off");
		await filling.add(login("while-filling.example"));
		expect(await filling.sync()).toBe(false);
		expect(folders.requests.length).toBe(requests);
	});
});

describe("deleting a local vault that syncs", () => {
	test("leaves the copy in the folder unless it is asked to go too", async () => {
		const { laptop, laptopFiles, desktop, desktopFiles } = await two();
		await laptop.deleteAccount(pins, password);
		expect(await laptopFiles.list()).toEqual([]);
		expect(folders.files.has(place.path)).toBe(true);

		await expect(desktop.deleteAccount(pins, "not the password", { storedCopy: true })).rejects.toThrow();
		expect(folders.files.has(place.path)).toBe(true);
		await desktop.deleteAccount(pins, password, { storedCopy: true });
		expect(await desktopFiles.list()).toEqual([]);
		expect(folders.files.has(place.path)).toBe(false);
	});

	test("deletes nothing when the copy in the folder can not be deleted", async () => {
		const { laptop, laptopFiles } = await two();
		folders.unplugged = true;
		expect(await reason(laptop.deleteAccount(pins, password, { storedCopy: true }))).toBe("folder");
		expect(await laptopFiles.list()).toEqual(["Personal"]);
		expect(laptop.locked).toBe(false);
	});

	test("deletes the copy in an S3 storage when asked, and only then", async () => {
		const storage: StorageSettings = { ...s3.settings, object: "Personal.passky" };
		const files = memoryVaultFiles();
		const account = keep(await LocalAccount.create(files, "Personal", password, costs));
		await account.startSync(storage, password);
		const second = keep(await LocalAccount.download(memoryVaultFiles(), storage, password));

		await second.deleteAccount(pins, password);
		expect(s3.objects.has("Personal.passky")).toBe(true);
		await account.deleteAccount(pins, password, { storedCopy: true });
		expect(s3.objects.has("Personal.passky")).toBe(false);
		expect(await files.list()).toEqual([]);
	});

	test("has no copy to delete for a vault that syncs nowhere", async () => {
		const files = memoryVaultFiles();
		const account = keep(await LocalAccount.create(files, "Personal", password, costs));
		await account.deleteAccount(pins, password, { storedCopy: true });
		expect(await files.list()).toEqual([]);
		expect(folders.requests).toEqual([]);
	});
});
