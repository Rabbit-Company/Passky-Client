import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { KdfPins } from "../../src/core/kdf-pins.ts";
import { LocalAccount } from "../../src/core/local-account.ts";
import { s3Opener, type StorageSettings } from "../../src/core/vault-storage.ts";
import { restore } from "../../src/core/connect.ts";
import { lockedSnapshot, snapshotKeys } from "../../src/core/snapshot-lock.ts";
import { storeInbox } from "../../src/core/vault-files.ts";
import { autofillVaultFiles } from "../../src/platform/autofill-vault.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { VaultFile } from "../../src/vault-file/index.ts";
import { fakeS3 } from "../support/s3.ts";
import { memoryVaultFiles, type MemoryVaultFiles } from "../support/vault-files.ts";
import { testPlatform } from "./support.ts";

setDefaultTimeout(30_000);

const password = "correct horse battery staple";
const newPassword = "a new and long master password";
const fast = { memory: 19_456, iterations: 2, parallelism: 1 };
const login = (website: string) => emptyEntry({ website, username: "ana", password: "4d7f2a9c1e8b" });

const s3 = fakeS3();
const place: StorageSettings = { ...s3.settings, object: "Personal.passky" };
const host = new URL(s3.endpoint).host;
const opened: LocalAccount[] = [];
let root: HTMLElement;
let files: MemoryVaultFiles;

afterAll(() => s3.stop());
beforeEach(() => {
	files = memoryVaultFiles();
	s3.objects.clear();
	s3.requests.length = 0;
	s3.ignoreConditions = false;
	LocalAccount.storage = s3Opener();
	// A sync runs when a test asks for one, so no test sees the sync of another.
	LocalAccount.syncDelay = 3_600_000;
});
afterEach(() => {
	for (const account of opened.splice(0)) account.lock();
	for (const dialog of document.querySelectorAll("dialog")) dialog.remove();
});

