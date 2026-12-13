import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import type { Account } from "../../src/core/account.ts";
import { register } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { createPasskey } from "../../src/core/passkey.ts";
import { generatePgpKey } from "../../src/core/pgp-generate.ts";
import { generateSshKey } from "../../src/core/ssh.ts";
import type { FillOutcome } from "../../src/platform/fill.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

const fast = { memory: 19_456, iterations: 2, parallelism: 1 };
const password = "correct horse battery staple";
const leavesTheVault = new Set(["Lock", "Sign out", "Revoke", "Revoke all sessions"]);
const sections = ["vault", "generator", "transfer", "settings"] as const;

setDefaultTimeout(240_000);

let server: Awaited<ReturnType<typeof startServer>>;
let account: Account;
let context: Context;
let root: HTMLElement;
let counter = 0;
const problems: string[] = [];

const record = (kind: string) => (value: unknown) =>
	void problems.push(
		`${kind}: ${value instanceof Error ? (value.stack ?? value.message) : String((value as ErrorEvent)?.error ?? (value as PromiseRejectionEvent)?.reason ?? value)}`,
	);
const onError = record("error");
const onRejection = record("unhandled rejection");
const consoleError = console.error;

async function settle(rounds = 6): Promise<void> {
	for (let round = 0; round < rounds; round += 1) await Bun.sleep(5);
}

function label(element: Element): string {
	return (element.getAttribute("aria-label") ?? element.textContent ?? "").replace(/\s+/g, " ").trim();
}

function clickables(scope: ParentNode): Map<string, HTMLElement> {
	const found = new Map<string, HTMLElement>();
	const seen = new Map<string, number>();
	for (const element of scope.querySelectorAll<HTMLElement>("button, [role=menuitem], [role=radio], [role=switch], [role=tab], select, a[href]")) {
		if ((element as HTMLButtonElement).disabled || element.closest("[hidden]")) continue;
		const name = `${element.tagName.toLowerCase()}:${label(element)}`;
		const occurrence = (seen.get(name) ?? 0) + 1;
		seen.set(name, occurrence);
		found.set(`${name}#${occurrence}`, element);
	}
	return found;
}

function closeEverything(): void {
	document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
	for (const dialog of document.querySelectorAll("dialog")) {
		if ((dialog as HTMLDialogElement).open) (dialog as HTMLDialogElement).close();
		dialog.remove();
	}
	document.querySelector("[data-menu]")?.remove();
}

function activate(element: HTMLElement): void {
	if (element instanceof HTMLSelectElement) {
		const options = [...element.options].filter((option) => !option.disabled);
		const next = options.find((option) => option.value !== element.value) ?? options[0];
		if (next) element.value = next.value;
		element.dispatchEvent(new Event("change", { bubbles: true }));
	} else {
		element.click();
	}
}

async function exerciseDialog(): Promise<void> {
	const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
	if (!dialog) return;
	for (const [, element] of clickables(dialog)) {
		const text = label(element);
		if (element.closest("form") && (element as HTMLButtonElement).type === "submit") continue;
		if (/^(Cancel|Close|Back)$/.test(text)) continue;
		if (
			element instanceof HTMLSelectElement ||
			element.getAttribute("role") === "switch" ||
			element.getAttribute("role") === "radio" ||
			/Show|Hide|Generate|Copy/.test(text)
		)
			activate(element);
	}
	await settle(3);
	dialog.querySelector("form")?.requestSubmit();
	await settle(10);
}

