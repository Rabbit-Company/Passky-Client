import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import type { Account } from "../../src/core/account.ts";
import { register } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import type { Platform } from "../../src/platform/platform.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import { strengthHint } from "../../src/ui/components/visuals.ts";
import type { Context } from "../../src/ui/context.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

const fast = { memory: 19_456, iterations: 2, parallelism: 1 };

setDefaultTimeout(30_000);

let server: Awaited<ReturnType<typeof startServer>>;
let counter = 0;
let root: HTMLElement;
let context: Context;
let platform: ReturnType<typeof testPlatform>;

async function until(check: () => boolean, timeout = 10_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

const buttonNamed = (scope: ParentNode, name: string) =>
	[...scope.querySelectorAll<HTMLButtonElement>("button")].find(
		(candidate) => candidate.textContent?.trim() === name || candidate.getAttribute("aria-label") === name,
	);
const press = (key: string) =>
	document.dispatchEvent(
		new KeyboardEvent("keydown", {
			key,
			ctrlKey: true,
			bubbles: true,
			cancelable: true,
		}),
	);

async function start(overrides: Partial<Platform> = {}): Promise<Account> {
	root = document.createElement("div");
	document.body.replaceChildren(root);
	platform = testPlatform(overrides);
	context = await startApp(root, platform, "10.0.0");
	counter += 1;
	const account = await register(
		server.url,
		`polishuser${counter}`,
		`polish${counter}@example.com`,
		"correct horse battery staple",
		{ pins: new KdfPins(memoryStore()), securityKeys: null },
		fast,
	);
	context.setAccount(account);
	context.show({ name: "main", section: "vault" });
	return account;
}

beforeAll(async () => {
	if (serverMissing) return;
	server = await startServer();
});

afterAll(async () => {
	if (serverMissing) return;
	await server.stop();
});

beforeEach(() => {
	for (const dialog of document.querySelectorAll("dialog")) dialog.remove();
});

describe.skipIf(serverMissing)("master password hints", () => {
	test("explain what would make the password stronger", () => {
		expect(strengthHint("")).toBeNull();
		expect(strengthHint("short1!")).toBe("hintTooShort");
		expect(strengthHint("aaaabbbbccccdddd")).toBe("hintRepeats");
		expect(strengthHint("abcdefghijkl")).toBe("hintVariety");
		expect(strengthHint("correct horse battery staple 2026")).toBeNull();
	});

	test("show under the meter while registering", async () => {
		root = document.createElement("div");
		document.body.replaceChildren(root);
		context = await startApp(root, testPlatform(), "10.0.0");
		context.show({ name: "register" });

		const input = root.querySelector<HTMLInputElement>("input[name=password]")!;
		input.value = "short";
		input.dispatchEvent(new Event("input", { bubbles: true }));
		expect(root.textContent).toContain("Use at least 12 characters.");
	});
});

describe.skipIf(serverMissing)("the busy bar", () => {
	test("is part of every sign-in card", async () => {
		root = document.createElement("div");
		document.body.replaceChildren(root);
		context = await startApp(root, testPlatform(), "10.0.0");
		expect(root.querySelector("[data-auth-card] [data-busy-bar]")).not.toBeNull();
	});
});

describe.skipIf(serverMissing)("the generator history", () => {
	test("remembers copied passwords until Passky locks", async () => {
		const account = await start();
		context.show({ name: "main", section: "generator" });
		buttonNamed(root, "Copy password")!.click();
		await until(() => root.querySelector("ul[aria-label='Recently copied'] li") !== null);
		const copied = platform.copied.at(-1)!;
		expect(root.querySelector("ul[aria-label='Recently copied']")!.textContent).toContain(copied);

		account.lock();
		context.show({ name: "locked" });
		await account.unlock("correct horse battery staple");
		context.show({ name: "main", section: "generator" });
		expect(root.querySelector("ul[aria-label='Recently copied']")).toBeNull();
	});
});

describe.skipIf(serverMissing)("desktop shortcuts", () => {
	test("lock with Ctrl+L and add with Ctrl+N in the desktop app", async () => {
		const account = await start({ name: "app" });
		context.show({ name: "main", section: "settings" });

		press("n");
		await until(() => document.querySelector("dialog[open], [role=menu]") !== null);
		document.querySelector("[role=menu]")?.remove();

		press("l");
		expect(account.locked).toBe(true);
		expect(root.textContent).toContain("Vault locked");
	});

	test("leave the browser keys alone on the web", async () => {
		const account = await start();
		press("l");
		expect(account.locked).toBe(false);
	});
});

describe.skipIf(serverMissing)("arrow keys in the vault", () => {
	const arrow = (key: "ArrowDown" | "ArrowUp", target: EventTarget = document) =>
		target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
	const selected = () => root.querySelector("[aria-current=true]")?.textContent ?? null;
	const rows = () => [...root.querySelectorAll("ul[role=list] li")].map((row) => row.textContent ?? "");

	async function withItems(): Promise<string[]> {
		const account = await start();
		for (const website of ["alpha.example.com", "bravo.example.com", "charlie.example.com"])
			await account.add(emptyEntry({ website, username: "ana.novak", password: "Secret-1" }));
		context.show({ name: "main", section: "vault" });
		await until(() => rows().length === 3);
		return rows();
	}

	test("move the selection up and down and stop at the ends", async () => {
		const order = await withItems();

		arrow("ArrowDown");
		expect(selected()).toContain(order[0]!.slice(0, 5));
		arrow("ArrowDown");
		arrow("ArrowDown");
		arrow("ArrowDown");
		expect(selected()).toContain(order[2]!.slice(0, 5));
		arrow("ArrowUp");
		expect(selected()).toContain(order[1]!.slice(0, 5));
	});

	test("work from the search field and leave other fields and dialogs alone", async () => {
		const order = await withItems();
		const search = root.querySelector<HTMLInputElement>("input[type=search]")!;

		arrow("ArrowDown", search);
		expect(selected()).toContain(order[0]!.slice(0, 5));

		const other = document.createElement("input");
		root.append(other);
		arrow("ArrowDown", other);
		expect(selected()).toContain(order[0]!.slice(0, 5));

		const dialog = document.createElement("dialog");
		dialog.setAttribute("open", "");
		document.body.append(dialog);
		arrow("ArrowDown");
		expect(selected()).toContain(order[0]!.slice(0, 5));
	});
});
