import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import type { Account } from "../../src/core/account.ts";
import { register, signIn } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { passwordHistory } from "../../src/core/item-history.ts";
import { createPasskey } from "../../src/core/passkey.ts";
import { generateSshKey } from "../../src/core/ssh.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

const fast = { memory: 19_456, iterations: 2, parallelism: 1 };
const password = "correct horse battery staple";
const newPassword = "Another-Long-Master-Password-2026!";

setDefaultTimeout(120_000);

let server: Awaited<ReturnType<typeof startServer>>;
let counter = 0;
let username = "";
let account: Account;
let context: Context;
let root: HTMLElement;
let platform: ReturnType<typeof testPlatform>;
const fileClick = HTMLInputElement.prototype.click;

async function until(check: () => boolean, timeout = 15_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

const label = (element: Element) => (element.getAttribute("aria-label") ?? element.textContent ?? "").replace(/\s+/g, " ").trim();
const buttonNamed = (scope: ParentNode, name: string) =>
	[...scope.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => label(candidate) === name || candidate.textContent?.trim() === name);
const openDialog = () => document.querySelector<HTMLDialogElement>("dialog[open]");
const rowNamed = (name: string) =>
	[...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")].find((button) => button.textContent?.includes(name));
const pins = () => ({ pins: new KdfPins(memoryStore()), securityKeys: null });

function type(scope: ParentNode, selector: string, value: string): void {
	const input = scope.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
	if (!input) throw new Error(`No field ${selector}`);
	input.value = value;
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function submitDialog(fill: (dialog: HTMLDialogElement) => void = () => undefined): Promise<void> {
	await until(() => openDialog() !== null);
	const dialog = openDialog()!;
	fill(dialog);
	dialog.querySelector("form")!.requestSubmit();
	await until(() => !dialog.open || !dialog.isConnected);
}

function offerFile(content: string, name: string): void {
	HTMLInputElement.prototype.click = function (this: HTMLInputElement) {
		if (this.type !== "file") return fileClick.call(this);
		Object.defineProperty(this, "files", {
			value: [new File([content], name)],
			configurable: true,
		});
		this.dispatchEvent(new Event("change"));
	};
}

async function fromServer(user = username, secret = password): Promise<Account> {
	const result = await signIn(server.url, user, secret, pins());
	if (!result.account) throw new Error("second factor asked unexpectedly");
	return result.account;
}

async function start(owner: Account = account): Promise<void> {
	root = document.createElement("div");
	document.body.replaceChildren(root);
	platform = testPlatform();
	context = await startApp(root, platform, "10.0.0");
	context.setAccount(owner);
	context.show({ name: "main", section: "vault" });
}

async function newAccount(): Promise<{ name: string; owner: Account }> {
	counter += 1;
	const name = `journey${counter}`;
	return {
		name,
		owner: await register(server.url, name, `${name}@example.com`, password, pins(), fast),
	};
}

beforeAll(async () => {
	if (serverMissing) return;
	server = await startServer();
	expect(new URL(server.url).hostname).toBe("127.0.0.1");
});

afterAll(async () => {
	if (serverMissing) return;
	await server.stop();
});

beforeEach(async () => {
	for (const dialog of document.querySelectorAll("dialog")) dialog.remove();
	({ name: username, owner: account } = await newAccount());
});

afterEach(() => {
	HTMLInputElement.prototype.click = fileClick;
});

describe.skipIf(serverMissing)("a login", () => {
	test("is added, edited, made a favorite and deleted, and the server agrees each time", async () => {
		await start();
		buttonNamed(root, "Add password")!.click();
		[...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((item) => label(item) === "Login")!.click();
		await submitDialog((dialog) => {
			type(dialog, "[name=website]", "burrowgate.org");
			type(dialog, "[name=entry-username]", "ana");
			type(dialog, "[name=entry-password]", "First-Password-1");
		});
		await until(() => account.entries.length === 1);
		expect((await fromServer()).entries[0]).toMatchObject({
			website: "burrowgate.org",
			username: "ana",
			password: "First-Password-1",
		});

		await until(() => rowNamed("burrowgate.org") !== undefined);
		rowNamed("burrowgate.org")!.click();
		await until(() => buttonNamed(root, "Edit password") !== undefined);
		const changedBefore = account.entries[0]!.passwordChangedAt;
		await Bun.sleep(5);
		buttonNamed(root, "Edit password")!.click();
		await submitDialog((dialog) => type(dialog, "[name=entry-password]", "Second-Password-2"));
		await until(() => account.entries[0]!.password === "Second-Password-2");
		const edited = (await fromServer()).entries[0]!;
		expect(edited.password).toBe("Second-Password-2");
		expect(edited.passwordChangedAt! > changedBefore!).toBe(true);
		expect(passwordHistory(edited.data).map((old) => old.password)).toEqual(["First-Password-1"]);
		await until(() => root.querySelector("[data-password-history]") !== null);

		await until(() => buttonNamed(root, "Add to favorites") !== undefined);
		buttonNamed(root, "Add to favorites")!.click();
		await until(() => account.entries[0]!.favorite);
		expect((await fromServer()).entries[0]!.favorite).toBe(true);

		// Deleting moves it to Recently deleted, where it waits on the server until it is deleted for good.
		buttonNamed(root, "Delete")!.click();
		await until(() => account.entries.length === 0);
		const waiting = await fromServer();
		expect(waiting.entries).toEqual([]);
		expect(waiting.deletedEntries.map((entry) => entry.password)).toEqual(["Second-Password-2"]);

		const chip = () => [...root.querySelectorAll<HTMLButtonElement>("[role=tab]")].find((tab) => tab.textContent?.startsWith("Recently deleted"));
		await until(() => chip() !== undefined);
		chip()!.click();
		await until(() => rowNamed("burrowgate.org") !== undefined);
		rowNamed("burrowgate.org")!.click();
		await until(() => buttonNamed(root, "Delete now") !== undefined);
		buttonNamed(root, "Delete now")!.click();
		await submitDialog();
		await until(() => account.deletedEntries.length === 0);
		const gone = await fromServer();
		expect(gone.entries).toEqual([]);
		expect(gone.storedCount).toBe(0);
	});
});

describe.skipIf(serverMissing)("every kind of item", () => {
	test("comes back from the server exactly as it was saved", async () => {
		const ssh = await generateSshKey("ci");
		const { passkey } = await createPasskey(
			{
				rp: { id: "example.com" },
				user: { id: "dXNlcg", name: "ana" },
				challenge: "Y2hhbGxlbmdl",
			},
			"https://example.com",
		);
		const saved = [
			emptyEntry({
				website: "burrowgate.org",
				username: "ana",
				password: "Pass-1",
				otp: "otpauth://totp/x?secret=JBSWY3DPEHPK3PXP",
				folder: "Work",
				favorite: true,
				message: "note ✓ ünïcode",
			}),
			emptyEntry({
				website: "Deploy",
				kind: "ssh-key",
				data: JSON.stringify({
					publicKey: ssh.publicKey,
					privateKey: ssh.privateKey,
				}),
			}),
			emptyEntry({
				website: "example.com",
				username: "ana",
				kind: "passkey",
				data: JSON.stringify(passkey),
			}),
			emptyEntry({
				website: "Home",
				kind: "note",
				data: JSON.stringify({ text: "x".repeat(30_000) }),
			}),
			emptyEntry({
				website: "Card",
				kind: "card",
				data: JSON.stringify({
					cardholder: "Ana",
					number: "4242424242424242",
					expMonth: "03",
					expYear: "2031",
					cvv: "321",
					pin: "9876",
				}),
			}),
		];
		for (const entry of saved) await account.add(entry);

		const loaded = (await fromServer()).entries;
		const fields = ({ website, username, password, message, folder, favorite, otp, kind, data }: (typeof saved)[number]) => ({
			website,
			username,
			password,
			message,
			folder,
			favorite,
			otp,
			kind,
			data,
		});
		expect(loaded.map(fields).sort((a, b) => a.website.localeCompare(b.website))).toEqual(saved.map(fields).sort((a, b) => a.website.localeCompare(b.website)));
	});
});

describe.skipIf(serverMissing)("moving a vault", () => {
	test("an encrypted backup restores the vault after everything was deleted", async () => {
		for (const site of ["a.example.com", "b.example.com", "c.example.com"])
			await account.add(
				emptyEntry({
					website: site,
					username: "ana",
					password: `Pass-${site}`,
				}),
			);
		await start();
		context.show({ name: "main", section: "transfer" });
		await until(() => [...root.querySelectorAll("button")].some((button) => button.textContent?.startsWith("Encrypted backup")));
		[...root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.startsWith("Encrypted backup"))!.click();
		await until(() => platform.saved.length === 1);
		const backup = platform.saved[0]!.content;
		expect(backup).not.toContain("Pass-a.example.com");
		expect(backup).not.toContain("a.example.com");

		await account.removeAll(password);
		expect((await fromServer()).entries).toEqual([]);

		await start();
		context.show({ name: "main", section: "transfer" });
		offerFile(backup, "backup.json");
		await until(() => buttonNamed(root, "Import from Passky") !== undefined);
		buttonNamed(root, "Import from Passky")!.click();
		await submitDialog();
		await until(() => account.entries.length === 3);
		expect((await fromServer()).entries.map((entry) => entry.password).sort()).toEqual(["Pass-a.example.com", "Pass-b.example.com", "Pass-c.example.com"]);
	});

	test("a file too large to import says so", async () => {
		await start();
		context.show({ name: "main", section: "transfer" });
		offerFile("x".repeat(21 * 1024 * 1024), "lastpass.csv");
		await until(() => buttonNamed(root, "Import from LastPass") !== undefined);
		buttonNamed(root, "Import from LastPass")!.click();
		await until(() => document.body.textContent?.includes("This file is larger than 20 MB, the most Passky can import.") ?? false);
		expect(openDialog()).toBeFalsy();
	});

	test("a backup of another account cannot be read", async () => {
		await account.add(
			emptyEntry({
				website: "secret.example.com",
				username: "ana",
				password: "Not-For-You-1",
			}),
		);
		await start();
		context.show({ name: "main", section: "transfer" });
		await until(() => [...root.querySelectorAll("button")].some((button) => button.textContent?.startsWith("Encrypted backup")));
		[...root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.startsWith("Encrypted backup"))!.click();
		await until(() => platform.saved.length === 1);
		const backup = platform.saved[0]!.content;

		const { owner: other } = await newAccount();
		await start(other);
		context.show({ name: "main", section: "transfer" });
		offerFile(backup, "backup.json");
		buttonNamed(root, "Import from Passky")!.click();
		await Bun.sleep(500);

		expect(openDialog()?.textContent ?? "").not.toContain("Import");
		expect(other.entries).toEqual([]);
	});

	for (const [exporter, importer] of [
		["Passky", "Passky"],
		["Bitwarden", "Bitwarden"],
		// Proton Pass takes Bitwarden files, so its export comes back through the Bitwarden import.
		["Proton Pass", "Bitwarden"],
		["LastPass", "LastPass"],
		["KeePassXC", "KeePassXC"],
		["NordPass", "NordPass"],
		["Keeper", "Keeper"],
		["Dashlane", "Dashlane"],
		// The Other (CSV) tile reads any of the CSV exports too.
		["LastPass", "a CSV file"],
		["KeePassXC", "a CSV file"],
		["NordPass", "a CSV file"],
	] as const) {
		test(`${exporter} export imports back with the same logins`, async () => {
			const logins = [
				emptyEntry({
					website: "burrowgate.org",
					username: "ana@example.com",
					password: 'P@ss,word;"quoted"',
					message: "line one\nline two",
				}),
				emptyEntry({
					website: "uptime-monitor.org",
					username: "ana",
					password: "Second-Pass-2",
				}),
			];
			for (const entry of logins) await account.add(entry);
			await start();
			context.show({ name: "main", section: "transfer" });
			await until(() => buttonNamed(root, `Export as ${exporter}`) !== undefined);
			buttonNamed(root, `Export as ${exporter}`)!.click();
			if (openDialog()) await submitDialog((dialog) => dialog.querySelector("input[type=password]") && type(dialog, "input[type=password]", password));
			await until(() => platform.saved.length === 1);
			const file = platform.saved[0]!;

			const { owner: other } = await newAccount();
			await start(other);
			context.show({ name: "main", section: "transfer" });
			offerFile(file.content, file.name);
			await until(() => buttonNamed(root, `Import from ${importer}`) !== undefined);
			buttonNamed(root, `Import from ${importer}`)!.click();
			await submitDialog();
			await until(() => other.entries.length === 2);

			const pick = (
				entries: readonly {
					website: string;
					username: string;
					password: string;
				}[],
			) =>
				entries
					.map(({ website, username, password }) => ({
						website,
						username,
						password,
					}))
					.sort((a, b) => a.website.localeCompare(b.website));
			expect(pick(other.entries)).toEqual(pick(logins));
		});
	}
});

describe.skipIf(serverMissing)("the account", () => {
	test("changes its master password from settings and keeps every item", async () => {
		await account.add(
			emptyEntry({
				website: "burrowgate.org",
				username: "ana",
				password: "Keep-Me-1",
			}),
		);
		await start();
		context.show({ name: "main", section: "settings" });
		await until(() => buttonNamed(root, "Change master password") !== undefined);
		buttonNamed(root, "Change master password")!.click();
		await submitDialog((dialog) => {
			type(dialog, "[name=current]", password);
			type(dialog, "[name=new]", newPassword);
			type(dialog, "[name=confirm]", newPassword);
		});

		await until(() => context.account === null);
		await expect(fromServer(username, password)).rejects.toBeDefined();
		expect((await fromServer(username, newPassword)).entries.map((entry) => entry.password)).toEqual(["Keep-Me-1"]);
	});

	test("deletes every password only with the master password", async () => {
		for (const site of ["a.example.com", "b.example.com"]) await account.add(emptyEntry({ website: site, username: "ana", password: "x-Pass-1" }));
		await start();
		context.show({ name: "main", section: "settings" });
		await until(() => buttonNamed(root, "Delete all passwords") !== undefined);

		buttonNamed(root, "Delete all passwords")!.click();
		await until(() => openDialog() !== null);
		type(openDialog()!, "[name=password]", "wrong master password");
		openDialog()!.querySelector("form")!.requestSubmit();
		await until(() => openDialog()?.querySelector("[role=alert]")?.textContent?.trim() !== "" && openDialog()?.querySelector("[role=alert]") !== null);
		expect((await fromServer()).entries).toHaveLength(2);

		type(openDialog()!, "[name=password]", password);
		openDialog()!.querySelector("form")!.requestSubmit();
		await until(() => account.entries.length === 0);
		expect((await fromServer()).entries).toEqual([]);
	});

	test("is deleted only after typing the username and the master password", async () => {
		await start();
		context.show({ name: "main", section: "settings" });
		await until(() => buttonNamed(root, "Delete account") !== undefined);
		buttonNamed(root, "Delete account")!.click();
		await until(() => openDialog() !== null);

		type(openDialog()!, "[name=password]", password);
		type(openDialog()!, "[name=confirm-username]", "someone-else");
		openDialog()!.querySelector("form")!.requestSubmit();
		await Bun.sleep(200);
		expect((await fromServer()).username).toBe(username);

		type(openDialog()!, "[name=confirm-username]", username);
		openDialog()!.querySelector("form")!.requestSubmit();
		await until(() => context.account === null);
		await expect(fromServer()).rejects.toBeDefined();
	});
});