async function pressEverything(where: string, open: () => Promise<void>): Promise<string[]> {
	await open();
	await settle();
	const pressed: string[] = [];
	const keys = [...clickables(root).keys()];

	for (const key of keys) {
		if (leavesTheVault.has(key.replace(/^[a-z]+:/, "").replace(/#\d+$/, ""))) continue;
		closeEverything();
		await open();
		await settle(3);

		const element = clickables(root).get(key);
		if (!element) continue;
		const before = problems.length;
		activate(element);
		await settle();

		if (document.querySelector("[data-menu]")) {
			const items = [...document.querySelectorAll<HTMLElement>("[data-menu] [role=menuitem]")].map(label);
			for (const item of items) {
				closeEverything();
				await open();
				await settle(3);
				clickables(root).get(key)?.click();
				await settle(3);
				const entry = [...document.querySelectorAll<HTMLElement>("[data-menu] [role=menuitem]")].find((candidate) => label(candidate) === item);
				entry?.click();
				await settle();
				await exerciseDialog();
				pressed.push(`${key} > ${item}`);
			}
		} else {
			await exerciseDialog();
		}

		if (problems.length > before) problems.push(`  while pressing "${key}" in ${where}`);
		pressed.push(key);
	}

	closeEverything();
	return pressed;
}

async function seed(owner: Account): Promise<void> {
	const ssh = await generateSshKey("ci@passky");
	const pgp = await generatePgpKey({
		name: "Ana Tester",
		email: "ana@example.com",
		algorithm: "ecdsa-p384",
		version: 4,
		expiresInYears: 2,
		passphrase: "",
	});
	const { passkey } = await createPasskey(
		{
			rp: { id: "example.com", name: "Example" },
			user: { id: "dXNlcg", name: "ana@example.com" },
			challenge: "Y2hhbGxlbmdlLWNoYWxsZW5nZQ",
		},
		"https://example.com",
	);

	const items = [
		emptyEntry({
			website: "burrowgate.org",
			username: "ana",
			password: "Weak",
			otp: "otpauth://totp/GitHub:ana?secret=JBSWY3DPEHPK3PXP",
			folder: "Work",
			favorite: true,
			message: "Main account",
		}),
		emptyEntry({
			website: "uptime-monitor.org",
			username: "ana",
			password: "Weak",
			folder: "Work",
		}),
		emptyEntry({
			website: "Deploy key",
			kind: "ssh-key",
			data: JSON.stringify({
				publicKey: ssh.publicKey,
				privateKey: ssh.privateKey,
			}),
		}),
		emptyEntry({
			website: pgp.userId,
			kind: "pgp-key",
			data: JSON.stringify({
				publicKey: pgp.publicKey,
				privateKey: pgp.privateKey,
			}),
		}),
		emptyEntry({
			website: "example.com",
			username: passkey.userName,
			kind: "passkey",
			data: JSON.stringify(passkey),
		}),
		emptyEntry({
			website: "Home",
			kind: "note",
			data: JSON.stringify({ text: "Alarm code 4821" }),
		}),
		emptyEntry({
			website: "Travel card",
			kind: "card",
			data: JSON.stringify({
				cardholder: "Ana Novak",
				number: "4242424242424242",
				expMonth: "03",
				expYear: "2031",
				cvv: "321",
				pin: "9876",
			}),
		}),
		emptyEntry({
			website: "My home",
			kind: "identity",
			data: JSON.stringify({ type: "identity", firstName: "Ana", lastName: "Novak", country: "SI", passport: "PB1234567" }),
		}),
	];
	for (const item of items) await owner.add(item);
}

async function start(overrides: Parameters<typeof testPlatform>[0] = {}): Promise<void> {
	root = document.createElement("div");
	document.body.replaceChildren(root);
	context = await startApp(root, testPlatform(overrides), "10.0.0");
	context.setAccount(account);
	context.show({ name: "main", section: "vault" });
}

function restore(section: (typeof sections)[number]): () => Promise<void> {
	return async () => {
		if (!context.account) context.setAccount(account);
		if (account.locked) await account.unlock(password);
		context.show({ name: "main", section });
	};
}

function openItem(name: string): () => Promise<void> {
	return async () => {
		await restore("vault")();
		await settle(3);
		[...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")].find((button) => button.textContent?.includes(name))?.click();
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
	counter += 1;
	account = await register(
		server.url,
		`clickall${counter}`,
		`clickall${counter}@example.com`,
		password,
		{ pins: new KdfPins(memoryStore()), securityKeys: null },
		fast,
	);
	await seed(account);
	problems.length = 0;
	window.addEventListener("error", onError);
	window.addEventListener("unhandledrejection", onRejection);
	process.on("unhandledRejection", onRejection);
	console.error = (...values: unknown[]) => void problems.push(`console.error: ${values.map(String).join(" ")}`);
});

afterEach(() => {
	window.removeEventListener("error", onError);
	window.removeEventListener("unhandledrejection", onRejection);
	process.off("unhandledRejection", onRejection);
	console.error = consoleError;
	closeEverything();
});

const items = ["burrowgate.org", "Deploy key", "Ana Tester", "example.com", "Home", "Travel card"];

for (const layout of ["wide", "compact"] as const) {
	describe.skipIf(serverMissing)(`every button in the ${layout} layout`, () => {
		const platform =
			layout === "compact"
				? {
						name: "extension" as const,
						currentTab: async () => ({
							url: "https://burrowgate.org/login",
							fill: async () => "filled" as FillOutcome,
							hasCardFields: async () => true,
							fillCard: async () => "filled" as FillOutcome,
							hasIdentityFields: async () => true,
							fillIdentity: async () => "filled" as const,
						}),
					}
				: {};

		for (const section of sections) {
			test(`works on the ${section} page`, async () => {
				await start(platform);
				const pressed = await pressEverything(section, restore(section));

				if (Bun.env.PASSKY_SHOW_PRESSED) console.log(section, layout, pressed.length, pressed.join(" | "));
				expect(pressed.length).toBeGreaterThan(2);
				expect(problems).toEqual([]);
				expect(account.entries.length).toBeGreaterThanOrEqual(7);
			});
		}

		test("works on every kind of item", async () => {
			await start(platform);
			const pressed: string[] = [];
			for (const item of items) pressed.push(...(await pressEverything(item, openItem(item))));

			expect(pressed.length).toBeGreaterThan(items.length * 3);
			expect(problems).toEqual([]);
		});
	});
}

describe.skipIf(serverMissing)("leaving the vault", () => {
	test("revokes the current session from settings", async () => {
		await start();
		context.show({ name: "main", section: "settings" });
		let revoke: HTMLButtonElement | undefined;
		for (let attempt = 0; attempt < 100 && !revoke; attempt += 1) {
			revoke = [...root.querySelectorAll<HTMLButtonElement>("button")].find((button) => label(button) === "Revoke");
			if (!revoke) await Bun.sleep(20);
		}
		expect(revoke).toBeDefined();
		revoke!.click();
		for (let attempt = 0; attempt < 100 && context.account; attempt += 1) await Bun.sleep(20);
		expect(context.account).toBeNull();
		expect(root.querySelector("input[name=username]")).not.toBeNull();
		expect(problems).toEqual([]);
	});

	test("revokes every session from settings", async () => {
		await start();
		context.show({ name: "main", section: "settings" });
		let revoke: HTMLButtonElement | undefined;
		for (let attempt = 0; attempt < 100 && !revoke; attempt += 1) {
			revoke = [...root.querySelectorAll<HTMLButtonElement>("button")].find((button) => label(button) === "Revoke all sessions");
			if (!revoke) await Bun.sleep(20);
		}
		expect(revoke).toBeDefined();
		revoke!.click();
		const confirm = [...document.querySelectorAll<HTMLButtonElement>("dialog[open] button")].find((button) => label(button) === "Revoke all sessions");
		expect(confirm).toBeDefined();
		confirm!.click();
		for (let attempt = 0; attempt < 100 && context.account; attempt += 1) await Bun.sleep(20);
		expect(context.account).toBeNull();
		expect(root.querySelector("input[name=username]")).not.toBeNull();
		expect(problems).toEqual([]);
	});

	test("locks and unlocks again", async () => {
		await start();
		[...root.querySelectorAll<HTMLButtonElement>("button")].find((button) => label(button) === "Lock")!.click();
		await settle();
		expect(account.locked).toBe(true);

		const field = root.querySelector<HTMLInputElement>("input[type=password]")!;
		field.value = password;
		field.dispatchEvent(new Event("input", { bubbles: true }));
		field.form!.requestSubmit();
		for (let wait = 0; wait < 200 && account.locked; wait += 1) await Bun.sleep(20);

		expect(account.locked).toBe(false);
		expect(problems).toEqual([]);
	});

	test("signs out from the lock screen", async () => {
		await start();
		[...root.querySelectorAll<HTMLButtonElement>("button")].find((button) => label(button) === "Lock")!.click();
		await settle();
		[...root.querySelectorAll<HTMLButtonElement>("button")].find((button) => label(button) === "Sign out")!.click();
		await settle(20);
		if (document.querySelector("dialog[open] form")) document.querySelector<HTMLFormElement>("dialog[open] form")!.requestSubmit();
		await settle(20);

		expect(context.account).toBeNull();
		expect(root.querySelector("input[name=username]")).not.toBeNull();
		expect(problems).toEqual([]);
	});
});
