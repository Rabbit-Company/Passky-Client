import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import type { Account } from "../../src/core/account.ts";
import { register } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { LocalAccount } from "../../src/core/local-account.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { VaultFile } from "../../src/vault-file/index.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { memoryVaultFiles, type MemoryVaultFiles } from "../support/vault-files.ts";
import { testPlatform } from "./support.ts";

setDefaultTimeout(30_000);

const password = "correct horse battery staple";
const vaultPassword = "a new and long master password";
const fast = { memory: 19_456, iterations: 2, parallelism: 1 };
const login = (website: string) => emptyEntry({ website, username: "ana", password: "4d7f2a9c1e8b" });

let server: Awaited<ReturnType<typeof startServer>>;
let counter = 0;
let root: HTMLElement;
let files: MemoryVaultFiles;

beforeAll(async () => {
	if (!serverMissing) server = await startServer();
});
afterAll(async () => {
	if (!serverMissing) await server.stop();
});
beforeEach(() => {
	files = memoryVaultFiles();
	LocalAccount.syncDelay = 3_600_000;
});
afterEach(() => {
	for (const dialog of document.querySelectorAll("dialog")) dialog.remove();
});

async function until(check: () => boolean, timeout = 15_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

const buttonWith = (text: string, scope: ParentNode = root) => [...scope.querySelectorAll("button")].find((button) => button.textContent?.includes(text));
const buttonNamed = (name: string, scope: ParentNode = root) =>
	[...scope.querySelectorAll("button")].find((button) => button.textContent?.trim() === name || button.getAttribute("aria-label") === name);
const input = (name: string, scope: ParentNode) => scope.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
const dialog = () => document.querySelector<HTMLDialogElement>("dialog[open]");
const section = () => root.querySelector<HTMLElement>('section[aria-label="Local vaults"]');

function set(field: HTMLInputElement, value: string) {
	field.value = value;
	field.dispatchEvent(new Event("input", { bubbles: true }));
}

async function transferOf(account: Account, vaults: MemoryVaultFiles | null = files): Promise<Context> {
	root = document.createElement("div");
	document.body.replaceChildren(root);
	const context = await startApp(root, testPlatform({ name: "app", vaults }), "10.0.0");
	context.setAccount(account);
	context.show({ name: "main", section: "transfer" });
	return context;
}

/** A local vault on this device with two logins. */
async function localVault(name = "Personal") {
	const account = await LocalAccount.create(files, name, vaultPassword, fast);
	await account.add(login("burrowgate.org"));
	await account.add(login("lanternfold.net"));
	return account;
}

async function serverAccount(): Promise<Account> {
	counter += 1;
	const account = await register(
		server.url,
		`moveuser${counter}`,
		`move${counter}@example.com`,
		password,
		{ pins: new KdfPins(memoryStore()), securityKeys: null },
		fast,
	);
	await account.import([login("on-the-server.example"), login("mail.rabbit-company.com")]);
	return account;
}

describe("the transfer screen of a local vault", () => {
	test("brings in another local vault of this device after its master password", async () => {
		await localVault("Old laptop");
		const account = await LocalAccount.create(files, "Personal", password, fast);
		await account.add(login("burrowgate.org"));
		await transferOf(account);

		expect(section()!.textContent).toContain("Bring in a local vault");
		// A local vault is not copied to a local vault. That is what a copy of its file is for.
		expect(section()!.textContent).not.toContain("Copy to a new local vault");

		buttonWith("Bring in a local vault", section()!)!.click();
		await until(() => dialog()?.querySelector("select[name=vault]") != null);
		const form = dialog()!;
		// The vault that is open is not offered, and neither is one in a storage.
		expect([...form.querySelectorAll("option")].map((option) => option.value)).toEqual(["Old laptop"]);
		expect(buttonNamed("Get from your storage", form)).toBeUndefined();

		set(input("vault-password", form), "not the password");
		buttonNamed("Continue", form)!.click();
		await until(() => form.textContent!.includes("Master password is incorrect."));

		set(input("vault-password", form), vaultPassword);
		buttonNamed("Continue", form)!.click();
		await until(() => dialog()?.textContent?.includes("Import from Local vault") ?? false);
		// One of the two is in this vault already.
		expect(dialog()!.textContent).toContain("1 item");
		dialog()!.querySelector("form")!.requestSubmit();
		await until(() => account.entries.length === 2);
		expect(account.entries.map((entry) => entry.website).sort()).toEqual(["burrowgate.org", "lanternfold.net"]);
		// The vault they came from still has them.
		expect((await VaultFile.open(files.files.get("Old laptop")!, vaultPassword)).items.length).toBe(2);
	});

	test("takes a vault file through the Passky import as well", async () => {
		const elsewhere = memoryVaultFiles();
		const other = await LocalAccount.create(elsewhere, "Work", vaultPassword, fast);
		await other.add(login("from-a-file.example"));
		const account = await LocalAccount.create(files, "Personal", password, fast);
		await transferOf(account);

		const click = HTMLInputElement.prototype.click;
		try {
			HTMLInputElement.prototype.click = function () {
				if (this.type !== "file") return click.call(this);
				Object.defineProperty(this, "files", { value: [new File([elsewhere.files.get("Work")!], "Work.passky")], configurable: true });
				this.dispatchEvent(new Event("change"));
			};
			buttonNamed("Import from Passky")!.click();
			await until(() => dialog()?.textContent?.includes("This is a Passky vault file.") ?? false);
		} finally {
			HTMLInputElement.prototype.click = click;
		}

		expect(dialog()!.querySelector("select[name=vault]")).toBeNull();
		set(input("vault-password", dialog()!), vaultPassword);
		buttonNamed("Continue", dialog()!)!.click();
		await until(() => dialog()?.textContent?.includes("Import from Local vault") ?? false);
		dialog()!.querySelector("form")!.requestSubmit();
		await until(() => account.entries.length === 1);
		expect(account.entries[0]!.website).toBe("from-a-file.example");
	});
});

describe.skipIf(serverMissing)("the transfer screen of an account on a server", () => {
	test("has nothing about local vaults where the device keeps none", async () => {
		await transferOf(await serverAccount(), null);
		expect(section()).toBeNull();
		expect(buttonNamed("Import from Passky")).toBeDefined();
	});

	test("brings a local vault into the account, which is how a vault moves to a server", async () => {
		await localVault();
		const account = await serverAccount();
		await transferOf(account);

		buttonWith("Bring in a local vault", section()!)!.click();
		await until(() => dialog()?.querySelector("select[name=vault]") != null);
		set(input("vault-password", dialog()!), vaultPassword);
		buttonNamed("Continue", dialog()!)!.click();
		await until(() => dialog()?.textContent?.includes("Import from Local vault") ?? false);
		dialog()!.querySelector("form")!.requestSubmit();
		await until(() => account.entries.length === 4);
		expect(account.entries.map((entry) => entry.website).sort()).toEqual([
			"burrowgate.org",
			"lanternfold.net",
			"mail.rabbit-company.com",
			"on-the-server.example",
		]);
		await account.refresh();
		expect(account.entries.length).toBe(4);
	});

	test("copies the account to a new local vault with a master password of its own", async () => {
		const account = await serverAccount();
		await account.moveToDeleted(account.entries.find((entry) => entry.website === "mail.rabbit-company.com")!.id);
		await transferOf(account);

		buttonWith("Copy to a new local vault", section()!)!.click();
		await until(() => dialog()?.querySelector("[data-copy-to-vault]") != null);
		const form = dialog()!;
		expect(form.textContent).toContain("Your account on the server stays as it is.");
		const submit = () => buttonNamed("Create vault", form)!.click();
		await until(() => input("vault-name", form).value !== "");

		set(input("vault-name", form), "From / the server");
		set(input("password", form), "short");
		set(input("confirm", form), "different");
		submit();
		await until(() => form.textContent!.includes("Passwords do not match."));
		expect(await files.list()).toEqual([]);

		set(input("vault-name", form), "From the server");
		set(input("password", form), vaultPassword);
		set(input("confirm", form), vaultPassword);
		submit();
		await until(() => !form.querySelector<HTMLElement>("[role=alert]")!.hidden);
		expect(await files.list()).toEqual([]);

		input("understand", form).click();
		submit();
		await until(() => dialog() === null, 30_000);
		expect(document.body.textContent).toContain("The local vault From the server was made: 2 items.");
		expect(await files.list()).toEqual(["From the server"]);

		const copy = await LocalAccount.open(files, "From the server", vaultPassword);
		expect(copy.entries.map((entry) => entry.website)).toEqual(["on-the-server.example"]);
		expect(copy.deletedEntries.map((entry) => entry.website)).toEqual(["mail.rabbit-company.com"]);
		await expect(VaultFile.open(files.files.get("From the server")!, password)).rejects.toThrow();
		// The account on the server is untouched.
		await account.refresh();
		expect(account.entries.length + account.deletedEntries.length).toBe(2);
	});
});
