import { describe, expect, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { LocalAccount } from "../src/core/local-account.ts";
import { VaultFilesError } from "../src/core/vault-files.ts";
import { browserVaultFiles, keptBackups } from "../src/platform/browser-vault-files.ts";
import { VaultFile } from "../src/vault-file/index.ts";
import { memoryRecords } from "./support/vault-records.ts";

const DAY = 86_400_000;
const password = "correct horse battery staple";
const costs = { memory: 19_456, iterations: 2, parallelism: 1 };
const reason = (work: Promise<unknown>) =>
	work.then(
		() => "saved",
		(caught: unknown) => (caught instanceof VaultFilesError ? caught.reason : String(caught)),
	);

function browser() {
	const records = memoryRecords();
	let time = Date.parse("2026-03-01T10:00:00.000Z");
	const persisted: number[] = [];
	const files = browserVaultFiles(records, { now: () => time, persist: () => void persisted.push(time) });
	return { records, files, persisted, pass: (milliseconds: number) => void (time += milliseconds) };
}

describe("local vaults kept by a browser", () => {
	test("say that a vault there needs a storage to sync with", () => {
		expect(browser().files.needsStorage).toBe(true);
	});

	test("keep a vault under its name and hand out a new version with every save", async () => {
		const { files, persisted } = browser();
		expect(await files.list()).toEqual([]);
		expect(await files.read("Personal")).toBeNull();

		const first = await files.write("Personal", "one", null);
		expect(await files.read("Personal")).toEqual({ text: "one", version: first });
		const second = await files.write("Personal", "two", first);
		expect(second).not.toBe(first);
		expect(await files.read("Personal")).toEqual({ text: "two", version: second });

		await files.write("work", "w", null);
		await files.write("Archive", "a", null);
		expect(await files.list()).toEqual(["Archive", "Personal", "work"]);
		// The browser is asked to keep its storage once for every new vault.
		expect(persisted.length).toBe(3);
	});

	test("never save over a vault that is not the one that was read", async () => {
		const { files } = browser();
		const first = await files.write("Personal", "one", null);
		expect(await reason(files.write("Personal", "again", null))).toBe("exists");
		expect(await reason(files.write("personal", "again", null))).toBe("exists");
		expect(await reason(files.write("Other", "x", "0123"))).toBe("changed");

		const second = await files.write("Personal", "two", first);
		expect(await reason(files.write("Personal", "three", first))).toBe("changed");
		expect(await files.read("Personal")).toEqual({ text: "two", version: second });
		expect(await files.backups("Personal")).toHaveLength(1);
	});

	test("let only one of two windows that save at once win", async () => {
		const { files } = browser();
		const first = await files.write("Personal", "one", null);
		const outcomes = await Promise.all([reason(files.write("Personal", "left", first)), reason(files.write("Personal", "right", first))]);
		expect(outcomes.sort()).toEqual(["changed", "saved"]);
	});

	test("refuse names that could not be files, and vaults that are too large", async () => {
		const { files } = browser();
		for (const name of ["", "../up", "a/b", "con", " x"]) {
			expect(await reason(files.write(name, "x", null))).toBe("invalid-name");
			expect(await reason(files.read(name))).toBe("invalid-name");
			expect(await reason(files.remove(name))).toBe("invalid-name");
		}
		expect(await reason(files.write("Personal", { length: 256 * 1024 * 1024 + 1 } as unknown as string, null))).toBe("too-large");
	});

	test("put the copy a save replaces aside, and hand it out again", async () => {
		const { files, pass } = browser();
		let version = await files.write("Personal", "copy 0", null);
		expect(await files.backups("Personal")).toEqual([]);
		const times: number[] = [];
		for (let number = 1; number <= 3; number++) {
			pass(60_000);
			version = await files.write("Personal", `copy ${number}`, version);
			times.unshift((await files.backups("Personal"))[0]!);
		}
		expect(await files.backups("Personal")).toEqual(times);
		expect(await files.readBackup("Personal", times[0]!)).toBe("copy 2");
		expect(await files.readBackup("Personal", times[2]!)).toBe("copy 0");
		expect(await files.readBackup("Personal", 1)).toBeNull();

		// Two saves in the same instant still keep a copy each.
		version = await files.write("Personal", "copy 4", version);
		version = await files.write("Personal", "copy 5", version);
		expect(await files.backups("Personal")).toHaveLength(5);
	});

	test("keep the ten newest copies and one a day for thirty days before them", async () => {
		const { files, pass } = browser();
		let version = await files.write("Personal", "copy", null);
		for (let number = 0; number < 120; number++) {
			pass(DAY / 2);
			version = await files.write("Personal", `copy ${number}`, version);
		}
		const times = await files.backups("Personal");
		expect(times.length).toBeLessThanOrEqual(40);
		expect(times.length).toBeGreaterThanOrEqual(35);
		expect(times).toEqual(keptBackups(times));
		expect(times).toEqual([...times].sort((first, second) => second - first));
	});

	test("choose which copies stay like the app does", () => {
		const start = 400 * DAY;
		const times = Array.from({ length: 200 }, (_, index) => start - index * (DAY / 4));
		const kept = keptBackups(times);
		expect(kept.slice(0, 10)).toEqual(times.slice(0, 10));
		expect(kept).toHaveLength(40);
		expect(new Set(kept.slice(10).map((time) => Math.floor(time / DAY))).size).toBe(30);
		expect(keptBackups([5, 5, 3])).toEqual([5, 3]);
		expect(keptBackups([])).toEqual([]);
	});

	test("forget the earlier copies when asked, as after a new master password", async () => {
		const { files } = browser();
		let version = await files.write("Personal", "one", null);
		version = await files.write("Personal", "two", version);
		version = await files.write("Personal", "three", version);
		expect(await files.backups("Personal")).toHaveLength(2);
		await files.write("Personal", "new password", version, { forgetBackups: true });
		expect(await files.backups("Personal")).toEqual([]);
	});

	test("keep the note about the sync, and remove a vault with all that belongs to it", async () => {
		const { files, records } = browser();
		const version = await files.write("Personal", "one", null);
		await files.write("Personal", "two", version);
		await files.write("Work", "kept", null);
		expect(await files.readSync("Personal")).toBeNull();
		await files.writeSync("Personal", "note");
		expect(await files.readSync("Personal")).toBe("note");
		await files.writeSync("Personal", null);
		expect(await files.readSync("Personal")).toBeNull();
		await files.writeSync("Personal", "note");

		await files.remove("Personal");
		expect(await files.list()).toEqual(["Work"]);
		expect([...records.values.keys()].sort()).toEqual(["file/Work", "version/Work"]);
		await files.remove("Personal");
	});

	test("keep nothing of a save the browser could not finish", async () => {
		const { files, records } = browser();
		const version = await files.write("Personal", "one", null);
		records.failNext("QuotaExceededError");
		const failed = files.write("Personal", "two", version);
		expect(await reason(failed)).toBe("failed");
		expect(await failed.catch((caught: Error) => caught.message)).toContain("QuotaExceededError");
		expect(await files.read("Personal")).toEqual({ text: "one", version });
		expect(await files.backups("Personal")).toEqual([]);
	});

	test("hold a local vault from the first save to the next sign-in", async () => {
		const { files, records } = browser();
		LocalAccount.syncDelay = 3_600_000;
		const account = await LocalAccount.create(files, "Personal", password, costs);
		await account.add(emptyEntry({ website: "burrowgate.org", username: "ana", password: "4d7f2a9c1e8b" }));
		account.lock();
		expect([...records.values.values()].join("")).not.toContain("burrowgate");

		const again = await LocalAccount.open(files, "Personal", password);
		expect(again.entries.map((entry) => entry.website)).toEqual(["burrowgate.org"]);
		expect((await VaultFile.open((await files.read("Personal"))!.text, password)).items.length).toBe(1);
		expect(await LocalAccount.open(files, "Personal", "a wrong master password").catch(() => "refused")).toBe("refused");
		again.lock();
	});
});
