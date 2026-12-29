import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { LocalAccount } from "../../src/core/local-account.ts";
import { s3Opener, type StorageSettings } from "../../src/core/vault-storage.ts";
import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { VaultFile } from "../../src/vault-file/index.ts";
import { fakeS3 } from "../support/s3.ts";
import { memoryVaultFiles, type MemoryVaultFiles } from "../support/vault-files.ts";
import { memoryFolders, type MemoryFolders } from "../support/vault-folders.ts";
import { testPlatform } from "./support.ts";

setDefaultTimeout(30_000);

const password = "correct horse battery staple";
const newPassword = "a new and long master password";
const fast = { memory: 19_456, iterations: 2, parallelism: 1 };
const login = (website: string) => emptyEntry({ website, username: "ana", password: "4d7f2a9c1e8b" });
const path = "/Users/ana/Dropbox/Passky/Personal.passky";

const happyDOM = (window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }).happyDOM;

const s3 = fakeS3();
const storage: StorageSettings = { ...s3.settings, object: "Personal.passky" };
const opened: LocalAccount[] = [];
let root: HTMLElement;
let files: MemoryVaultFiles;
let folders: MemoryFolders;

afterAll(() => s3.stop());
beforeEach(() => {
	files = memoryVaultFiles();
	folders = memoryFolders();
	s3.objects.clear();
	s3.requests.length = 0;
	LocalAccount.storage = s3Opener(null, folders.open);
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
const inFolder = async (file = path) => (await VaultFile.open(folders.files.get(file)!, password)).items.length;

function set(field: HTMLInputElement, value: string) {
	field.value = value;
	field.dispatchEvent(new Event("input", { bubbles: true }));
}

function start(overrides: Parameters<typeof testPlatform>[0] = {}): Promise<Context> {
	root = document.createElement("div");
	document.body.replaceChildren(root);
	return startApp(root, testPlatform({ name: "app", vaults: files, vaultFolders: folders, ...overrides }), "10.0.0");
}

/** The settings of a vault on this device that has one login. */
async function settingsOf(account?: LocalAccount, overrides: Parameters<typeof testPlatform>[0] = {}) {
	const vault = account ?? keep(await LocalAccount.create(files, "Personal", password, fast));
	if (!account) await vault.add(login("burrowgate.org"));
	const context = await start(overrides);
	context.setAccount(vault);
	context.show({ name: "main", section: "settings" });
	await until(() => section("Sync") !== null);
	return { context, account: vault };
}

describe("the sync through a folder in the settings", () => {
	test("is only offered where the app can keep hold of a file outside its own folder", async () => {
		await settingsOf(undefined, { vaultFolders: null });
		expect(section("Sync")!.textContent).toContain("Sync with your own storage");
		expect(section("Sync")!.textContent).not.toContain("Sync through a folder");
		expect(buttonNamed("Sync through a folder", section("Sync")!)).toBeUndefined();
	});

	test("starts with the file the person picks and the master password", async () => {
		const { account } = await settingsOf();
		expect(section("Sync")!.textContent).toContain("Sync through a folder");

		// A file dialog that was closed changes nothing.
		buttonNamed("Sync through a folder", section("Sync")!)!.click();
		await until(() => folders.asked.length === 1);
		await Bun.sleep(30);
		expect(dialog()).toBeNull();
		expect(account.syncPlace).toBeNull();

		folders.chosen = path;
		buttonNamed("Sync through a folder", section("Sync")!)!.click();
		await until(() => dialog() !== null);
		// The file is offered under the name of the vault, and the dialog shows where it goes.
		expect(folders.asked).toEqual(["Personal", "Personal"]);
		const form = dialog()!;
		expect(form.querySelector("[data-folder-path]")!.textContent).toBe(path);
		expect(form.textContent).toContain("Passky keeps an encrypted copy of this vault in the file below");

		set(input("password", form), "not the password");
		buttonNamed("Start syncing", form)!.click();
		await until(() => form.textContent!.includes("Master password is incorrect."));
		expect(folders.files.size).toBe(0);

		set(input("password", form), password);
		buttonNamed("Start syncing", form)!.click();
		await until(() => dialog() === null && account.syncPlace !== null);
		expect(document.body.textContent).toContain("This vault now syncs with your storage.");
		expect(await inFolder()).toBe(1);

		const now = section("Sync")!;
		expect(now.textContent).toContain("Syncing through a folder");
		expect(now.querySelector("[data-sync-place]")!.textContent).toBe(path);
		expect(status()).toBe("Up to date with your storage");
		expect(buttonNamed("Stop syncing", now)).toBeDefined();
	});

	test("says so when the folder is gone, and syncs again when it is back", async () => {
		const { account } = await settingsOf();
		await account.startSync({ path }, password);
		const { context } = await settingsOf(account);
		void context;

		folders.unplugged = true;
		buttonNamed("Sync now", section("Sync")!)!.click();
		await until(() => status().includes("The file in the folder could not be read or written."));

		folders.unplugged = false;
		buttonNamed("Sync now", section("Sync")!)!.click();
		await until(() => status() === "Up to date with your storage");
	});

	test("moves to another file with Change storage, and leaves the old one", async () => {
		const { account } = await settingsOf();
		await account.startSync({ path }, password);
		await settingsOf(account);
		const moved = "/Users/ana/Syncthing/Personal.passky";

		folders.chosen = moved;
		buttonNamed("Change storage", section("Sync")!)!.click();
		await until(() => dialog() !== null);
		const form = dialog()!;
		expect(form.querySelector("[data-folder-path]")!.textContent).toBe(moved);
		expect(form.textContent).toContain("The old file stays where it is.");
		// No storage fields: a folder has no keys or address.
		expect(form.querySelector("[data-storage-fields]")).toBeNull();
		set(input("password", form), password);
		buttonNamed("Save", form)!.click();
		await until(() => dialog() === null && (account.syncPlace as { path?: string } | null)?.path === moved);
		expect(await inFolder(moved)).toBe(1);
		expect(folders.files.has(path)).toBe(true);
	});

	test("asks for the new master password when the file was written with another one", async () => {
		const elsewhere = keep(await LocalAccount.create(memoryVaultFiles(), "Personal", password, fast));
		await elsewhere.startSync({ path }, password);
		const here = keep(await LocalAccount.download(files, { path }, password));
		const { context } = await settingsOf(here);
		await elsewhere.changeMasterPassword(password, newPassword, "", context.pins, fast);

		buttonNamed("Sync now", section("Sync")!)!.click();
		await until(() => buttonNamed("Enter password", section("Sync")!) !== undefined);
		buttonNamed("Enter password", section("Sync")!)!.click();
		await until(() => dialog() !== null);
		const form = dialog()!;
		expect(form.textContent).toContain("Master password changed");
		set(input("password", form), newPassword);
		[...form.querySelectorAll("button")].find((button) => button.type === "submit")!.click();
		await until(() => dialog() === null && status() === "Up to date with your storage");
		expect(here.syncPlace).toEqual({ path });
		expect(await VaultFile.open(files.files.get("Personal")!, newPassword)).toBeDefined();
	});
});

describe("opening a vault file on the sign in screen", () => {
	async function picked(overrides: Parameters<typeof testPlatform>[0] = {}, withPath = true) {
		const elsewhere = keep(await LocalAccount.create(memoryVaultFiles(), "Personal", password, fast));
		await elsewhere.add(login("lanternfold.net"));
		await elsewhere.startSync({ path }, password);
		const context = await start(overrides);
		buttonNamed("Local vault")!.click();
		files.picked = { name: "Personal", text: folders.files.get(path)!, ...(withPath ? { path } : {}) };
		buttonNamed("Open a vault file")!.click();
		await until(() => root.querySelector("select[name=vault]") !== null);
		return { context, elsewhere };
	}
	const keepSynced = () => root.querySelector<HTMLElement>("[data-keep-synced]")!;
	const unlock = async (context: Context) => {
		set(input("password"), password);
		root.querySelector("form")!.requestSubmit();
		await until(() => context.account !== null);
		return keep(context.account as LocalAccount);
	};

	test("only reads the file unless the person asks to keep the vault in sync with it", async () => {
		const { context } = await picked();
		expect(keepSynced().hidden).toBe(false);
		expect(input("keep-synced").checked).toBe(false);

		const account = await unlock(context);
		expect(await files.list()).toEqual(["Personal"]);
		expect(account.syncPlace).toBeNull();
		expect(files.notes.size).toBe(0);
	});

	test("keeps the vault in sync with the file when asked", async () => {
		const { context, elsewhere } = await picked();
		input("keep-synced").click();

		const account = await unlock(context);
		expect(account.syncPlace).toEqual({ path });
		await account.add(login("from-this-device.example"));
		await account.sync();
		await elsewhere.sync();
		expect(elsewhere.entries.map((entry) => entry.website).sort()).toEqual(["from-this-device.example", "lanternfold.net"]);
	});

	test("keeps the file and the choice when the window changes its layout", async () => {
		const { context } = await picked();
		input("keep-synced").click();
		const select = () => root.querySelector<HTMLSelectElement>("select[name=vault]")!;
		expect(select().selectedOptions[0]!.textContent).toBe("Personal (from a file)");

		happyDOM.setViewport({ width: 400, height: 800 });
		window.dispatchEvent(new Event("resize"));
		await Bun.sleep(60);
		expect(context.compact).toBe(true);
		expect(select().selectedOptions[0]!.textContent).toBe("Personal (from a file)");
		expect(keepSynced().hidden).toBe(false);
		expect(input("keep-synced").checked).toBe(true);

		happyDOM.setViewport({ width: 1024, height: 768 });
		window.dispatchEvent(new Event("resize"));
		await Bun.sleep(60);
		expect(context.compact).toBe(false);
		expect(input("keep-synced").checked).toBe(true);

		const account = await unlock(context);
		expect(account.syncPlace).toEqual({ path });
		context.setAccount(null);
		context.show({ name: "sign-in" });
		await until(() => root.querySelector("select[name=vault]") !== null);
		expect([...select().options].map((option) => option.textContent)).toEqual(["Personal"]);
	});

	test("does not offer it where the app can not keep hold of the file", async () => {
		const { context } = await picked({ vaultFolders: null }, false);
		expect(keepSynced().hidden).toBe(true);
		const account = await unlock(context);
		expect(account.syncPlace).toBeNull();
	});
});

describe("deleting a vault that syncs", () => {
	async function deleteDialog(account: LocalAccount) {
		const { context } = await settingsOf(account);
		buttonNamed("Delete vault", section("Danger zone")!)!.click();
		await until(() => dialog() !== null);
		const form = dialog()!;
		set(input("confirm-username", form), "Personal");
		set(input("password", form), password);
		const confirm = () => [...form.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Delete vault")!.click();
		return { context, form, confirm };
	}

	test("leaves the file in the folder unless the box is ticked", async () => {
		const first = keep(await LocalAccount.create(files, "Personal", password, fast));
		await first.startSync({ path }, password);
		const { context, form, confirm } = await deleteDialog(first);
		expect(form.textContent).toContain("Also delete the file in the folder");
		expect(form.textContent).toContain("A device that still syncs this vault puts its copy there again.");
		expect(input("delete-stored-copy", form).checked).toBe(false);
		confirm();
		await until(() => context.account === null);
		expect(await files.list()).toEqual([]);
		expect(folders.files.has(path)).toBe(true);

		const second = keep(await LocalAccount.download(files, { path }, password));
		const again = await deleteDialog(second);
		input("delete-stored-copy", again.form).click();
		again.confirm();
		await until(() => again.context.account === null);
		expect(await files.list()).toEqual([]);
		expect(folders.files.has(path)).toBe(false);
	});

	test("keeps the vault when the copy in the storage can not be deleted", async () => {
		const account = keep(await LocalAccount.create(files, "Personal", password, fast));
		await account.startSync({ path }, password);
		const { context, form, confirm } = await deleteDialog(account);
		input("delete-stored-copy", form).click();
		folders.unplugged = true;
		confirm();
		await until(() => form.textContent!.includes("The file in the folder could not be read or written."));
		expect(context.account).toBe(account);
		expect(await files.list()).toEqual(["Personal"]);
	});

	test("offers to delete the copy in an S3 storage too", async () => {
		const account = keep(await LocalAccount.create(files, "Personal", password, fast));
		await account.startSync(storage, password);
		const { context, form, confirm } = await deleteDialog(account);
		expect(form.textContent).toContain("Also delete the copy in your storage");
		input("delete-stored-copy", form).click();
		confirm();
		await until(() => context.account === null);
		expect(s3.objects.has("Personal.passky")).toBe(false);
	});

	test("has no such box for a vault that syncs nowhere", async () => {
		const account = keep(await LocalAccount.create(files, "Personal", password, fast));
		const { form } = await deleteDialog(account);
		expect(form.querySelector('input[name="delete-stored-copy"]')).toBeNull();
		expect(form.textContent).not.toContain("Also delete");
	});
});
