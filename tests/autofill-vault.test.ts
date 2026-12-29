import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { restore } from "../src/core/connect.ts";
import { KdfPins } from "../src/core/kdf-pins.ts";
import { LocalAccount } from "../src/core/local-account.ts";
import { lockedSnapshot, snapshotKeys } from "../src/core/snapshot-lock.ts";
import type { AccountSnapshot, LocalSnapshot } from "../src/core/snapshot.ts";
import { storeInbox, vaultInboxKey } from "../src/core/vault-files.ts";
import { s3Opener } from "../src/core/vault-storage.ts";
import { autofillVaultFiles } from "../src/platform/autofill-vault.ts";
import { iosAutofillPlatform, type AutofillBridge } from "../src/platform/ios-autofill.ts";
import { memoryStore, type KeyValueStore } from "../src/platform/storage.ts";
import { VaultFile } from "../src/vault-file/index.ts";
import { fakeS3 } from "./support/s3.ts";
import { memoryVaultFiles, type MemoryVaultFiles } from "./support/vault-files.ts";

const password = "correct horse battery staple";
const costs = { memory: 19_456, iterations: 2, parallelism: 1 };
const login = (website: string) => emptyEntry({ website, username: "ana", password: "4d7f2a9c1e8b" });
const websites = (account: LocalAccount) => account.entries.map((entry) => entry.website).sort();

const s3 = fakeS3();
afterAll(() => s3.stop());
beforeEach(() => {
	s3.objects.clear();
	s3.requests.length = 0;
	LocalAccount.storage = s3Opener();
	LocalAccount.syncDelay = 3_600_000;
});

/** The app on a system where AutoFill runs outside it: its vault files, and the store the two share. */
async function app() {
	const shared = memoryStore();
	const files: MemoryVaultFiles = Object.assign(memoryVaultFiles(), { inbox: storeInbox(shared) });
	const account = await LocalAccount.create(files, "Personal", password, costs);
	await account.add(login("burrowgate.org"));
	await account.add(login("lanternfold.net"));
	return { shared, files, account };
}

/** What the app saved for AutoFill: the session without its keys, and the keys that Face ID gives back. */
function saved(account: LocalAccount) {
	const snapshot = account.snapshot();
	return { locked: lockedSnapshot(snapshot) as LocalSnapshot, keys: snapshotKeys(snapshot) };
}

/** AutoFill as it starts: it has the saved session and the shared store, and opens the vault with the keys. */
async function autofill(shared: KeyValueStore, session: ReturnType<typeof saved>) {
	const vaults = autofillVaultFiles(shared);
	vaults.hold(JSON.parse(JSON.stringify(session.locked)));
	const account = (await restore(session.locked as AccountSnapshot, null, undefined, vaults)) as LocalAccount;
	expect(account.locked).toBe(true);
	expect(await account.unlockWith(session.keys)).toBe(true);
	return account;
}

describe("the saved session of a local vault", () => {
	test("carries the encrypted vault file only where AutoFill needs it", async () => {
		const { files, account } = await app();
		const { locked } = saved(account);
		expect(locked.file).toBe(files.files.get("Personal")!);
		expect(locked.keys).toBeNull();
		expect(JSON.stringify(locked)).not.toContain("burrowgate");

		const desktop = await LocalAccount.create(memoryVaultFiles(), "Personal", password, costs);
		expect("file" in desktop.snapshot()).toBe(false);
	});
});

