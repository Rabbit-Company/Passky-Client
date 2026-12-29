import { describe, expect, test } from "bun:test";
import { ErrorCode, emptyEntry, type Entry } from "@rabbit-company/passky-api";

import { AccountError } from "../src/core/account.ts";
import { restore } from "../src/core/connect.ts";
import { KdfPins } from "../src/core/kdf-pins.ts";
import { LocalAccount } from "../src/core/local-account.ts";
import { lockedSnapshot, matchesSnapshotKeys, snapshotKeys } from "../src/core/snapshot-lock.ts";
import { SnapshotError } from "../src/core/snapshot.ts";
import { LOCAL_SERVER, VaultFilesError, freeVaultName, validVaultName } from "../src/core/vault-files.ts";
import { memoryStore } from "../src/platform/storage.ts";
import { VaultFile, VaultFileError } from "../src/vault-file/index.ts";
import { memoryVaultFiles, type MemoryVaultFiles } from "./support/vault-files.ts";

const password = "correct horse battery staple";
const costs = { memory: 19_456, iterations: 2, parallelism: 1 };
const pins = new KdfPins(memoryStore());

const login = (website: string, secret = "4d7f2a9c1e8b", more: Partial<Entry> = {}) => emptyEntry({ website, username: "ana", password: secret, ...more });
const websites = (account: LocalAccount) => account.entries.map((entry) => entry.website).sort();

async function reason(work: Promise<unknown>): Promise<string> {
	try {
		await work;
	} catch (caught) {
		if (caught instanceof VaultFileError || caught instanceof VaultFilesError) return caught.reason;
		if (caught instanceof AccountError) return ErrorCode[caught.code]!;
		throw caught;
	}
	return "no error";
}

async function vault(files: MemoryVaultFiles = memoryVaultFiles(), name = "Personal") {
	return { files, account: await LocalAccount.create(files, name, password, costs) };
}

/** What the file holds, read by somebody who only has the file and the master password. */
async function onDisk(files: MemoryVaultFiles, name = "Personal", secret = password) {
	const opened = await VaultFile.open(files.files.get(name)!, secret);
	return (await opened.decrypt()).entries.map((entry) => entry.website).sort();
}

