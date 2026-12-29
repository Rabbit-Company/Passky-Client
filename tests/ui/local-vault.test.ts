import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { LocalAccount } from "../../src/core/local-account.ts";
import { lockedSnapshot } from "../../src/core/snapshot-lock.ts";
import type { AccountSnapshot } from "../../src/core/snapshot.ts";
import { LOCAL_SERVER } from "../../src/core/vault-files.ts";
import { defaultSettings, saveSettings } from "../../src/core/settings.ts";
import type { SessionStore } from "../../src/platform/platform.ts";
import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { VaultFile } from "../../src/vault-file/index.ts";
import { memoryVaultFiles, type MemoryVaultFiles } from "../support/vault-files.ts";
import { testPlatform } from "./support.ts";

setDefaultTimeout(30_000);

const password = "correct horse battery staple";
const fast = { memory: 19_456, iterations: 2, parallelism: 1 };

let root: HTMLElement;
let files: MemoryVaultFiles;

async function until(check: () => boolean, timeout = 15_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

const buttonNamed = (name: string, scope: ParentNode = root) =>
	[...scope.querySelectorAll("button")].find((button) => button.textContent?.trim() === name || button.getAttribute("aria-label") === name);
const input = (name: string, scope: ParentNode = root) => scope.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
const alert = () => root.querySelector<HTMLElement>("[role=alert]")!;
const alertShown = () => !alert().hidden;
const section = (name: string) => root.querySelector<HTMLElement>(`section[aria-label="${name}"]`);
const vaultSelect = () => root.querySelector<HTMLSelectElement>("select[name=vault]");

function set(field: HTMLInputElement, value: string) {
	field.value = value;
	field.dispatchEvent(new Event("input", { bubbles: true }));
}

function start(overrides: Parameters<typeof testPlatform>[0] = {}): Promise<Context> {
	root = document.createElement("div");
	document.body.replaceChildren(root);
	return startApp(root, testPlatform({ name: "app", vaults: files, ...overrides }), "10.0.0");
}

/** A vault that is already on the device, with one login in it. */
async function existing(name = "Personal") {
	const account = await LocalAccount.create(files, name, password, fast);
	await account.add(emptyEntry({ website: "burrowgate.org", username: "ana", password: "4d7f2a9c1e8b" }));
	return account;
}

beforeEach(() => {
	files = memoryVaultFiles();
});

describe("the sign in screen", () => {
	test("offers a local vault only where the device can keep one", async () => {
		await start({ vaults: null });
		expect(buttonNamed("Local vault")).toBeUndefined();
		expect(buttonNamed("Custom server")).toBeDefined();

		await start();
		expect(buttonNamed("Local vault")).toBeDefined();
		// The server choices stay as they were until the person picks the local vault.
		expect(input("username").disabled).toBe(false);
		expect(vaultSelect()?.closest<HTMLElement>("[hidden]") ?? root.querySelector("[data-no-vaults]")?.closest("[hidden]")).not.toBeNull();
	});

	test("opens a vault of this device with its master password", async () => {
		await existing();
		await existing("Work");
		const context = await start();

		buttonNamed("Local vault")!.click();
		await until(() => vaultSelect() !== null);
		expect([...vaultSelect()!.options].map((option) => option.value)).toEqual(["Personal", "Work"]);
		expect(input("username").disabled).toBe(true);
		expect(input("username").closest<HTMLElement>("[hidden]")).not.toBeNull();
		expect(buttonNamed("Forgot username?")!.closest<HTMLElement>("[hidden]")).not.toBeNull();
		expect(root.querySelector("button[type=submit]")!.textContent).toBe("Unlock");

		set(input("password"), "not the password");
		root.querySelector("form")!.requestSubmit();
		await until(alertShown);
		expect(alert().textContent).toContain("Master password is incorrect.");
		expect(context.account).toBeNull();

		set(input("password"), password);
		root.querySelector("form")!.requestSubmit();
		await until(() => context.account !== null);
		expect(context.account!.local).toBe(true);
		expect(context.account!.username).toBe("Personal");
		expect(context.settings.server).toBe(LOCAL_SERVER);
		expect(context.settings.username).toBe("Personal");
		await until(() => root.textContent!.includes("burrowgate.org"));
		// Under the name stands that it is a local vault, and there is nothing to share through.
		expect(root.textContent).toContain("Local vault");
		expect(buttonNamed("Sharing")).toBeUndefined();
		expect(buttonNamed("Settings")).toBeDefined();
	});

	test("remembers the vault that was open last", async () => {
		await existing();
		await existing("Work");
		const platform = testPlatform({ name: "app", vaults: files });
		await saveSettings(platform.store, { ...defaultSettings, server: LOCAL_SERVER, username: "Work" });
		root = document.createElement("div");
		document.body.replaceChildren(root);
		await startApp(root, platform, "10.0.0");

		await until(() => vaultSelect() !== null);
		expect(buttonNamed("Local vault")!.getAttribute("aria-checked")).toBe("true");
		expect(vaultSelect()!.value).toBe("Work");
		expect(input("username").disabled).toBe(true);
	});

	test("says so when the device has no vault yet", async () => {
		await start();
		buttonNamed("Local vault")!.click();
		await until(() => root.querySelector("[data-no-vaults]") !== null);
		expect(root.querySelector("[data-no-vaults]")!.textContent).toBe("There is no local vault on this device yet.");

		set(input("password"), password);
		root.querySelector("form")!.requestSubmit();
		await until(alertShown);
		expect(alert().textContent).toContain("Choose a vault first.");
	});

	test("takes in a vault file from elsewhere only once the password opened it", async () => {
		const elsewhere = memoryVaultFiles();
		const laptop = await LocalAccount.create(elsewhere, "Laptop", password, fast);
		await laptop.add(emptyEntry({ website: "lanternfold.net", username: "ana", password: "4d7f2a9c1e8b" }));
		const context = await start();
		buttonNamed("Local vault")!.click();

		// A file that is no vault is refused at once.
		files.picked = { name: "notes", text: "just some text" };
		buttonNamed("Open a vault file")!.click();
		await until(() => document.body.textContent!.includes("This file is not a Passky vault."));
		expect(vaultSelect()).toBeNull();

		files.picked = { name: "Laptop", text: laptop.backupFile().content };
		buttonNamed("Open a vault file")!.click();
		await until(() => vaultSelect() !== null);
		expect(vaultSelect()!.selectedOptions[0]!.textContent).toBe("Laptop (from a file)");

		set(input("password"), "not the password");
		root.querySelector("form")!.requestSubmit();
		await until(alertShown);
		expect(await files.list()).toEqual([]);

		set(input("password"), password);
		root.querySelector("form")!.requestSubmit();
		await until(() => context.account !== null);
		expect(await files.list()).toEqual(["Laptop"]);
		expect(files.files.get("Laptop")).toBe(laptop.backupFile().content);
		await until(() => root.textContent!.includes("lanternfold.net"));
	});
});

describe("creating a local vault", () => {
	test("asks for a name, a strong master password and that the person knows nobody can recover it", async () => {
		await existing();
		const context = await start();
		buttonNamed("Create account")!.click();
		await until(() => input("email") !== null);
		expect(root.querySelector("h1")!.textContent).toBe("Create your Passky account");
		expect(root.querySelector<HTMLElement>("[data-vault-warning]")!.hidden).toBe(true);

		buttonNamed("Local vault")!.click();
		expect(root.querySelector("h1")!.textContent).toBe("Create a local vault");
		expect(root.querySelector("button[type=submit]")!.textContent).toBe("Create vault");
		for (const name of ["username", "email"]) {
			expect(input(name).disabled).toBe(true);
			expect(input(name).closest<HTMLElement>("[hidden]")).not.toBeNull();
		}
		expect(input("terms").closest<HTMLElement>("[hidden]")).not.toBeNull();
		expect(root.querySelector<HTMLElement>("[data-vault-warning]")!.hidden).toBe(false);
		expect(root.querySelector("[data-vault-warning]")!.textContent).toContain("Nobody can recover it.");
		// "Personal" is taken on this device, so the name that is filled in is the next free one.
		await until(() => input("vault-name").value !== "");
		expect(input("vault-name").value).toBe("Personal 2");

		const submit = () => root.querySelector("form")!.requestSubmit();
		const strong = "Plum-Lantern-Orbit-Canyon-Velvet-71";

		set(input("vault-name"), "not/allowed");
		set(input("password"), strong);
		set(input("confirm"), strong);
		submit();
		await until(() => input("vault-name").getAttribute("aria-invalid") === "true");
		expect(await files.list()).toEqual(["Personal"]);

		set(input("vault-name"), "Family");
		set(input("password"), "weak");
		set(input("confirm"), "weak");
		submit();
		await until(() => input("password").getAttribute("aria-invalid") === "true");

		set(input("password"), strong);
		set(input("confirm"), strong);
		submit();
		await until(alertShown);
		expect(alert().textContent).toContain("Please confirm that you understand this.");
		expect(await files.list()).toEqual(["Personal"]);

		// A name that is taken is refused and nothing is written over.
		const before = files.files.get("Personal");
		set(input("vault-name"), "Personal");
		input("understand").click();
		submit();
		await until(() => alertShown() && alert().textContent!.includes("already exists"));
		expect(files.files.get("Personal")).toBe(before);
		expect(context.account).toBeNull();

		set(input("vault-name"), "Family");
		submit();
		await until(() => context.account !== null);
		expect(context.account!.local).toBe(true);
		expect(context.account!.username).toBe("Family");
		expect(await files.list()).toEqual(["Family", "Personal"]);
		expect(context.settings.server).toBe(LOCAL_SERVER);
		// The file opens with the master password that was chosen, and holds nothing readable.
		expect((await VaultFile.open(files.files.get("Family")!, strong)).items.length).toBe(0);
	});
});

describe("the settings of a local vault", () => {
	async function open(): Promise<{ context: Context; account: LocalAccount }> {
		const account = await existing();
		const context = await start();
		context.setAccount(account);
		context.show({ name: "main", section: "settings" });
		return { context, account };
	}

	test("leave out what needs a server", async () => {
		await open();
		expect(root.textContent).toContain("Local vault on this device");
		expect(root.textContent).not.toContain("Connected to");
		const security = section("Security")!;
		expect(security.textContent).toContain("Master password");
		expect(security.textContent).not.toContain("Authenticator app");
		expect(security.textContent).not.toContain("YubiKey");
		// No plan to buy and no license to redeem: a local vault has no limit.
		expect(root.textContent).not.toContain("License");
		expect(root.textContent).not.toContain("Premium");
		expect(section("Sessions")).toBeNull();
	});

	test("save a copy of the vault file, which stays encrypted", async () => {
		const { context } = await open();
		const platform = context.platform as ReturnType<typeof testPlatform>;
		const row = section("Vault file")!;
		expect(row.textContent).toContain("Personal.passky");

		buttonNamed("Save a copy", row)!.click();
		await until(() => platform.saved.length === 1);
		expect(platform.saved[0]!.name).toBe("Personal.passky");
		expect(platform.saved[0]!.content).toBe(files.files.get("Personal")!);
		expect(platform.saved[0]!.content).not.toContain("burrowgate");
		expect((await VaultFile.open(platform.saved[0]!.content, password)).items.length).toBe(1);
	});

	test("give the vault file as the encrypted backup, which opens on any device", async () => {
		const { context } = await open();
		const platform = context.platform as ReturnType<typeof testPlatform>;
		context.show({ name: "main", section: "transfer" });

		[...root.querySelectorAll("button")].find((button) => button.textContent?.includes("Encrypted backup"))!.click();
		await until(() => platform.saved.length === 1);
		expect(platform.saved[0]!.name).toBe("Personal.passky");
		expect((await VaultFile.open(platform.saved[0]!.content, password)).items.length).toBe(1);
	});

	test("go back to an earlier version after the master password", async () => {
		const { context, account } = await open();
		await account.add(emptyEntry({ website: "lanternfold.net", username: "ana", password: "4d7f2a9c1e8b" }));
		context.show({ name: "main", section: "settings" });
		const row = section("Vault file")!;
		expect(row.textContent).toContain("Earlier versions");

		buttonNamed("Earlier versions", row)!.click();
		await until(() => document.querySelector("dialog[open] [data-versions]") !== null);
		const list = document.querySelector<HTMLElement>("dialog[open] [data-versions]")!;
		// The newest first: the vault with one login, then the empty one it was made as.
		expect([...list.querySelectorAll("li")].map((item) => item.textContent!.includes("1 item"))).toEqual([true, false]);

		buttonNamed("Restore", list.querySelector("li")!)!.click();
		const dialog = document.querySelector<HTMLDialogElement>("dialog[open]")!;
		expect(dialog.textContent).toContain("Go back to this version?");
		const confirm = () => [...dialog.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Restore")!.click();

		set(input("password", dialog), "not the password");
		confirm();
		await until(() => dialog.textContent!.includes("Master password is incorrect."));
		expect(account.entries.length).toBe(2);

		set(input("password", dialog), password);
		confirm();
		await until(() => account.entries.length === 1);
		expect(account.entries[0]!.website).toBe("burrowgate.org");
		expect((await (await VaultFile.open(files.files.get("Personal")!, password)).decrypt()).entries.length).toBe(1);
		// The vault from before going back is kept, so there is one more version now.
		expect((await account.versions()).length).toBe(3);
	});

	test("say so when there is no earlier version", async () => {
		const account = await LocalAccount.create(files, "Fresh", password, fast);
		const context = await start();
		context.setAccount(account);
		context.show({ name: "main", section: "settings" });

		buttonNamed("Earlier versions")!.click();
		await until(() => document.querySelector("dialog[open]") !== null);
		expect(document.querySelector("dialog[open]")!.textContent).toContain("There are no earlier versions yet.");
	});

	test("delete the vault only after its name and the master password", async () => {
		const { context } = await open();
		const danger = section("Danger zone")!;
		expect(danger.textContent).toContain("Delete vault");
		expect(danger.textContent).not.toContain("Delete account");

		buttonNamed("Delete vault", danger)!.click();
		const dialog = document.querySelector<HTMLDialogElement>("dialog[open]")!;
		expect(dialog.textContent).toContain("Delete this vault?");
		const confirm = () => [...dialog.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Delete vault")!.click();

		set(input("confirm-username", dialog), "something else");
		set(input("password", dialog), password);
		confirm();
		await Bun.sleep(50);
		expect(await files.list()).toEqual(["Personal"]);

		set(input("confirm-username", dialog), "personal");
		set(input("password", dialog), "not the password");
		confirm();
		await until(() => dialog.textContent!.includes("Master password is incorrect."));
		expect(await files.list()).toEqual(["Personal"]);

		set(input("password", dialog), password);
		confirm();
		await until(() => context.account === null);
		expect(await files.list()).toEqual([]);
		expect(files.kept.size).toBe(0);
	});

	test("change the master password, which closes the vault", async () => {
		const { context } = await open();
		buttonNamed("Change master password")!.click();
		const dialog = document.querySelector<HTMLDialogElement>("dialog[open]")!;
		const strong = "Plum-Lantern-Orbit-Canyon-Velvet-71";
		set(input("current", dialog), password);
		set(input("new", dialog), strong);
		set(input("confirm", dialog), strong);
		[...dialog.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Change master password")!.click();

		await until(() => context.account === null);
		expect((await VaultFile.open(files.files.get("Personal")!, strong)).items.length).toBe(1);
		expect(files.kept.has("Personal")).toBe(false);
		// The sign in screen comes back with the vault chosen.
		await until(() => vaultSelect() !== null);
		expect(vaultSelect()!.value).toBe("Personal");
	});
});

describe("a saved session of a local vault", () => {
	function session(snapshot: AccountSnapshot, lockAt = Date.now() + 60_000): SessionStore & { cleared: number; saved: unknown[] } {
		const store = {
			cleared: 0,
			saved: [] as unknown[],
			load: async () => ({ snapshot, lockAt }),
			save: async (saved: unknown) => void store.saved.push(saved),
			clear: async () => void (store.cleared += 1),
		};
		return store;
	}

	test("comes back locked and opens with the master password", async () => {
		const account = await existing();
		const store = session(lockedSnapshot(account.snapshot()));
		const context = await start({ session: store });

		expect(context.account!.locked).toBe(true);
		expect(root.textContent).toContain("Vault locked");
		expect(root.textContent).toContain("Local vault Personal");

		set(input("password"), password);
		root.querySelector("form")!.requestSubmit();
		await until(() => context.account!.locked === false);
		await until(() => root.textContent!.includes("burrowgate.org"));
		// What is saved of the session names the vault and holds none of its items.
		expect(JSON.stringify(store.saved)).not.toContain("stored");
	});

	test("is forgotten when its vault file is gone", async () => {
		const account = await existing();
		const store = session(account.snapshot());
		await files.remove("Personal");
		const context = await start({ session: store });

		expect(context.account).toBeNull();
		expect(store.cleared).toBe(1);
		expect(buttonNamed("Local vault")).toBeDefined();
	});
});
