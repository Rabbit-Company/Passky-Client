import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { LocalAccount } from "../../src/core/local-account.ts";
import type { VaultFiles } from "../../src/core/vault-files.ts";
import { s3Opener, type StorageSettings } from "../../src/core/vault-storage.ts";
import { browserVaultFiles } from "../../src/platform/browser-vault-files.ts";
import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { VaultFile } from "../../src/vault-file/index.ts";
import { fakeS3 } from "../support/s3.ts";
import { memoryVaultFiles } from "../support/vault-files.ts";
import { memoryRecords } from "../support/vault-records.ts";
import { testPlatform } from "./support.ts";

setDefaultTimeout(30_000);

const password = "Plum-Lantern-Orbit-Canyon-Velvet-71";
const fast = { memory: 19_456, iterations: 2, parallelism: 1 };
const login = (website: string) => emptyEntry({ website, username: "ana", password: "4d7f2a9c1e8b" });

const s3 = fakeS3();
const place: StorageSettings = { ...s3.settings, object: "Family.passky" };
const opened: LocalAccount[] = [];
let root: HTMLElement;
let files: VaultFiles;

afterAll(() => s3.stop());
beforeEach(() => {
	files = browserVaultFiles(memoryRecords());
	s3.objects.clear();
	s3.requests.length = 0;
	LocalAccount.storage = s3Opener();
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
const alert = () => root.querySelector<HTMLElement>("[role=alert]")!;
const section = (name: string) => root.querySelector<HTMLElement>(`section[aria-label="${name}"]`);
const dialog = () => document.querySelector<HTMLDialogElement>("dialog[open]");

function set(field: HTMLInputElement, value: string) {
	field.value = value;
	field.dispatchEvent(new Event("input", { bubbles: true }));
}

function fill(scope: ParentNode, settings: StorageSettings) {
	for (const name of ["endpoint", "region", "bucket", "accessKeyId", "secretAccessKey", "object"] as const)
		set(input(`storage-${name}`, scope), settings[name]);
}

function start(overrides: Parameters<typeof testPlatform>[0] = {}): Promise<Context> {
	root = document.createElement("div");
	document.body.replaceChildren(root);
	return startApp(root, testPlatform({ name: "web", vaults: files, ...overrides }), "10.0.0");
}

/** A vault that this browser has, which syncs as every vault in a browser does. */
async function existing(): Promise<LocalAccount> {
	const account = keep(await LocalAccount.createSynced(files, "Family", password, place, fast));
	await account.add(login("burrowgate.org"));
	await account.sync();
	return account;
}

async function createScreen(overrides: Parameters<typeof testPlatform>[0] = {}): Promise<Context> {
	const context = await start(overrides);
	context.show({ name: "register" });
	await until(() => buttonNamed("Local vault") !== undefined);
	buttonNamed("Local vault")!.click();
	await until(() => input("vault-name") !== null && !input("vault-name").disabled);
	return context;
}

describe("creating a local vault in a browser", () => {
	test("needs the storage that keeps the vault, and saves it there from the start", async () => {
		const context = await createScreen();
		expect(root.textContent).toContain("A browser can clear what it keeps at any time");
		expect(root.textContent).not.toContain("Keep a copy of the file somewhere safe");
		const submit = () => root.querySelector("form")!.requestSubmit();

		set(input("vault-name"), "Family");
		set(input("password"), password);
		set(input("confirm"), password);
		input("understand").click();
		submit();
		await until(() => !alert().hidden);
		expect(alert().textContent).toContain("Choose the storage that keeps this vault.");
		expect(await files.list()).toEqual([]);

		buttonNamed("Choose your storage")!.click();
		await until(() => dialog() !== null);
		const form = dialog()!;
		// A page can only reach a bucket that lets it in, and the file is named after the vault.
		expect(form.textContent).toContain(`Add ${location.origin} to its CORS rules`);
		expect(input("storage-object", form).value).toBe("Family.passky");
		fill(form, { ...place, endpoint: "http://storage.example" });
		buttonNamed("Continue", form)!.click();
		await until(() => form.textContent!.includes("Enter an address that starts with https://"));
		fill(form, place);
		buttonNamed("Continue", form)!.click();
		await until(() => dialog() === null);
		expect(root.querySelector("[data-storage-chosen]")!.textContent).toBe(`Kept in ${new URL(place.endpoint).host}/${place.bucket}/Family.passky`);
		expect(s3.requests.length).toBe(0);

		submit();
		await until(() => context.account !== null);
		keep(context.account as LocalAccount);
		expect(context.account!.local).toBe(true);
		expect(await files.list()).toEqual(["Family"]);
		expect((context.account as LocalAccount).storageSettings).toEqual(place);
		expect((await VaultFile.open(s3.objects.get("Family.passky")!, password)).id).toBe((context.account as LocalAccount).vaultId);
	});

	test("keeps nothing in the browser when the storage does not take the vault", async () => {
		const context = await createScreen();
		set(input("vault-name"), "Family");
		set(input("password"), password);
		set(input("confirm"), password);
		input("understand").click();
		buttonNamed("Choose your storage")!.click();
		await until(() => dialog() !== null);
		fill(dialog()!, { ...place, secretAccessKey: "not-the-secret" });
		buttonNamed("Continue", dialog()!)!.click();
		await until(() => dialog() === null);

		root.querySelector("form")!.requestSubmit();
		await until(() => !alert().hidden);
		expect(alert().textContent).toContain("The storage refused the access keys.");
		expect(context.account).toBeNull();
		expect(await files.list()).toEqual([]);
		expect(s3.objects.size).toBe(0);
	});

	test("does not take the place of another vault that the storage already has", async () => {
		const other = keep(await LocalAccount.create(memoryVaultFiles(), "Family", password, fast));
		await other.startSync(place, password);
		const before = s3.objects.get("Family.passky");

		await expect(LocalAccount.createSynced(files, "Family", password, place, fast)).rejects.toThrow();
		expect(await files.list()).toEqual([]);
		expect(s3.objects.get("Family.passky")).toBe(before);
	});

	test("asks the browser first where it has to allow the storage, and stops when it does not", async () => {
		const asked: string[] = [];
		let allowed = false;
		await createScreen({ name: "app", allowStorage: async (endpoint) => (asked.push(endpoint), allowed) });
		buttonNamed("Choose your storage")!.click();
		await until(() => dialog() !== null);
		const form = dialog()!;
		// Only a website needs a rule at the bucket.
		expect(form.textContent).not.toContain("CORS");
		fill(form, place);
		buttonNamed("Continue", form)!.click();
		await until(() => form.textContent!.includes("Passky needs your permission to reach this storage."));
		expect(root.querySelector<HTMLElement>("[data-storage-chosen]")!.hidden).toBe(true);

		allowed = true;
		buttonNamed("Continue", form)!.click();
		await until(() => dialog() === null);
		expect(asked).toEqual([place.endpoint, place.endpoint]);
		expect(root.querySelector<HTMLElement>("[data-storage-chosen]")!.hidden).toBe(false);
	});
});

describe("a local vault in a browser", () => {
	test("is opened from this browser or gotten from the storage, never from a file alone", async () => {
		(await existing()).lock();
		const context = await start();
		buttonNamed("Local vault")!.click();
		await until(() => root.querySelector("select[name=vault]") !== null);
		expect(buttonNamed("Get from your storage")).toBeDefined();
		expect(buttonNamed("Open a vault file")).toBeUndefined();

		set(input("password"), password);
		root.querySelector("form")!.requestSubmit();
		await until(() => context.account !== null);
		keep(context.account as LocalAccount);
		await until(() => root.textContent!.includes("burrowgate.org"));
	});

	test("can change its storage but never stops syncing", async () => {
		const account = await existing();
		const context = await start();
		context.setAccount(account);
		context.show({ name: "main", section: "settings" });
		await until(() => section("Sync") !== null);
		const sync = section("Sync")!;
		expect(buttonNamed("Stop syncing", sync)).toBeUndefined();
		expect(sync.textContent).not.toContain("Stop syncing");
		await expect(account.stopSync()).rejects.toThrow();
		expect(account.storageSettings).toEqual(place);

		buttonNamed("Change storage", sync)!.click();
		await until(() => dialog() !== null);
		const form = dialog()!;
		expect(input("storage-object", form).value).toBe("Family.passky");
		expect(input("storage-secretAccessKey", form).value).toBe(place.secretAccessKey);
		set(input("storage-object", form), "moved/Family.passky");
		set(input("password", form), password);
		buttonNamed("Save", form)!.click();
		await until(() => dialog() === null && account.storageSettings?.object === "moved/Family.passky");
		expect(document.body.textContent).toContain("Storage changed");
		expect((await VaultFile.open(s3.objects.get("moved/Family.passky")!, password)).items.length).toBe(1);
		// The copy in the old place stays there.
		expect(s3.objects.has("Family.passky")).toBe(true);

		await account.add(login("after-the-move.example"));
		await account.sync();
		expect((await VaultFile.open(s3.objects.get("moved/Family.passky")!, password)).items.length).toBe(2);
		expect((await VaultFile.open(s3.objects.get("Family.passky")!, password)).items.length).toBe(1);
	});

	test("is not made as a copy of an account, because that copy would have no storage", async () => {
		const account = await existing();
		const context = await start();
		context.setAccount(account);
		context.show({ name: "main", section: "transfer" });
		await until(() => section("Local vaults") !== null);
		expect(section("Local vaults")!.textContent).toContain("Bring in a local vault");
		expect(section("Local vaults")!.textContent).not.toContain("Copy to a new local vault");
	});
});

describe("the sync of a local vault in the app", () => {
	test("can change its storage and stop syncing", async () => {
		const desktop = memoryVaultFiles();
		const account = keep(await LocalAccount.create(desktop, "Family", password, fast));
		await account.startSync(place, password);
		const context = await start({ name: "app", vaults: desktop });
		context.setAccount(account);
		context.show({ name: "main", section: "settings" });
		await until(() => section("Sync") !== null);
		expect(buttonNamed("Stop syncing", section("Sync")!)).toBeDefined();

		buttonNamed("Change storage", section("Sync")!)!.click();
		await until(() => dialog() !== null);
		expect(dialog()!.textContent).not.toContain("CORS");
	});
});
