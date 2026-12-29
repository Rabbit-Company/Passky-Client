import { describe, expect, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { VaultFile, VaultFileError } from "../../src/vault-file/index.ts";

const password = "correct horse battery staple";
const costs = { memory: 19_456, iterations: 2, parallelism: 1 };
const start = Date.parse("2026-03-01T10:00:00.000Z");

const login = (website: string, secret = "4d7f2a9c1e8b") => emptyEntry({ website, username: "ana", password: secret });

/** One clock for every device of a test, moved by hand. */
function clock(time = start) {
	return { now: () => time, pass: (milliseconds = 1000) => (time += milliseconds) };
}

/** A vault with three logins, and two devices that each opened a copy of it, with the copy they both started from. */
async function twoDevices() {
	const time = clock();
	const first = await VaultFile.create(password, { costs, now: time.now });
	const ids: Record<string, number> = {};
	for (const name of ["burrowgate.org", "lanternfold.net", "quillmoor.com"]) ids[name] = (await first.add(login(name))).id;
	const text = await first.seal();
	time.pass();

	const open = () => VaultFile.open(text, password, { now: time.now });
	return { time, ids, laptop: await open(), phone: await open(), base: await open() };
}

async function passwords(vault: VaultFile): Promise<Record<string, string>> {
	const { entries, damaged } = await vault.decrypt();
	expect(damaged).toEqual([]);
	return Object.fromEntries(entries.map((entry) => [entry.website, entry.password]));
}

/** What a vault holds, in a form two vaults can be compared by. */
const state = (vault: VaultFile) => ({ items: [...vault.items].sort((a, b) => a.id - b.id), deleted: [...vault.deleted].sort((a, b) => a.id - b.id) });

describe("two copies of a vault that were changed apart", () => {
	test("each get what the other added, changed and deleted", async () => {
		const { time, ids, laptop, phone, base } = await twoDevices();

		await laptop.add(login("emberwick.io"));
		await laptop.update(ids["burrowgate.org"]!, { password: "Laptop-Secret-1" });
		time.pass();
		await phone.add(login("hollowpine.dev"));
		phone.remove([ids["lanternfold.net"]!]);

		const onLaptop = laptop.merge(phone, base);
		expect(onLaptop).toEqual({ changed: true, ahead: true, conflicts: [] });
		const onPhone = phone.merge(laptop, base);
		// The laptop already holds everything, so the phone only takes and has nothing to give back.
		expect(onPhone).toEqual({ changed: true, ahead: false, conflicts: [] });

		expect(state(phone)).toEqual(state(laptop));
		expect(await passwords(laptop)).toEqual({
			"burrowgate.org": "Laptop-Secret-1",
			"quillmoor.com": "4d7f2a9c1e8b",
			"emberwick.io": "4d7f2a9c1e8b",
			"hollowpine.dev": "4d7f2a9c1e8b",
		});
		expect(laptop.deleted.map((gone) => gone.id)).toEqual([ids["lanternfold.net"]!]);

		// Merging again changes nothing on either side.
		expect(laptop.merge(phone, base)).toEqual({ changed: false, ahead: false, conflicts: [] });
	});

	test("end up the same whichever device merges first", async () => {
		const { time, ids, laptop, phone, base } = await twoDevices();
		await laptop.update(ids["burrowgate.org"]!, { password: "Laptop-Secret-1" });
		laptop.remove([ids["quillmoor.com"]!]);
		time.pass();
		await phone.update(ids["burrowgate.org"]!, { password: "Phone-Secret-1" });
		await phone.update(ids["quillmoor.com"]!, { folder: "Work" });
		await phone.add(login("hollowpine.dev"));

		const [laptopText, phoneText] = [await laptop.seal(), await phone.seal()];
		const again = (text: string) => VaultFile.open(text, password);
		const [a, b] = [await again(laptopText), await again(phoneText)];
		const [c, d] = [await again(phoneText), await again(laptopText)];

		a.merge(b, base);
		c.merge(d, base);
		expect(state(c)).toEqual(state(a));
		// And without the common copy the two still agree with one another.
		const [e, f] = [await again(laptopText), await again(phoneText)];
		const [g, h] = [await again(phoneText), await again(laptopText)];
		e.merge(f);
		g.merge(h);
		expect(state(g)).toEqual(state(e));
	});

	test("keep the later change when both changed one item, and hand back the other", async () => {
		const { time, ids, laptop, phone, base } = await twoDevices();
		const id = ids["burrowgate.org"]!;
		await laptop.update(id, { password: "Laptop-Secret-1" });
		time.pass();
		await phone.update(id, { password: "Phone-Secret-1" });

		const report = laptop.merge(phone, base);
		expect(report.changed).toBe(true);
		expect(report.ahead).toBe(false);
		expect(report.conflicts).toHaveLength(1);
		expect(report.conflicts[0]!.id).toBe(id);
		expect((await passwords(laptop))["burrowgate.org"]).toBe("Phone-Secret-1");

		// The password that lost is in no vault any more, but the caller holds it and can keep it.
		const { entries } = await laptop.decrypt([report.conflicts[0]!.dropped!]);
		expect(entries[0]!.password).toBe("Laptop-Secret-1");
		expect(report.conflicts[0]!.kept).toEqual(phone.items.find((item) => item.id === id)!);

		// The phone made the later change, so it keeps its own.
		expect(phone.merge(laptop, base)).toEqual({ changed: false, ahead: false, conflicts: [] });
	});

	test("keep an item that one device changed after the other deleted it", async () => {
		const { time, ids, laptop, phone, base } = await twoDevices();
		const id = ids["burrowgate.org"]!;
		phone.remove([id]);
		time.pass();
		await laptop.update(id, { password: "Laptop-Secret-1" });

		const [phoneCopy, laptopCopy] = [await VaultFile.open(await phone.seal(), password), await VaultFile.open(await laptop.seal(), password)];
		const report = phone.merge(laptopCopy, base);
		expect(report.conflicts).toEqual([{ id, kept: laptop.items.find((item) => item.id === id)!, dropped: null }]);
		expect((await passwords(phone))["burrowgate.org"]).toBe("Laptop-Secret-1");
		expect(phone.deleted).toEqual([]);

		laptop.merge(phoneCopy, base);
		expect(state(laptop)).toEqual(state(phone));
	});

	test("delete an item that was deleted after its last change, and hand back the change", async () => {
		const { time, ids, laptop, phone, base } = await twoDevices();
		const id = ids["burrowgate.org"]!;
		await laptop.update(id, { password: "Laptop-Secret-1" });
		const changed = laptop.items.find((item) => item.id === id)!;
		time.pass();
		phone.remove([id]);

		const report = laptop.merge(phone, base);
		expect(report.conflicts).toEqual([{ id, kept: null, dropped: changed }]);
		expect(laptop.items.some((item) => item.id === id)).toBe(false);
		expect(laptop.deleted.map((gone) => gone.id)).toEqual([id]);
	});

	test("delete an item that one device deleted and the other left alone", async () => {
		const { ids, laptop, phone, base } = await twoDevices();
		phone.remove([ids["burrowgate.org"]!]);

		expect(laptop.merge(phone, base)).toEqual({ changed: true, ahead: false, conflicts: [] });
		expect(laptop.items.map((item) => item.id).sort()).toEqual([ids["lanternfold.net"]!, ids["quillmoor.com"]!].sort());
		// An item that both deleted is deleted once.
		const { ids: more, laptop: third, phone: fourth, base: origin } = await twoDevices();
		third.remove([more["burrowgate.org"]!]);
		fourth.remove([more["burrowgate.org"]!]);
		expect(third.merge(fourth, origin)).toEqual({ changed: false, ahead: false, conflicts: [] });
		expect(third.deleted).toHaveLength(1);
	});

	test("never go back to an older state, whatever copy is given as the one both started from", async () => {
		const { time, ids, laptop, phone } = await twoDevices();

		// The laptop changes a password and deletes an item. The phone knows nothing of either.
		await laptop.update(ids["burrowgate.org"]!, { password: "Laptop-Secret-1" });
		laptop.remove([ids["quillmoor.com"]!]);
		time.pass();
		// The copy the laptop is told both started from is its own state, as after it wrote that to a storage.
		const base = await VaultFile.open(await laptop.seal(), password, { now: time.now });
		const before = state(laptop);

		const report = laptop.merge(phone, base);
		expect(report.changed).toBe(false);
		expect(report.ahead).toBe(true);
		expect(state(laptop)).toEqual(before);
		expect((await passwords(laptop))["burrowgate.org"]).toBe("Laptop-Secret-1");
		expect(Object.keys(await passwords(laptop)).sort()).toEqual(["burrowgate.org", "lanternfold.net"]);

		// The other way around the phone takes the newer states, as it would without such a copy.
		expect(phone.merge(laptop, base).changed).toBe(true);
		expect(state(phone)).toEqual(before);
	});

	test("treat every difference as a conflict when there is no copy both started from", async () => {
		const { time, ids, laptop, phone } = await twoDevices();
		const id = ids["burrowgate.org"]!;
		time.pass();
		await phone.update(id, { folder: "Work" });
		await phone.add(login("hollowpine.dev"));

		const report = laptop.merge(phone);
		// The new item is no conflict: only one copy knows it. The changed one is, and the later change is kept.
		expect(report.conflicts.map((conflict) => conflict.id)).toEqual([id]);
		expect(state(laptop)).toEqual(state(phone));
	});

	test("take the newer revision and save as the one after it", async () => {
		const { laptop, phone, base } = await twoDevices();
		await phone.add(login("hollowpine.dev"));
		await phone.seal();
		await phone.seal();
		expect([laptop.revision, phone.revision]).toEqual([1, 3]);

		laptop.merge(phone, base);
		expect(laptop.revision).toBe(3);
		await laptop.seal();
		expect(laptop.revision).toBe(4);

		// Also when nothing else changed.
		const { laptop: other, phone: ahead } = await twoDevices();
		await ahead.seal();
		expect(other.merge(ahead)).toEqual({ changed: false, ahead: false, conflicts: [] });
		expect(other.revision).toBe(2);
	});
});

describe("vaults that do not belong together", () => {
	test("are never merged", async () => {
		const { laptop, phone } = await twoDevices();
		const stranger = await VaultFile.create(password, { costs });
		const merging = (work: () => unknown) => {
			try {
				work();
			} catch (caught) {
				return caught instanceof VaultFileError ? caught.reason : String(caught);
			}
			return "merged";
		};

		expect(merging(() => laptop.merge(stranger))).toBe("different-vault");
		expect(merging(() => laptop.merge(phone, stranger))).toBe("different-vault");

		// The same vault after a new master password has new keys: its items mean nothing to the old ones.
		await phone.changePassword("Another master password 2", costs);
		expect(merging(() => laptop.merge(phone))).toBe("different-vault");
		expect(laptop.items).toHaveLength(3);

		phone.lock();
		expect(merging(() => laptop.merge(phone))).toBe("locked");
	});
});