describe("a local vault", () => {
	test("is made as a file that only the master password opens", async () => {
		const { files, account } = await vault();
		expect(account.local).toBe(true);
		expect(account.server).toBe(LOCAL_SERVER);
		expect(account.username).toBe("Personal");
		expect(account.locked).toBe(false);
		expect(account.profile.maxPasswords).toBeNull();
		expect(account.supportsSharing).toBe(false);
		// No server it could be behind, so there is no sync time to show.
		expect(account.syncedAt).toBeNull();
		expect(await files.list()).toEqual(["Personal"]);

		await account.add(login("burrowgate.org"));
		await account.add(login("lanternfold.net", "Another-Secret-2"));
		expect(websites(account)).toEqual(["burrowgate.org", "lanternfold.net"]);
		expect(await onDisk(files)).toEqual(["burrowgate.org", "lanternfold.net"]);
		// Nothing of the vault is readable in the file.
		expect(files.files.get("Personal")).not.toContain("burrowgate");

		const again = await LocalAccount.open(files, "Personal", password);
		expect(again.vaultId).toBe(account.vaultId);
		expect(websites(again)).toEqual(["burrowgate.org", "lanternfold.net"]);
		expect(again.entries.find((entry) => entry.website === "lanternfold.net")!.password).toBe("Another-Secret-2");

		expect(await reason(LocalAccount.open(files, "Personal", "not the password"))).toBe("wrong-password");
		expect(await reason(LocalAccount.open(files, "Other", password))).toBe("missing");
		expect(await reason(LocalAccount.create(files, "Personal", password, costs))).toBe("exists");
		expect(await reason(LocalAccount.create(files, "../escape", password, costs))).toBe("invalid-name");
		expect(await reason(LocalAccount.create(files, "Empty", "", costs))).toBe("no-password");
		expect(await files.list()).toEqual(["Personal"]);
	});

	test("saves every change at once", async () => {
		const { files, account } = await vault();
		await account.add(login("burrowgate.org"));
		const id = account.entries[0]!.id;

		await account.update(id, { ...login("burrowgate.org", "New-Secret-3"), folder: "Work" });
		expect(account.entries[0]!.password).toBe("New-Secret-3");
		// The old password of a login is kept in its history, as in a Passky account.
		expect(account.entries[0]!.data).toContain("4d7f2a9c1e8b");

		await account.setFavorite(id, true);
		await account.moveToFolder(id, "Home");
		const saved = await LocalAccount.open(files, "Personal", password);
		expect(saved.entries[0]).toMatchObject({ website: "burrowgate.org", password: "New-Secret-3", folder: "Home", favorite: true });

		// A change that changes nothing writes nothing.
		const writes = files.writes.length;
		await account.update(id, { ...saved.entries[0]!, id: undefined } as unknown as Entry);
		expect(files.writes.length).toBe(writes);
	});

	test("moves items to Recently deleted and removes them for good with one save", async () => {
		const { files, account } = await vault();
		for (const website of ["a.example", "b.example", "c.example"]) await account.add(login(website));
		const [first, second] = account.entries.map((entry) => entry.id);

		await account.moveToDeleted(first!);
		await account.moveToDeleted(second!);
		expect(websites(account)).toEqual(["c.example"]);
		expect(account.deletedEntries.length).toBe(2);

		await account.restoreDeleted(first!);
		expect(websites(account)).toEqual(["a.example", "c.example"]);

		await account.moveToDeleted(first!);
		const writes = files.writes.length;
		await account.emptyDeleted();
		expect(files.writes.length).toBe(writes + 1);
		expect(account.deletedEntries.length).toBe(0);
		expect(await onDisk(files)).toEqual(["c.example"]);

		expect(await reason(account.removeAll("not the password"))).toBe("PASSWORD_INCORRECT");
		await account.removeAll(password);
		expect(account.entries.length).toBe(0);
		expect(await onDisk(files)).toEqual([]);
	});

	test("imports many items with one save and keeps their times", async () => {
		const { files, account } = await vault();
		const writes = files.writes.length;
		const result = await account.import([
			{ ...login("old.example"), createdAt: "2020-01-02T03:04:05.000Z", updatedAt: "2021-01-02T03:04:05.000Z" },
			{ ...login("new.example") },
			// A password this long does not fit the rules, so this one is left out.
			{ ...emptyEntry({ website: "broken.example" }), password: "x".repeat(100_000) },
		]);
		expect(result).toEqual({ imported: 2, failed: 1 });
		expect(files.writes.length).toBe(writes + 1);
		expect(account.entries.find((entry) => entry.website === "old.example")!.createdAt).toBe("2020-01-02T03:04:05.000Z");
		expect(await onDisk(files)).toEqual(["new.example", "old.example"]);
	});

	test("forgets its keys when it locks and opens again with the password", async () => {
		const { files, account } = await vault();
		await account.add(login("burrowgate.org"));
		const keys = snapshotKeys(account.snapshot());
		expect(matchesSnapshotKeys(account.snapshot(), keys)).toBe(true);

		account.lock();
		expect(account.locked).toBe(true);
		expect(account.entries.length).toBe(0);
		expect(account.encryptedEntries().length).toBe(0);
		// Besides who it is, the snapshot only names the version of the file, which says nothing of what is in it.
		expect(account.snapshot()).toEqual({ kind: "local", name: "Personal", id: account.vaultId, keys: null, version: (await files.read("Personal"))!.version });
		expect(matchesSnapshotKeys(account.snapshot(), keys)).toBe(false);
		expect(await reason(account.add(login("locked.example")))).toBe("locked");
		expect(files.files.size).toBe(1);

		expect(await account.verifyMasterPassword("not the password")).toBe(false);
		expect(await account.verifyMasterPassword(password)).toBe(true);
		expect(await account.unlock("not the password")).toBe(false);
		expect(account.locked).toBe(true);
		expect(await account.unlock(password)).toBe(true);
		expect(websites(account)).toEqual(["burrowgate.org"]);

		// The key a keystore holds for fingerprint unlock opens it too, and no other key does.
		account.lock();
		expect(await account.unlockWith({ vaultKey: btoa("x".repeat(32)) })).toBe(false);
		expect(await account.unlockWith({ vaultKey: "not base64 !" })).toBe(false);
		expect(await account.unlockWith(null)).toBe(false);
		expect(account.locked).toBe(true);
		expect(await account.unlockWith(keys)).toBe(true);
		expect(websites(account)).toEqual(["burrowgate.org"]);
	});

	test("comes back from a saved session, which holds no items", async () => {
		const { files, account } = await vault();
		await account.add(login("burrowgate.org"));
		const snapshot = account.snapshot();
		expect(JSON.stringify(snapshot)).not.toContain("stored");
		expect(Object.keys(snapshot).sort()).toEqual(["id", "keys", "kind", "name", "version"]);
		expect(snapshot.version).toBe((await files.read("Personal"))!.version);

		const unlocked = (await restore(snapshot, null, undefined, files)) as LocalAccount;
		expect(unlocked.locked).toBe(false);
		expect(websites(unlocked)).toEqual(["burrowgate.org"]);

		const locked = (await restore(lockedSnapshot(snapshot), null, undefined, files)) as LocalAccount;
		expect(locked.locked).toBe(true);
		expect(locked.entries.length).toBe(0);
		expect(await locked.unlock(password)).toBe(true);
		expect(websites(locked)).toEqual(["burrowgate.org"]);

		// Without the files, without the file, or with another vault under the name, there is nothing to come back to.
		await expect(restore(snapshot, null, undefined, null)).rejects.toBeInstanceOf(SnapshotError);
		await expect(restore({ ...snapshot, name: "../escape" }, null, undefined, files)).rejects.toBeInstanceOf(SnapshotError);
		await expect(restore({ ...snapshot, id: "AAAAAAAAAAAAAAAAAAAAAA" }, null, undefined, files)).rejects.toBeInstanceOf(SnapshotError);
		await files.remove("Personal");
		await expect(restore(snapshot, null, undefined, files)).rejects.toBeInstanceOf(SnapshotError);
	});

	test("gets a new master password, which locks it and removes the earlier copies", async () => {
		const { files, account } = await vault();
		await account.add(login("burrowgate.org"));
		await account.add(login("lanternfold.net"));
		const oldKeys = snapshotKeys(account.snapshot());
		const before = files.files.get("Personal")!;
		expect(files.kept.get("Personal")!.length).toBe(2);

		expect(await reason(account.changeMasterPassword("not the password", "a new and long master password", "", pins, costs))).toBe("PASSWORD_INCORRECT");
		await account.changeMasterPassword(password, "a new and long master password", "", pins, costs);
		expect(account.locked).toBe(true);
		expect(files.kept.has("Personal")).toBe(false);
		expect(files.writes.at(-1)!.options).toEqual({ forgetBackups: true });

		expect(await account.unlock(password)).toBe(false);
		expect(await account.unlockWith(oldKeys)).toBe(false);
		expect(await account.unlock("a new and long master password")).toBe(true);
		expect(websites(account)).toEqual(["burrowgate.org", "lanternfold.net"]);
		expect(await reason(VaultFile.open(files.files.get("Personal")!, password))).toBe("wrong-password");
		// The file from before still opens with the old password, which is why its copies are removed.
		expect((await VaultFile.open(before, password)).items.length).toBe(2);

		// A session saved before the change comes back locked and asks for the password.
		const stale = (await restore({ kind: "local", name: "Personal", id: account.vaultId, keys: oldKeys as never }, null, undefined, files)) as LocalAccount;
		expect(stale.locked).toBe(true);
	});

	test("goes back to an earlier copy that the device kept, and forward again", async () => {
		const { files, account } = await vault();
		await account.add(login("burrowgate.org"));
		await account.add(login("lanternfold.net"));
		const id = account.entries.find((entry) => entry.website === "burrowgate.org")!.id;
		await account.update(id, login("burrowgate.org", "Changed-Later-2"));
		await account.remove(account.entries.find((entry) => entry.website === "lanternfold.net")!.id);

		// One copy for every save but the last: the empty vault, then one login, two logins, the changed password.
		const versions = await account.versions();
		expect(versions.map((version) => version.items)).toEqual([2, 2, 1, 0]);
		expect(versions.every((version) => Number.isFinite(version.savedAt))).toBe(true);
		expect(versions.map((version) => version.time)).toEqual([...versions.map((version) => version.time)].sort((a, b) => b - a));

		expect(await reason(account.restoreVersion(versions[1]!.time, "not the password"))).toBe("PASSWORD_INCORRECT");
		expect(await reason(account.restoreVersion(12345, password))).toBe("missing");
		expect(websites(account)).toEqual(["burrowgate.org"]);

		await account.restoreVersion(versions[1]!.time, password);
		expect(websites(account)).toEqual(["burrowgate.org", "lanternfold.net"]);
		expect(account.entries.find((entry) => entry.id === id)!.password).toBe("4d7f2a9c1e8b");
		expect(await onDisk(files)).toEqual(["burrowgate.org", "lanternfold.net"]);

		// The vault from before going back is the newest copy now, so going back can be undone.
		const after = await account.versions();
		expect(after.length).toBe(5);
		await account.restoreVersion(after[0]!.time, password);
		expect(websites(account)).toEqual(["burrowgate.org"]);
		expect(account.entries[0]!.password).toBe("Changed-Later-2");
		expect(await onDisk(files)).toEqual(["burrowgate.org"]);

		// A copy that is damaged, or that belongs to another vault, is not offered.
		const other = await LocalAccount.create(files, "Other", password, costs);
		await other.add(login("other.example"));
		files.kept.get("Personal")!.push({ time: 1, text: "not a vault" }, { time: 2, text: files.kept.get("Other")![0]!.text });
		expect((await account.versions()).length).toBe(6);

		account.lock();
		expect(await reason(account.versions())).toBe("locked");
	});

	test("goes back to what the file holds when a save fails", async () => {
		const { files, account } = await vault();
		await account.add(login("burrowgate.org"));
		const id = account.entries[0]!.id;
		const saved = files.files.get("Personal");

		files.failWrites(1);
		expect(await reason(account.add(login("lost.example")))).toBe("failed");
		expect(websites(account)).toEqual(["burrowgate.org"]);
		expect(files.files.get("Personal")).toBe(saved);

		files.failWrites(1);
		expect(await reason(account.update(id, login("burrowgate.org", "Never-Saved-9")))).toBe("failed");
		expect(account.entries[0]!.password).toBe("4d7f2a9c1e8b");

		files.failWrites(1);
		expect(await reason(account.remove(id))).toBe("failed");
		expect(websites(account)).toEqual(["burrowgate.org"]);

		// A failed change of the master password leaves the old one working, in memory and in the file.
		files.failWrites(1);
		expect(await reason(account.changeMasterPassword(password, "a new and long master password", "", pins, costs))).toBe("failed");
		expect(account.locked).toBe(false);
		expect(await account.verifyMasterPassword(password)).toBe(true);
		expect(await onDisk(files)).toEqual(["burrowgate.org"]);

		// The next change saves as if nothing had happened.
		await account.add(login("kept.example"));
		expect(await onDisk(files)).toEqual(["burrowgate.org", "kept.example"]);
		expect(websites(account)).toEqual(["burrowgate.org", "kept.example"]);
	});

	test("keeps the changes of two windows that have the same vault open", async () => {
		const { files, account: first } = await vault();
		await first.add(login("shared.example"));
		const second = await LocalAccount.open(files, "Personal", password);
		const shared = first.entries[0]!.id;

		await first.add(login("first.example"));
		// The second window still has the file from before, so its save is refused, takes in the other change and saves again.
		await second.add(login("second.example"));
		expect(websites(second)).toEqual(["first.example", "second.example", "shared.example"]);
		expect(await onDisk(files)).toEqual(["first.example", "second.example", "shared.example"]);

		expect(websites(first)).toEqual(["first.example", "shared.example"]);
		await first.refresh();
		expect(websites(first)).toEqual(["first.example", "second.example", "shared.example"]);

		// One window deletes an item for good, the other changes something else: the deletion holds.
		await second.remove(shared);
		await first.setFavorite(first.entries.find((entry) => entry.website === "first.example")!.id, true);
		expect(websites(first)).toEqual(["first.example", "second.example"]);
		await second.refresh();
		expect(websites(second)).toEqual(["first.example", "second.example"]);
		expect(second.entries.find((entry) => entry.website === "first.example")!.favorite).toBe(true);

		// Nothing to take in means nothing to write.
		const writes = files.writes.length;
		await first.refresh();
		await second.refresh();
		expect(files.writes.length).toBe(writes);
	});

	test("notices a master password that was changed in another window", async () => {
		const { files, account: first } = await vault();
		await first.add(login("burrowgate.org"));
		const second = await LocalAccount.open(files, "Personal", password);

		await first.changeMasterPassword(password, "a new and long master password", "", pins, costs);
		expect(await reason(second.refresh())).toBe("INVALID_TOKEN");
		// Its change is refused too, and nothing is written over the file with the new password.
		const saved = files.files.get("Personal");
		expect(await reason(second.add(login("late.example")))).toBe("wrong-password");
		expect(files.files.get("Personal")).toBe(saved);
	});

	test("writes the file again when it was deleted behind its back", async () => {
		const { files, account } = await vault();
		await account.add(login("burrowgate.org"));
		files.files.delete("Personal");

		await account.add(login("lanternfold.net"));
		expect(await onDisk(files)).toEqual(["burrowgate.org", "lanternfold.net"]);

		files.files.delete("Personal");
		await account.refresh();
		expect(await onDisk(files)).toEqual(["burrowgate.org", "lanternfold.net"]);
	});

	test("refuses another vault that took the place of its file", async () => {
		const { files, account } = await vault();
		const other = await LocalAccount.create(files, "Other", password, costs);
		await other.add(login("other.example"));
		files.saveOutside("Personal", files.files.get("Other")!);

		expect(await reason(account.add(login("burrowgate.org")))).not.toBe("no error");
		expect(await onDisk(files)).toEqual(["other.example"]);
		account.lock();
		expect(await reason(account.unlock(password))).toBe("different-vault");
	});

	test("runs changes made at the same time one after another", async () => {
		const { files, account } = await vault();
		await Promise.all(["a.example", "b.example", "c.example", "d.example"].map((website) => account.add(login(website))));
		expect(websites(account)).toEqual(["a.example", "b.example", "c.example", "d.example"]);
		expect(await onDisk(files)).toEqual(["a.example", "b.example", "c.example", "d.example"]);
	});

	test("takes in a vault file from another computer only when the password opens it", async () => {
		const elsewhere = await vault(memoryVaultFiles(), "Laptop");
		await elsewhere.account.add(login("burrowgate.org"));
		const text = elsewhere.account.backupFile();
		expect(text.name).toBe("Laptop.passky");
		expect(text.content).toBe(elsewhere.files.files.get("Laptop")!);

		const { files } = await vault(memoryVaultFiles(), "Laptop");
		expect(await reason(LocalAccount.adopt(files, "Laptop", text.content, "not the password"))).toBe("wrong-password");
		expect(await reason(LocalAccount.adopt(files, "Laptop", "not a vault", password))).toBe("not-a-vault");
		expect(await files.list()).toEqual(["Laptop"]);

		// The name is taken on this computer, so the vault gets a number.
		const adopted = await LocalAccount.adopt(files, "Laptop", text.content, password);
		expect(adopted.username).toBe("Laptop 2");
		expect(adopted.vaultId).toBe(elsewhere.account.vaultId);
		expect(websites(adopted)).toEqual(["burrowgate.org"]);
		expect(await files.list()).toEqual(["Laptop", "Laptop 2"]);
	});

	test("is deleted with its earlier copies, after the master password", async () => {
		const { files, account } = await vault();
		await account.add(login("burrowgate.org"));
		expect(files.kept.get("Personal")!.length).toBe(1);

		expect(await reason(account.deleteAccount(pins, "not the password"))).toBe("PASSWORD_INCORRECT");
		expect(await files.list()).toEqual(["Personal"]);

		await account.deleteAccount(pins, password);
		expect(account.locked).toBe(true);
		expect(await files.list()).toEqual([]);
		expect(files.kept.size).toBe(0);
	});

	test("has nothing that needs a server", async () => {
		const { account } = await vault();
		expect(account.capabilities.securityKeys).toBe(false);
		expect(account.capabilities.backupCodes).toBe(false);
		expect(await account.securityKeys()).toEqual([]);
		for (const work of [account.startTotp(), account.addYubiKey("x"), account.redeemLicense("x"), account.renewSession()])
			await expect(work).rejects.toBeInstanceOf(AccountError);
	});
});

describe("the name of a local vault", () => {
	test("takes letters, numbers, spaces, - and _", () => {
		for (const name of ["Personal", "Work 2026", "družina", "my-vault_1", "a", "x".repeat(64)]) expect(validVaultName(name)).toBe(true);
		for (const name of ["", " ", " lead", "trail ", ".", "..", "../etc", "a/b", "a\\b", "a.passky", "C:", "a\nb", "con", "NUL", "com1", "LPT9", "x".repeat(65)])
			expect(validVaultName(name)).toBe(false);
	});

	test("gets a number when it is taken, whatever the case", () => {
		expect(freeVaultName("Personal", [])).toBe("Personal");
		expect(freeVaultName("Personal", ["personal"])).toBe("Personal 2");
		expect(freeVaultName("Personal", ["Personal", "Personal 2"])).toBe("Personal 3");
		expect(freeVaultName("  Personal ", [])).toBe("Personal");
		expect(freeVaultName("not/allowed", [])).toBe("Vault");
		expect(freeVaultName("x".repeat(64), ["x".repeat(64)])).toBe(`${"x".repeat(62)} 2`);
	});
});
