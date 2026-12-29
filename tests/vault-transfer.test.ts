import { describe, expect, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { LocalAccount } from "../src/core/local-account.ts";
import { VaultFilesError } from "../src/core/vault-files.ts";
import { copyToLocalVault, isVaultFile, readVaultFile } from "../src/core/vault-transfer.ts";
import { VaultFile, VaultFileError } from "../src/vault-file/index.ts";
import { memoryVaultFiles } from "./support/vault-files.ts";

const password = "correct horse battery staple";
const other = "a new and long master password";
const costs = { memory: 19_456, iterations: 2, parallelism: 1 };
const login = (website: string, secret = "4d7f2a9c1e8b") => emptyEntry({ website, username: "ana", password: secret });

async function reason(work: Promise<unknown>): Promise<string> {
	try {
		await work;
	} catch (caught) {
		if (caught instanceof VaultFileError || caught instanceof VaultFilesError) return caught.reason;
		throw caught;
	}
	return "no error";
}

/** A vault with two logins and one more in Recently deleted. */
async function source(files = memoryVaultFiles(), name = "Personal") {
	const account = await LocalAccount.create(files, name, password, costs);
	await account.add(login("burrowgate.org"));
	await account.add(login("lanternfold.net", "Another-Secret-2"));
	await account.add(login("thrown-away.example"));
	await account.moveToDeleted(account.entries.find((entry) => entry.website === "thrown-away.example")!.id);
	return { files, account };
}

describe("the items of a vault file", () => {
	test("are read with its master password, with their times and what was deleted", async () => {
		const { files, account } = await source();
		const text = files.files.get("Personal")!;
		expect(isVaultFile(text)).toBe(true);

		const { entries, damaged } = await readVaultFile(text, password);
		expect(damaged).toBe(0);
		expect(entries.map((entry) => entry.website).sort()).toEqual(["burrowgate.org", "lanternfold.net", "thrown-away.example"]);
		expect(entries.every((entry) => !("id" in entry))).toBe(true);
		const stored = account.entries.find((entry) => entry.website === "burrowgate.org")!;
		const read = entries.find((entry) => entry.website === "burrowgate.org")!;
		expect(read.password).toBe("4d7f2a9c1e8b");
		expect([read.createdAt, read.updatedAt, read.passwordChangedAt]).toEqual([stored.createdAt, stored.updatedAt, stored.passwordChangedAt]);

		expect(await reason(readVaultFile(text, "not the master password"))).toBe("wrong-password");
	});

	test("are not looked for in what is no vault file", async () => {
		for (const text of ["", "not json", "{}", '{"encrypted":true,"passwords":[]}', '{"format":"passky-vault","version":99}']) {
			expect(isVaultFile(text)).toBe(false);
			await expect(readVaultFile(text, password)).rejects.toThrow();
		}
	});

	test("go into another vault and keep what they were", async () => {
		const { files, account } = await source();
		const target = await LocalAccount.create(files, "Work", other, costs);
		await target.add(login("already-there.example"));

		const { entries } = await readVaultFile(files.files.get("Personal")!, password);
		expect(await target.import(entries)).toEqual({ imported: 3, failed: 0 });
		expect(target.entries.map((entry) => entry.website).sort()).toEqual(["already-there.example", "burrowgate.org", "lanternfold.net"]);
		expect(target.deletedEntries.map((entry) => entry.website)).toEqual(["thrown-away.example"]);
		const moved = target.entries.find((entry) => entry.website === "lanternfold.net")!;
		const original = account.entries.find((entry) => entry.website === "lanternfold.net")!;
		expect([moved.password, moved.createdAt, moved.updatedAt]).toEqual([original.password, original.createdAt, original.updatedAt]);
		// The vault they came from is untouched.
		expect(account.entries.length).toBe(2);
	});
});

describe("copying an account to a new local vault", () => {
	test("makes a vault with everything, which the new master password opens", async () => {
		const { account } = await source();
		const files = memoryVaultFiles();

		expect(await copyToLocalVault(account, files, "From the server", other, costs)).toEqual({ name: "From the server", copied: 3, failed: 0 });
		expect(await files.list()).toEqual(["From the server"]);
		const text = files.files.get("From the server")!;
		expect(text).not.toContain("burrowgate");
		await expect(VaultFile.open(text, password)).rejects.toThrow();

		const copy = await LocalAccount.open(files, "From the server", other);
		expect(copy.vaultId).not.toBe((account as LocalAccount).vaultId);
		expect(copy.entries.map((entry) => entry.website).sort()).toEqual(["burrowgate.org", "lanternfold.net"]);
		expect(copy.deletedEntries.map((entry) => entry.website)).toEqual(["thrown-away.example"]);
		expect(copy.storageSettings).toBeNull();
		// The account it was copied from still has everything.
		expect(account.entries.length).toBe(2);
		expect(account.deletedEntries.length).toBe(1);
	});

	test("copies an empty account as an empty vault", async () => {
		const account = await LocalAccount.create(memoryVaultFiles(), "Empty", password, costs);
		const files = memoryVaultFiles();
		expect(await copyToLocalVault(account, files, "Copy", other, costs)).toEqual({ name: "Copy", copied: 0, failed: 0 });
		expect((await LocalAccount.open(files, "Copy", other)).entries.length).toBe(0);
	});

	test("does not take a name that is used or not allowed, and leaves no half vault behind", async () => {
		const { account } = await source();
		const files = memoryVaultFiles();
		await LocalAccount.create(files, "Taken", password, costs);
		const before = files.files.get("Taken");

		expect(await reason(copyToLocalVault(account, files, "Taken", other, costs))).toBe("exists");
		expect(await reason(copyToLocalVault(account, files, "a/b", other, costs))).toBe("invalid-name");
		expect(files.files.get("Taken")).toBe(before);

		// The vault is made, and then the disk fails while the items are written.
		const writes = files.writes.length;
		const real = files.write.bind(files);
		files.write = async (name, text, replaces, options) => {
			if (files.writes.length > writes) files.failWrites(10);
			return real(name, text, replaces, options);
		};
		expect(await reason(copyToLocalVault(account, files, "Half", other, costs))).toBe("failed");
		expect(await files.list()).toEqual(["Taken"]);
	});
});
