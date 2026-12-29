import { describe, expect, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { VaultFile, VaultFileError } from "../../src/vault-file/index.ts";

const password = "correct horse battery staple";
const costs = { memory: 19_456, iterations: 2, parallelism: 1 };

function clock(time = Date.parse("2026-03-01T10:00:00.000Z")) {
	return { now: () => time, pass: (milliseconds = 1000) => (time += milliseconds) };
}

function reason(work: () => unknown): string {
	try {
		work();
	} catch (caught) {
		if (caught instanceof VaultFileError) return caught.reason;
		throw caught;
	}
	return "no error";
}

describe("the settings of a vault", () => {
	test("travel in the file, encrypted with everything else", async () => {
		const vault = await VaultFile.create(password, { costs });
		expect(vault.setting("sync")).toBeNull();
		expect(vault.setSetting("sync", '{"secret":"wJalrXUtnFEMI-EXAMPLEKEY"}')).toBe(true);
		expect(vault.setSetting("sync", '{"secret":"wJalrXUtnFEMI-EXAMPLEKEY"}')).toBe(false);
		expect(vault.setting("sync")).toBe('{"secret":"wJalrXUtnFEMI-EXAMPLEKEY"}');

		const text = await vault.seal();
		expect(text).not.toContain("wJalrXUtnFEMI");
		expect(text).not.toContain("sync");
		const opened = await VaultFile.open(text, password);
		expect(opened.setting("sync")).toBe('{"secret":"wJalrXUtnFEMI-EXAMPLEKEY"}');

		// A name that every object has by itself is a setting like any other.
		expect(opened.setting("constructor")).toBeNull();
		expect(opened.setSetting("constructor", "x")).toBe(true);
		expect(opened.setting("constructor")).toBe("x");

		// A removed setting reads as none and stays removed in the file.
		expect(opened.setSetting("sync", null)).toBe(true);
		expect(opened.setSetting("sync", null)).toBe(false);
		expect(opened.setting("sync")).toBeNull();
		expect((await VaultFile.open(await opened.seal(), password)).setting("sync")).toBeNull();
	});

	test("are refused with a name or value a vault does not take, and while the vault is locked", async () => {
		const vault = await VaultFile.create(password, { costs });
		for (const name of ["", "Sync", "sync settings", "1sync", "x".repeat(33), "__proto__"])
			expect(reason(() => vault.setSetting(name, "x"))).toBe("invalid-setting");
		expect(reason(() => vault.setSetting("sync", "x".repeat(8193)))).toBe("invalid-setting");
		for (let number = 0; number < 32; number++) vault.setSetting(`setting-${number}`, "x");
		expect(reason(() => vault.setSetting("one-too-many", "x"))).toBe("full");

		vault.lock();
		expect(reason(() => vault.setting("sync"))).toBe("locked");
		expect(reason(() => vault.setSetting("sync", "x"))).toBe("locked");
	});

	test("stay through a new master password and through going back to an earlier copy", async () => {
		const time = clock();
		const vault = await VaultFile.create(password, { costs, now: time.now });
		await vault.add(emptyEntry({ website: "burrowgate.org", username: "ana", password: "4d7f2a9c1e8b" }));
		const earlier = await vault.seal();
		time.pass();
		vault.setSetting("sync", "somewhere");

		vault.restore(await VaultFile.open(earlier, password));
		expect(vault.setting("sync")).toBe("somewhere");

		await vault.changePassword("a new and long master password", costs);
		expect((await VaultFile.open(await vault.seal(), "a new and long master password")).setting("sync")).toBe("somewhere");
	});

	test("merge by the later change, the same way on both devices", async () => {
		const time = clock();
		const first = await VaultFile.create(password, { costs, now: time.now });
		first.setSetting("sync", "old");
		first.setSetting("stays", "same");
		const text = await first.seal();
		const open = () => VaultFile.open(text, password, { now: time.now });
		const [laptop, phone, base] = [await open(), await open(), await open()];

		time.pass();
		laptop.setSetting("sync", "from the laptop");
		laptop.setSetting("only-laptop", "a");
		time.pass();
		phone.setSetting("sync", "from the phone");
		phone.setSetting("stays", null);

		const report = laptop.merge(phone, base);
		expect(report).toMatchObject({ changed: true, ahead: true, conflicts: [] });
		expect([laptop.setting("sync"), laptop.setting("stays"), laptop.setting("only-laptop")]).toEqual(["from the phone", null, "a"]);

		expect(phone.merge(laptop, base)).toMatchObject({ changed: true, ahead: false });
		expect([phone.setting("sync"), phone.setting("stays"), phone.setting("only-laptop")]).toEqual(["from the phone", null, "a"]);
		// Once both hold the same, a merge changes nothing on either side.
		expect(laptop.merge(phone)).toMatchObject({ changed: false, ahead: false });
	});
});

describe("a copy of a vault whose master password was changed elsewhere", () => {
	test("hands its key to the copies that still have the old one, so they merge again", async () => {
		const time = clock();
		const first = await VaultFile.create(password, { costs, now: time.now });
		const shared = await first.add(emptyEntry({ website: "burrowgate.org", username: "ana", password: "4d7f2a9c1e8b" }));
		const text = await first.seal();
		const laptop = await VaultFile.open(text, password, { now: time.now });
		const phone = await VaultFile.open(text, password, { now: time.now });

		time.pass();
		await phone.add(emptyEntry({ website: "from-phone.example", username: "ana", password: "4d7f2a9c1e8b" }));
		await laptop.update(shared.id, { password: "Changed-On-Laptop-2" });
		time.pass();
		await laptop.changePassword("a new and long master password", costs);
		expect(reason(() => phone.merge(laptop))).toBe("different-vault");

		// The phone opens the laptop's copy with the new master password and takes its key over.
		const newer = await VaultFile.open(await laptop.seal(), "a new and long master password", { now: time.now });
		const created = phone.items.map((item) => [item.id, item.createdAt, item.updatedAt]);
		await phone.adoptKeys(newer);
		expect(phone.items.map((item) => [item.id, item.createdAt, item.updatedAt])).toEqual(created);
		phone.merge(newer);

		const entries = (await phone.decrypt()).entries;
		expect(entries.map((entry) => entry.website).sort()).toEqual(["burrowgate.org", "from-phone.example"]);
		expect(entries.find((entry) => entry.id === shared.id)!.password).toBe("Changed-On-Laptop-2");

		// What the phone saves from now on opens with the new master password only.
		const saved = await phone.seal();
		expect((await VaultFile.open(saved, "a new and long master password")).items.length).toBe(2);
		await expect(VaultFile.open(saved, password)).rejects.toThrow();
		expect(await phone.verifyPassword("a new and long master password")).toBe(true);
		expect(await phone.verifyPassword(password)).toBe(false);

		// Taking over the key it already has changes nothing, and another vault is refused.
		const items = [...phone.items];
		expect(phone.keyRelation(newer)).toBe("same");
		await phone.adoptKeys(newer);
		expect(phone.items).toEqual(items);
		const other = await VaultFile.create(password, { costs });
		await expect(phone.adoptKeys(other)).rejects.toThrow();
	});

	test("is followed over several new master passwords at once", async () => {
		const first = await VaultFile.create(password, { costs });
		await first.add(emptyEntry({ website: "burrowgate.org", username: "ana", password: "4d7f2a9c1e8b" }));
		const behind = await VaultFile.open(await first.seal(), password);

		await first.changePassword("the second master password", costs);
		await first.changePassword("the third master password", costs);
		expect(behind.keyRelation(first)).toBe("newer");
		expect(first.keyRelation(behind)).toBe("older");

		await behind.adoptKeys(first);
		expect(behind.keyRelation(first)).toBe("same");
		expect(await behind.verifyPassword("the third master password")).toBe(true);
		expect((await VaultFile.open(await behind.seal(), "the third master password")).keyRelation(first)).toBe("same");
	});

	test("never brings a vault back to a master password it had before", async () => {
		const vault = await VaultFile.create(password, { costs });
		await vault.add(emptyEntry({ website: "burrowgate.org", username: "ana", password: "4d7f2a9c1e8b" }));
		const old = await vault.seal();
		await vault.changePassword("a new and long master password", costs);
		await vault.add(emptyEntry({ website: "after-the-change.example", username: "ana", password: "4d7f2a9c1e8b" }));

		// The copy from before the change, as someone who knows the old master password could put it back.
		const before = await VaultFile.open(old, password);
		expect(vault.keyRelation(before)).toBe("older");
		expect(
			await vault.adoptKeys(before).then(
				() => "taken",
				(caught) => (caught as VaultFileError).reason,
			),
		).toBe("not-newer");

		// With the old vault key they can also write a copy that claims any history they know, under a key of their own.
		const forged = await VaultFile.open(old, password);
		await forged.changePassword(password, costs);
		expect(vault.keyRelation(forged)).toBe("unrelated");
		expect(
			await vault.adoptKeys(forged).then(
				() => "taken",
				(caught) => (caught as VaultFileError).reason,
			),
		).toBe("not-newer");

		expect(await vault.verifyPassword("a new and long master password")).toBe(true);
		expect(await vault.verifyPassword(password)).toBe(false);
		expect(vault.items.length).toBe(2);
	});
});
