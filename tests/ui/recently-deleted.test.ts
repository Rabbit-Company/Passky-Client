import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import type { Account } from "../../src/core/account.ts";
import { register } from "../../src/core/connect.ts";
import { passwordHistory } from "../../src/core/item-history.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

const fast = { memory: 19_456, iterations: 2, parallelism: 1 };
setDefaultTimeout(30_000);

let server: Awaited<ReturnType<typeof startServer>>;
let account: Account;
let root: HTMLElement;
let counter = 0;

const label = (element: Element) => (element.getAttribute("aria-label") ?? element.textContent ?? "").trim();
const button = (name: string) =>
	[...document.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => label(candidate) === name || candidate.textContent?.trim() === name);
const row = (name: string) => [...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")].find((item) => item.textContent?.includes(name));
const rows = () => [...root.querySelectorAll<HTMLElement>("ul[role=list] li")].map((item) => item.textContent ?? "");
const binChip = () => [...root.querySelectorAll<HTMLButtonElement>("[role=tab]")].find((tab) => tab.textContent?.startsWith("Recently deleted"));

async function until(check: () => boolean, timeout = 10_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(5);
	}
}

async function confirm(): Promise<void> {
	await until(() => document.querySelector("dialog[open] form") !== null);
	document.querySelector<HTMLFormElement>("dialog[open] form")!.requestSubmit();
	await until(() => document.querySelector("dialog[open]") === null);
}

async function start(shown = "burrowgate.org"): Promise<void> {
	root = document.createElement("div");
	document.body.replaceChildren(root);
	const context = await startApp(root, testPlatform(), "10.0.0");
	context.setAccount(account);
	context.show({ name: "main", section: "vault" });
	await until(() => row(shown) !== undefined);
}

beforeAll(async () => {
	if (serverMissing) return;
	server = await startServer();
});

afterAll(async () => {
	if (serverMissing) return;
	await server.stop();
});

beforeEach(async () => {
	if (serverMissing) return;
	counter += 1;
	account = await register(
		server.url,
		`recentlydeleted${counter}`,
		`recentlydeleted${counter}@example.com`,
		"correct horse battery staple",
		{ pins: new KdfPins(memoryStore()), securityKeys: null },
		fast,
	);
	await account.import([
		emptyEntry({ website: "burrowgate.org", username: "ana", password: "Secret-1", folder: "Work" }),
		emptyEntry({ website: "lanternfold.net", username: "ana", password: "Secret-2" }),
	]);
});

describe.skipIf(serverMissing)("Recently deleted", () => {
	test("takes a deleted item out of the list, and Undo brings it back", async () => {
		await start();
		row("burrowgate.org")!.click();
		await until(() => button("Delete") !== undefined);
		button("Delete")!.click();

		await until(() => account.deletedEntries.length === 1);
		await until(() => row("burrowgate.org") === undefined);
		expect(document.querySelector("dialog[open]")).toBeNull();
		expect(binChip()?.textContent).toBe("Recently deleted1");

		await until(() => button("Undo") !== undefined);
		button("Undo")!.click();
		await until(() => account.deletedEntries.length === 0);
		await until(() => row("burrowgate.org") !== undefined);
		expect(account.entries.find((entry) => entry.website === "burrowgate.org")?.folder).toBe("Work");
		expect(binChip()).toBeUndefined();
	});

	test("lists deleted items with the days left, and restores one from its page", async () => {
		await account.moveToDeleted(account.entries.find((entry) => entry.website === "burrowgate.org")!.id);
		await start("lanternfold.net");
		await until(() => binChip() !== undefined);
		expect(rows().some((text) => text.includes("burrowgate.org"))).toBe(false);

		binChip()!.click();
		await until(() => row("burrowgate.org") !== undefined);
		expect(rows()).toHaveLength(1);
		expect(rows()[0]).toContain("Days left: 30");
		// Deleted items offer nothing to copy.
		expect(button("Copy password burrowgate.org")).toBeUndefined();

		row("burrowgate.org")!.click();
		await until(() => button("Restore") !== undefined);
		expect(root.querySelector("article")?.textContent).toContain("Passky removes it for good on");
		expect(root.querySelector("article")?.textContent).not.toContain("Secret-1");
		button("Restore")!.click();

		await until(() => account.deletedEntries.length === 0);
		// It stays open, now as an item in use.
		await until(() => button("Edit password") !== undefined);
		expect(root.querySelector("article h2")?.textContent).toBe("burrowgate.org");
	});

	test("tells a full free vault that deleted items still count, and empties them", async () => {
		await account.moveToDeleted(account.entries[0]!.id);
		account.profile = { ...account.profile, maxPasswords: 2 };
		await start("lanternfold.net");

		await until(() => root.textContent?.includes("Your vault is full") === true);
		expect(root.textContent).toContain("Items in Recently deleted (1)");
		button("Empty Recently deleted")!.click();
		await confirm();

		await until(() => account.deletedEntries.length === 0);
		expect(account.storedCount).toBe(1);
		await until(() => root.textContent?.includes("Your vault is full") === false);
	});
});

describe.skipIf(serverMissing)("Password history", () => {
	test("shows the earlier passwords of a login and clears them", async () => {
		const login = account.entries.find((entry) => entry.website === "burrowgate.org")!;
		await account.update(login.id, { ...login, password: "Secret-1b" });
		await start();
		row("burrowgate.org")!.click();

		await until(() => root.querySelector("[data-password-history]") !== null);
		const panel = root.querySelector<HTMLElement>("[data-password-history]")!;
		expect(panel.textContent).toContain("Password history (1)");
		expect(panel.textContent).not.toContain("Secret-1");
		panel.querySelector<HTMLButtonElement>("button[aria-label=Show]")!.click();
		expect(panel.textContent).toContain("Secret-1");

		button("Clear history")!.click();
		await confirm();
		await until(() => passwordHistory(account.entries.find((entry) => entry.id === login.id)!.data).length === 0);
		await until(() => root.querySelector("[data-password-history]") === null);
		expect(account.entries.find((entry) => entry.id === login.id)!.password).toBe("Secret-1b");
	});
});