describe("a local vault in AutoFill", () => {
	test("opens from the saved session without a way to the vault files", async () => {
		const { shared, account } = await app();
		const filling = await autofill(shared, saved(account));
		expect(filling.local).toBe(true);
		expect(filling.vaultId).toBe(account.vaultId);
		expect(websites(filling)).toEqual(["burrowgate.org", "lanternfold.net"]);
		expect(filling.entries.find((entry) => entry.website === "burrowgate.org")!.password).toBe("4d7f2a9c1e8b");
		// Only reading leaves nothing behind.
		expect(await shared.get(vaultInboxKey(account.vaultId))).toBeNull();
	});

	test("stays closed without a vault in the session, and for other keys", async () => {
		const { shared, account } = await app();
		const session = saved(account);

		const vaults = autofillVaultFiles(shared);
		vaults.hold({ ...session.locked, file: undefined });
		await expect(restore(session.locked as AccountSnapshot, null, undefined, vaults)).rejects.toThrow();
		vaults.hold({ kind: "rest" });
		expect(await vaults.list()).toEqual([]);

		vaults.hold(session.locked);
		const locked = (await restore(session.locked as AccountSnapshot, null, undefined, vaults)) as LocalAccount;
		expect(await locked.unlockWith({ vaultKey: btoa("0".repeat(32)) })).toBe(false);
		expect(await locked.unlockWith(null)).toBe(false);
		expect(locked.locked).toBe(true);
	});

	test("leaves what it changed for the app, which takes it in", async () => {
		const { shared, files, account } = await app();
		const before = files.files.get("Personal");
		const filling = await autofill(shared, saved(account));

		await filling.add(login("saved-while-filling.example"));
		expect(websites(filling)).toContain("saved-while-filling.example");
		// The vault file of the app is out of reach, so it is as it was. The change waits in the shared store, encrypted.
		expect(files.files.get("Personal")).toBe(before);
		const waiting = (await shared.get(vaultInboxKey(account.vaultId)))!;
		expect(waiting).not.toContain("saved-while-filling");
		expect((await VaultFile.open(waiting, password)).items.length).toBe(3);

		// The app is still open in the background and comes back to the front.
		expect(await account.catchUp()).toBe(true);
		expect(websites(account)).toEqual(["burrowgate.org", "lanternfold.net", "saved-while-filling.example"]);
		expect((await VaultFile.open(files.files.get("Personal")!, password)).items.length).toBe(3);
		expect(await shared.get(vaultInboxKey(account.vaultId))).toBeNull();
		expect(await account.catchUp()).toBe(false);
		// The session the app saves from now on has it too.
		expect((await VaultFile.open(saved(account).locked.file!, password)).items.length).toBe(3);
	});

	test("is taken in when the app is unlocked or started the next time", async () => {
		const { shared, files, account } = await app();
		const session = saved(account);
		account.lock();

		const filling = await autofill(shared, session);
		await filling.add(login("saved-while-locked.example"));
		expect(await account.unlock(password)).toBe(true);
		expect(websites(account)).toContain("saved-while-locked.example");
		expect(await shared.get(vaultInboxKey(account.vaultId))).toBeNull();

		const again = await autofill(shared, saved(account));
		await again.add(login("saved-while-closed.example"));
		const restarted = (await restore(account.snapshot(), null, undefined, files)) as LocalAccount;
		expect(websites(restarted)).toEqual(["burrowgate.org", "lanternfold.net", "saved-while-closed.example", "saved-while-locked.example"]);
		expect((await VaultFile.open(files.files.get("Personal")!, password)).items.length).toBe(4);
	});

	test("starts from what it left the last time while the app has not run since", async () => {
		const { shared, account } = await app();
		const session = saved(account);

		const first = await autofill(shared, session);
		await first.add(login("first.example"));
		const second = await autofill(shared, session);
		expect(websites(second)).toContain("first.example");
		await second.add(login("second.example"));

		expect(await account.catchUp()).toBe(true);
		expect(websites(account)).toEqual(["burrowgate.org", "first.example", "lanternfold.net", "second.example"]);
	});

	test("does not undo what the app changed in the meantime", async () => {
		const { shared, account } = await app();
		const session = saved(account);
		const first = await autofill(shared, session);
		await first.add(login("from-autofill.example"));

		// The app, locked while AutoFill ran, saves a session again before it took the change in.
		await account.removeMany([account.entries.find((entry) => entry.website === "lanternfold.net")!.id]);
		const changed = account.entries.find((entry) => entry.website === "burrowgate.org")!;
		await account.update(changed.id, { ...changed, password: "Changed-In-The-App-2" });
		await account.add(login("from-the-app.example"));
		const later = saved(account);
		await shared.set(vaultInboxKey(account.vaultId), (await shared.get(vaultInboxKey(account.vaultId)))!);

		// AutoFill sees both: the newer session and what it left before.
		const second = await autofill(shared, later);
		expect(websites(second)).toEqual(["burrowgate.org", "from-autofill.example", "from-the-app.example"]);
		expect(second.entries.find((entry) => entry.website === "burrowgate.org")!.password).toBe("Changed-In-The-App-2");

		expect(await account.catchUp()).toBe(true);
		expect(websites(account)).toEqual(["burrowgate.org", "from-autofill.example", "from-the-app.example"]);
		expect(account.entries.find((entry) => entry.website === "burrowgate.org")!.password).toBe("Changed-In-The-App-2");
	});

	test("never talks to the storage the vault syncs with", async () => {
		const { shared, account } = await app();
		await account.startSync({ ...s3.settings, object: "Personal.passky" }, password);
		const requests = s3.requests.length;
		LocalAccount.syncDelay = 1;

		const filling = await autofill(shared, saved(account));
		expect(filling.storageSettings).not.toBeNull();
		expect(filling.syncStatus).toEqual({ state: "off" });
		await filling.add(login("saved-while-filling.example"));
		expect(await filling.sync()).toBe(false);
		await filling.refresh();
		await Bun.sleep(30);
		expect(s3.requests.length).toBe(requests);

		// The app sends it on once it has it.
		LocalAccount.syncDelay = 3_600_000;
		await account.refresh();
		expect((await VaultFile.open(s3.objects.get("Personal.passky")!, password)).items.length).toBe(3);
	});

	test("is not taken in when it was written with a master password from before", async () => {
		const { shared, files, account } = await app();
		const filling = await autofill(shared, saved(account));
		await account.changeMasterPassword(password, "a new and long master password", "", new KdfPins(memoryStore()), costs);

		// AutoFill still had the old vault open and saves into it.
		await filling.add(login("with-the-old-key.example"));
		expect(await account.unlock("a new and long master password")).toBe(true);
		expect(websites(account)).toEqual(["burrowgate.org", "lanternfold.net"]);
		expect(await shared.get(vaultInboxKey(account.vaultId))).toBeNull();
		await expect(VaultFile.open(files.files.get("Personal")!, password)).rejects.toThrow();
	});

	test("is taken in before the master password changes, and goes when the vault is deleted", async () => {
		const { shared, files, account } = await app();
		const filling = await autofill(shared, saved(account));
		await filling.add(login("saved-while-filling.example"));

		await account.changeMasterPassword(password, "a new and long master password", "", new KdfPins(memoryStore()), costs);
		expect(await account.unlock("a new and long master password")).toBe(true);
		expect(websites(account)).toContain("saved-while-filling.example");

		const again = await autofill(shared, saved(account));
		await again.add(login("never-taken-in.example"));
		expect(await shared.get(vaultInboxKey(account.vaultId))).not.toBeNull();
		await account.deleteAccount(new KdfPins(memoryStore()), "a new and long master password");
		expect(await shared.get(vaultInboxKey(account.vaultId))).toBeNull();
		expect(files.files.has("Personal")).toBe(false);
	});

	test("keeps the vault as the file has it when taking the change in can not be saved", async () => {
		const { shared, files, account } = await app();
		const filling = await autofill(shared, saved(account));
		await filling.add(login("saved-while-filling.example"));

		files.failWrites(1);
		expect(await account.catchUp()).toBe(false);
		expect(websites(account)).toEqual(["burrowgate.org", "lanternfold.net"]);
		// It still waits, and goes in the next time.
		expect(await account.catchUp()).toBe(true);
		expect(websites(account)).toContain("saved-while-filling.example");
	});
});