async function until(check: () => boolean, timeout = 15_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

const keep = (account: LocalAccount) => (opened.push(account), account);
const buttonNamed = (name: string, scope: ParentNode = root) =>
	[...scope.querySelectorAll("button")].find((button) => button.textContent?.trim() === name || button.getAttribute("aria-label") === name);
const input = (name: string, scope: ParentNode = root) => scope.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
const section = (name: string) => root.querySelector<HTMLElement>(`section[aria-label="${name}"]`);
const dialog = () => document.querySelector<HTMLDialogElement>("dialog[open]");
const status = () => root.querySelector<HTMLElement>("[data-sync-status]")?.textContent ?? "";
const toasts = () => document.body.textContent ?? "";

function set(field: HTMLInputElement, value: string) {
	field.value = value;
	field.dispatchEvent(new Event("input", { bubbles: true }));
}

function fill(scope: ParentNode, settings: StorageSettings) {
	for (const name of ["endpoint", "region", "bucket", "accessKeyId", "secretAccessKey", "object"] as const)
		set(input(`storage-${name}`, scope), settings[name]);
}

function start(): Promise<Context> {
	root = document.createElement("div");
	document.body.replaceChildren(root);
	return startApp(root, testPlatform({ name: "app", vaults: files }), "10.0.0");
}

/** The settings of a vault on this device that has one login. */
async function settingsOf(account?: LocalAccount): Promise<{ context: Context; account: LocalAccount }> {
	const vault = account ?? keep(await LocalAccount.create(files, "Personal", password, fast));
	if (!account) await vault.add(login("burrowgate.org"));
	const context = await start();
	context.setAccount(vault);
	context.show({ name: "main", section: "settings" });
	return { context, account: vault };
}

/** A vault on this device that syncs, and the same vault on a second device. */
async function synced() {
	const laptop = keep(await LocalAccount.create(files, "Personal", password, fast));
	await laptop.add(login("burrowgate.org"));
	await laptop.startSync(place, password);
	const phone = keep(await LocalAccount.download(memoryVaultFiles(), place, password));
	return { laptop, phone };
}

describe("the sync of a local vault in the settings", () => {
	test("is set up with the storage and the master password", async () => {
		const { account } = await settingsOf();
		const row = section("Sync")!;
		expect(row.textContent).toContain("Sync with your own storage");
		expect(row.querySelector("[data-sync-status]")).toBeNull();

		buttonNamed("Sync with your storage", row)!.click();
		await until(() => dialog() !== null);
		const form = dialog()!;
		// The file is named after the vault, and the region is the one Cloudflare R2 takes.
		expect(input("storage-object", form).value).toBe("Personal.passky");
		expect(input("storage-region", form).value).toBe("auto");
		const submit = () => buttonNamed("Start syncing", form)!.click();

		fill(form, { ...place, endpoint: "http://storage.example", bucket: "Not A Bucket" });
		set(input("password", form), password);
		submit();
		await until(() => form.textContent!.includes("Enter an address that starts with https://"));
		expect(form.textContent).toContain("This value is not valid.");
		expect(s3.requests.length).toBe(0);

		fill(form, { ...place, secretAccessKey: "not-the-secret" });
		submit();
		await until(() => form.textContent!.includes("The storage refused the access keys."));

		fill(form, place);
		set(input("password", form), "not the password");
		submit();
		await until(() => form.textContent!.includes("Master password is incorrect."));
		expect(account.storageSettings).toBeNull();
		expect(s3.objects.size).toBe(0);

		set(input("password", form), password);
		submit();
		await until(() => account.storageSettings !== null && dialog() === null);
		expect(toasts()).toContain("This vault now syncs with your storage.");
		expect((await VaultFile.open(s3.objects.get("Personal.passky")!, password)).items.length).toBe(1);

		const now = section("Sync")!;
		expect(now.textContent).toContain(`Syncing with ${host}`);
		expect(now.textContent).toContain("vaults/Personal.passky");
		expect(status()).toBe("Up to date with your storage");
		// The secret key is nowhere on the screen.
		expect(root.textContent).not.toContain(place.secretAccessKey);
	});

	test("shows what another device changed as soon as a sync brought it", async () => {
		const { laptop, phone } = await synced();
		const { context } = await settingsOf(laptop);
		context.show({ name: "main", section: "vault" });
		await until(() => root.textContent!.includes("burrowgate.org"));

		await phone.add(login("from-phone.example"));
		await phone.sync();
		await laptop.sync();
		await until(() => root.textContent!.includes("from-phone.example"));
		expect(root.textContent).toContain("Up to date with your storage");
	});

	test("syncs when asked, says when the storage can not be reached, and stops", async () => {
		const { laptop } = await synced();
		await settingsOf(laptop);
		await laptop.sync();
		await until(() => status() === "Up to date with your storage");

		const requests = s3.requests.length;
		buttonNamed("Sync now")!.click();
		await until(() => s3.requests.length > requests);
		expect(s3.requests.slice(requests)).toEqual(["GET Personal.passky 304"]);

		LocalAccount.storage = s3Opener(() => Promise.reject(new TypeError("fetch failed")));
		buttonNamed("Sync now")!.click();
		await until(() => status().includes("The storage could not be reached."));
		LocalAccount.storage = s3Opener();

		const stored = s3.objects.get("Personal.passky");
		buttonNamed("Stop syncing?")!.click();
		await until(() => dialog() !== null);
		expect(dialog()!.textContent).toContain("The copy in your storage is not deleted.");
		buttonNamed("Stop syncing", dialog()!)!.click();
		await until(() => laptop.storageSettings === null && dialog() === null);
		expect(section("Sync")!.textContent).toContain("Sync with your own storage");
		expect(s3.objects.get("Personal.passky")).toBe(stored);
	});

	test("asks for the new master password after it was changed on another device", async () => {
		const { laptop, phone } = await synced();
		await phone.changeMasterPassword(password, newPassword, "", new KdfPins(memoryStore()), fast);
		await settingsOf(laptop);
		await laptop.syncQuietly();
		await until(() => status().includes("another master password"));

		buttonNamed("Enter password")!.click();
		await until(() => dialog() !== null);
		const form = dialog()!;
		expect(form.textContent).toContain("This vault got a new master password on another device.");

		set(input("password", form), password);
		buttonNamed("Continue", form)!.click();
		await until(() => form.textContent!.includes("This master password does not open the copy in your storage."));

		set(input("password", form), newPassword);
		buttonNamed("Continue", form)!.click();
		await until(() => dialog() === null && status() === "Up to date with your storage");
		expect(toasts()).toContain("This device now uses the new master password.");
		expect(await laptop.verifyMasterPassword(newPassword)).toBe(true);
		expect(buttonNamed("Enter password")).toBeUndefined();
	});

	test("does not go back to an old master password, and offers to replace the copy instead", async () => {
		const { laptop } = await synced();
		const old = s3.objects.get("Personal.passky")!;
		await laptop.changeMasterPassword(password, newPassword, "", new KdfPins(memoryStore()), fast);
		expect(await laptop.unlock(newPassword)).toBe(true);
		s3.objects.set("Personal.passky", old);

		await settingsOf(laptop);
		await laptop.syncQuietly();
		await until(() => buttonNamed("Enter password") !== undefined);
		buttonNamed("Enter password")!.click();
		await until(() => dialog() !== null);
		set(input("password", dialog()!), password);
		buttonNamed("Continue", dialog()!)!.click();
		await until(() => dialog()!.textContent!.includes("from before the master password was changed"));
		expect(await laptop.verifyMasterPassword(newPassword)).toBe(true);

		buttonNamed("Use the vault on this device instead", dialog()!)!.click();
		await until(() => dialog()?.textContent?.includes("Replace the copy in your storage?") ?? false);
		set(input("password", dialog()!), newPassword);
		buttonNamed("Replace copy", dialog()!)!.click();
		await until(() => dialog() === null && status() === "Up to date with your storage");
		expect(toasts()).toContain("The copy in your storage was replaced.");
		expect((await VaultFile.open(s3.objects.get("Personal.passky")!, newPassword)).items.length).toBe(1);
	});
});

describe("the sign in screen", () => {
	test("gets a vault from a storage and opens it with the master password", async () => {
		const elsewhere = keep(await LocalAccount.create(memoryVaultFiles(), "Personal", password, fast));
		await elsewhere.add(login("burrowgate.org"));
		await elsewhere.startSync(place, password);

		const context = await start();
		buttonNamed("Local vault")!.click();
		await until(() => buttonNamed("Get from your storage") !== undefined);
		buttonNamed("Get from your storage")!.click();
		await until(() => dialog() !== null);
		expect(dialog()!.textContent).toContain("Get a vault from your storage");
		fill(dialog()!, place);
		buttonNamed("Continue", dialog()!)!.click();
		await until(() => dialog() === null);

		const select = root.querySelector<HTMLSelectElement>("select[name=vault]")!;
		expect(select.selectedOptions[0]!.textContent).toBe("Personal (from your storage)");
		// Nothing is kept before the master password opened the copy.
		expect(await files.list()).toEqual([]);

		set(input("password"), "not the password");
		root.querySelector("form")!.requestSubmit();
		await until(() => root.querySelector("[role=alert]")?.textContent?.includes("Master password is incorrect.") ?? false);
		expect(await files.list()).toEqual([]);

		set(input("password"), password);
		root.querySelector("form")!.requestSubmit();
		await until(() => context.account !== null);
		keep(context.account as LocalAccount);
		expect(context.account!.local).toBe(true);
		expect(context.account!.username).toBe("Personal");
		expect((context.account as LocalAccount).storageSettings).toEqual(place);
		expect(await files.list()).toEqual(["Personal"]);
		await until(() => root.textContent!.includes("burrowgate.org"));
	});
});

describe("a local vault on a phone where AutoFill runs outside the app", () => {
	test("shows what AutoFill saved as soon as Passky comes back to the front", async () => {
		const shared = memoryStore();
		files.inbox = storeInbox(shared);
		const { context, account } = await settingsOf();
		context.show({ name: "main", section: "vault" });
		await until(() => root.textContent!.includes("burrowgate.org"));

		// AutoFill opens the vault of the saved session with the keys Face ID gave it, and saves a login.
		const snapshot = account.snapshot();
		const vaults = autofillVaultFiles(shared);
		vaults.hold(lockedSnapshot(snapshot));
		const filling = keep((await restore(lockedSnapshot(snapshot), null, undefined, vaults)) as LocalAccount);
		expect(await filling.unlockWith(snapshotKeys(snapshot))).toBe(true);
		await filling.add(login("saved-while-filling.example"));
		expect(root.textContent).not.toContain("saved-while-filling.example");

		window.dispatchEvent(new Event("focus"));
		await until(() => root.textContent!.includes("saved-while-filling.example"));
		expect((await VaultFile.open(files.files.get("Personal")!, password)).items.length).toBe(2);
	});
});
