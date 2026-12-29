import { describe, expect, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { VaultFile, VaultFileError } from "../../src/vault-file/index.ts";

const password = "correct horse battery staple";
const costs = { memory: 19_456, iterations: 2, parallelism: 1 };
const start = Date.parse("2026-03-01T10:00:00.000Z");

const login = (website: string, secret = "4d7f2a9c1e8b") => emptyEntry({ website, username: "ana", password: secret });

/** One clock for every copy of a test, moved by hand. */
function clock(time = start) {
	return { now: () => time, pass: (milliseconds = 1000) => (time += milliseconds), set: (value: number) => (time = value) };
}

async function passwords(vault: VaultFile): Promise<Record<string, string>> {
	const { entries, damaged } = await vault.decrypt();
	expect(damaged).toEqual([]);
	return Object.fromEntries(entries.map((entry) => [entry.website, entry.password]));
}

/**
 * A vault with three logins, the file it was saved to (the backup), and the vault after it went on: one login
 * changed, one deleted, one added.
 */
async function vaultWithBackup() {
	const time = clock();
	const vault = await VaultFile.create(password, { costs, now: time.now });
	const ids: Record<string, number> = {};
	for (const name of ["burrowgate.org", "lanternfold.net", "quillmoor.com"]) ids[name] = (await vault.add(login(name))).id;
	const backup = await vault.seal();
	const open = (text = backup) => VaultFile.open(text, password, { now: time.now });

	time.pass();
	await vault.update(ids["burrowgate.org"]!, { password: "Changed-Later-2" });
	vault.remove([ids["lanternfold.net"]!]);
	ids["added.example"] = (await vault.add(login("added.example"))).id;
	time.pass();
	return { time, vault, ids, backup, open };
}

describe("going back to an earlier copy of a vault", () => {
	test("brings back what was deleted, undoes what was changed and removes what was added", async () => {
		const { vault, ids, open, time } = await vaultWithBackup();
		expect(await passwords(vault)).toEqual({ "burrowgate.org": "Changed-Later-2", "quillmoor.com": "4d7f2a9c1e8b", "added.example": "4d7f2a9c1e8b" });
		const untouched = vault.items.find((item) => item.id === ids["quillmoor.com"])!;

		vault.restore(await open());
		expect(await passwords(vault)).toEqual({ "burrowgate.org": "4d7f2a9c1e8b", "lanternfold.net": "4d7f2a9c1e8b", "quillmoor.com": "4d7f2a9c1e8b" });
		// The login that came back is no longer marked as deleted, and the one that was added is.
		expect(vault.deleted.map((entry) => entry.id)).toEqual([ids["added.example"]!]);
		expect(Date.parse(vault.deleted[0]!.deletedAt)).toBeGreaterThanOrEqual(time.now());
		// What did not change keeps its time. What went back counts as changed now.
		expect(vault.items.find((item) => item.id === ids["quillmoor.com"])).toEqual(untouched);
		for (const name of ["burrowgate.org", "lanternfold.net"])
			expect(Date.parse(vault.items.find((item) => item.id === ids[name])!.updatedAt!)).toBeGreaterThanOrEqual(time.now());

		// It saves and opens as any other change does.
		const again = await VaultFile.open(await vault.seal(), password);
		expect(await passwords(again)).toEqual(await passwords(vault));
	});

	test("is not undone by another device that still has the vault from before", async () => {
		const { vault, open, time } = await vaultWithBackup();
		const before = await vault.seal();
		const phone = await open(before);
		const base = await open(before);
		time.pass();

		vault.restore(await open());
		const restored = await passwords(vault);
		const report = vault.merge(phone, base);
		expect(report.conflicts).toEqual([]);
		expect(await passwords(vault)).toEqual(restored);

		// And the other device takes the restored vault over.
		phone.merge(vault, base);
		expect(await passwords(phone)).toEqual(restored);
		// Even without the copy both started from, where the later change wins.
		const tablet = await open(before);
		tablet.merge(vault);
		expect(await passwords(tablet)).toEqual(restored);
	});

	test("can be undone by going back to the copy from just before it", async () => {
		const { vault, open, time } = await vaultWithBackup();
		const before = await vault.seal();
		const was = await passwords(vault);

		vault.restore(await open());
		time.pass();
		vault.restore(await open(before));
		expect(await passwords(vault)).toEqual(was);
		expect(new Set(vault.deleted.map((entry) => entry.id)).size).toBe(vault.deleted.length);
		expect(vault.items.some((item) => vault.deleted.some((entry) => entry.id === item.id))).toBe(false);
		await VaultFile.open(await vault.seal(), password);
	});

	test("changes nothing when the copy holds the same", async () => {
		const { vault, open } = await vaultWithBackup();
		const text = await vault.seal();
		const items = [...vault.items];
		const deleted = [...vault.deleted];

		vault.restore(await open(text));
		expect(vault.items).toEqual(items);
		expect(vault.deleted).toEqual(deleted);
	});

	test("gives times that only move forward, also when the clock was set back", async () => {
		const { vault, ids, open, time } = await vaultWithBackup();
		const changed = Date.parse(vault.items.find((item) => item.id === ids["burrowgate.org"])!.updatedAt!);
		time.set(start - 60_000);

		vault.restore(await open());
		expect(Date.parse(vault.items.find((item) => item.id === ids["burrowgate.org"])!.updatedAt!)).toBeGreaterThan(changed);
	});

	test("is refused for another vault, a locked copy and a copy from before a new master password", async () => {
		const { vault, open } = await vaultWithBackup();
		const reason = (work: () => void) => {
			try {
				work();
			} catch (caught) {
				if (caught instanceof VaultFileError) return caught.reason;
				throw caught;
			}
			return "no error";
		};
		const items = [...vault.items];

		const other = await VaultFile.create(password, { costs });
		expect(reason(() => vault.restore(other))).toBe("different-vault");

		const locked = await open();
		locked.lock();
		expect(reason(() => vault.restore(locked))).toBe("locked");

		const earlier = await open();
		await vault.changePassword("a new and long master password", costs);
		expect(reason(() => vault.restore(earlier))).toBe("different-vault");
		expect(vault.items.map((item) => item.id)).toEqual(items.map((item) => item.id));
	});
});