describe("Passky in the iOS AutoFill extension with a local vault", () => {
	function bridgeFor(locked: string, values: Map<string, string>) {
		const sent: string[] = [];
		const bridge: AutofillBridge = {
			async postMessage(message) {
				sent.push(message.command);
				switch (message.command) {
					case "storeGet":
						return values.get(message.key as string) ?? null;
					case "storeSet":
						return void values.set(message.key as string, message.value as string);
					case "storeRemove":
						return void values.delete(message.key as string);
					case "biometricStatus":
						return { available: true, enrolled: true, method: "face-id", enabled: true, unlockable: true, expiresAt: 1 };
					case "biometricLoad":
						return locked;
					default:
						return null;
				}
			},
		};
		return { bridge, sent };
	}

	test("opens the vault of the saved session and never saves that session itself", async () => {
		const realFetch = globalThis.fetch;
		try {
			const { account } = await app();
			const session = saved(account);
			const values = new Map<string, string>();
			const { bridge, sent } = bridgeFor(JSON.stringify(session.locked), values);
			const platform = await iosAutofillPlatform(bridge);

			const loaded = await platform.session!.load();
			const filling = (await restore(loaded!.snapshot as AccountSnapshot, null, undefined, platform.vaults)) as LocalAccount;
			expect(await filling.unlockWith(session.keys)).toBe(true);
			expect(websites(filling)).toEqual(["burrowgate.org", "lanternfold.net"]);

			await filling.add(login("saved-while-filling.example"));
			await platform.session!.save(filling.snapshot(), 0);
			expect(sent).not.toContain("biometricSave");
			expect([...values.keys()]).toEqual([vaultInboxKey(account.vaultId)]);
			// What AutoFill would hand on never holds the vault twice.
			expect("file" in filling.snapshot()).toBe(true);
			expect(platform.storageSend).toBeNull();
		} finally {
			globalThis.fetch = realFetch;
		}
	});
});
