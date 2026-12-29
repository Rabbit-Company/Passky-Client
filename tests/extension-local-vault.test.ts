import { afterAll, afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { restore } from "../src/core/connect.ts";
import { LocalAccount } from "../src/core/local-account.ts";
import { lockedSnapshot } from "../src/core/snapshot-lock.ts";
import type { VaultFiles } from "../src/core/vault-files.ts";
import { s3Opener, type StorageSettings } from "../src/core/vault-storage.ts";
import { freshVault, openVault } from "../src/extension/fresh-vault.ts";
import { browserVaultFiles } from "../src/platform/browser-vault-files.ts";
import { allowStorage, extensionPlatform, keepStorageAccess } from "../src/platform/extension.ts";
import { SESSION_KEY } from "../src/platform/extension-api.ts";
import { fakeS3 } from "./support/s3.ts";
import { fakeExtension } from "./support/extension.ts";
import { memoryRecords } from "./support/vault-records.ts";

const password = "correct horse battery staple";
const costs = { memory: 19_456, iterations: 2, parallelism: 1 };
const login = (website: string) => emptyEntry({ website, username: "ana", password: "4d7f2a9c1e8b" });
const websites = (account: { entries: readonly { website: string }[] } | null) => account?.entries.map((entry) => entry.website).sort();

const s3 = fakeS3();
const place: StorageSettings = { ...s3.settings, object: "Family.passky" };
let files: VaultFiles;
let vaults = 0;

afterAll(() => s3.stop());
beforeEach(() => {
	files = browserVaultFiles(memoryRecords());
	s3.objects.clear();
	s3.requests.length = 0;
	LocalAccount.storage = s3Opener();
	LocalAccount.syncDelay = 3_600_000;
});
afterEach(() => setSystemTime());

/** The popup of the extension with a local vault open, and the session it saved for the background. */
async function popup() {
	const fake = fakeExtension();
	// A vault of its own for every test, so none counts as synced by the test before.
	const account = await LocalAccount.createSynced(files, `Family ${++vaults}`, password, place, costs);
	await account.add(login("burrowgate.org"));
	await account.sync();
	const save = () => fake.api.storage.session.set({ [SESSION_KEY]: { snapshot: account.snapshot(), lockAt: Date.now() + 600_000 } });
	await save();
	return { fake, account, save };
}

describe("the browser extension with a local vault", () => {
	test("asks the browser for the address of the storage, and for nothing it could not be given", async () => {
		const fake = fakeExtension();
		expect(await allowStorage(fake.api, "https://abc123.r2.cloudflarestorage.com")).toBe(true);
		expect(await allowStorage(fake.api, "https://s3.eu-central-1.amazonaws.com:443/path")).toBe(true);
		expect(await allowStorage(fake.api, "http://localhost:9000")).toBe(true);
		expect([...fake.granted].sort()).toEqual(["http://localhost/*", "https://abc123.r2.cloudflarestorage.com/*", "https://s3.eu-central-1.amazonaws.com/*"]);

		// Another address of this computer is not one the manifest lets the extension ask for.
		expect(await allowStorage(fake.api, "http://127.0.0.1:9000")).toBe(true);
		expect(fake.granted.size).toBe(3);
		expect(await allowStorage(fake.api, "not an address")).toBe(false);

		fake.denyPermissions();
		expect(await allowStorage(fake.api, "https://other.example")).toBe(false);
		expect(fake.granted.has("https://other.example/*")).toBe(false);
	});

	test("keeps the address of the storage when the access to websites is turned off", async () => {
		const fake = fakeExtension();
		const platform = extensionPlatform(fake.api);
		expect(await platform.allowStorage!("https://abc123.r2.cloudflarestorage.com")).toBe(true);
		expect(await platform.passkeyProvider!.enable()).toBe(true);
		expect(fake.granted.has("https://*/*")).toBe(true);

		// A browser that takes the address of the storage back with all the others, as this one does.
		const remove = fake.api.permissions.remove;
		fake.api.permissions.remove = async (permissions) => {
			if (permissions.origins?.includes("https://*/*")) fake.granted.clear();
			return remove(permissions);
		};
		await platform.passkeyProvider!.disable();
		expect([...fake.granted]).toEqual(["https://abc123.r2.cloudflarestorage.com/*"]);

		// Where the browser refuses the question at that point, syncing from the settings asks again.
		fake.granted.clear();
		fake.denyPermissions();
		await keepStorageAccess(fake.api);
		expect(fake.granted.size).toBe(0);
		expect(await platform.allowStorage!("https://abc123.r2.cloudflarestorage.com")).toBe(false);
	});

	test("remembers only the few storages that were allowed last", async () => {
		const fake = fakeExtension();
		for (let number = 1; number <= 10; number++) expect(await allowStorage(fake.api, `https://storage-${number}.example`)).toBe(true);
		expect(await allowStorage(fake.api, "https://storage-3.example")).toBe(true);
		const kept = (await fake.api.storage.local.get("storageOrigins")).storageOrigins as string[];
		expect(kept).toHaveLength(8);
		expect(kept.at(-1)).toBe("https://storage-3.example/*");
		expect(kept).not.toContain("https://storage-1.example/*");
		// An address that was never asked for, such as one of this computer, is not remembered.
		await allowStorage(fake.api, "http://127.0.0.1:9000");
		expect((await fake.api.storage.local.get("storageOrigins")).storageOrigins).toEqual(kept);
	});

	test("opens the vault in the background from the copy the browser keeps", async () => {
		const { fake, account } = await popup();
		const opened = await openVault(fake.api, files);
		expect(opened?.local).toBe(true);
		expect(opened?.locked).toBe(false);
		expect(websites(opened)).toEqual(["burrowgate.org"]);
		expect(opened?.entries[0]!.password).toBe("4d7f2a9c1e8b");

		// Without the copies of this browser there is nothing to open, and a locked session stays closed.
		expect(await openVault(fake.api, null)).toBeNull();
		await fake.api.storage.session.set({ [SESSION_KEY]: { snapshot: lockedSnapshot(account.snapshot()), lockAt: Date.now() + 600_000 } });
		expect(await openVault(fake.api, files)).toBeNull();
	});

	test("gives the background the vault as the popup last saved it", async () => {
		const { fake, account, save } = await popup();
		const currentVault = freshVault(fake.api, 10_000, files);
		expect(websites(await currentVault())).toEqual(["burrowgate.org"]);

		// The saved session names the version of the vault, so it changes with the vault and the background reads again.
		const before = JSON.stringify(account.snapshot());
		await account.add(login("added-in-the-popup.example"));
		expect(JSON.stringify(account.snapshot())).not.toBe(before);
		await save();
		expect(websites(await currentVault())).toEqual(["added-in-the-popup.example", "burrowgate.org"]);

		await fake.api.storage.session.remove(SESSION_KEY);
		expect(await currentVault()).toBeNull();
	});

	test("shows the popup what the background saved", async () => {
		const { fake, account } = await popup();
		const background = (await freshVault(fake.api, 10_000, files)())!;
		await background.add(login("saved-from-a-page.example"));

		expect(await account.catchUp()).toBe(true);
		expect(websites(account)).toEqual(["burrowgate.org", "saved-from-a-page.example"]);
		// A popup that opens later reads it from the browser's copy.
		const later = await restore(account.snapshot(), null, undefined, files);
		expect(websites(later)).toEqual(["burrowgate.org", "saved-from-a-page.example"]);
	});

	test("does not ask the storage every time the saved session is opened", async () => {
		const { fake } = await popup();
		LocalAccount.syncDelay = 1;
		s3.requests.length = 0;

		for (let count = 0; count < 5; count++) {
			const opened = (await openVault(fake.api, files)) as LocalAccount;
			expect(await opened.refreshIfChanged()).toBe(false);
		}
		await Bun.sleep(40);
		expect(s3.requests).toEqual([]);

		// A minute later it is asked again, once.
		setSystemTime(new Date(Date.now() + 61_000));
		await fake.api.storage.session.set({ [SESSION_KEY]: { ...(await fake.api.storage.session.get(SESSION_KEY))[SESSION_KEY]!, lockAt: Date.now() + 600_000 } });
		const opened = (await openVault(fake.api, files)) as LocalAccount;
		await opened.refreshIfChanged();
		expect(s3.requests.length).toBeGreaterThan(0);
		const asked = s3.requests.length;
		await ((await openVault(fake.api, files)) as LocalAccount).refreshIfChanged();
		await Bun.sleep(40);
		expect(s3.requests.length).toBe(asked);
	});

	test("still sends what the background saved to the storage", async () => {
		const { fake } = await popup();
		LocalAccount.syncDelay = 1;
		s3.requests.length = 0;
		const background = (await openVault(fake.api, files)) as LocalAccount;
		await background.add(login("saved-from-a-page.example"));

		const started = Date.now();
		while (!s3.requests.some((request) => request.startsWith("PUT Family.passky 200"))) {
			if (Date.now() - started > 5_000) throw new Error("timed out");
			await Bun.sleep(10);
		}
		const elsewhere = await LocalAccount.download(browserVaultFiles(memoryRecords()), place, password);
		expect(websites(elsewhere)).toEqual(["burrowgate.org", "saved-from-a-page.example"]);
	});
});
