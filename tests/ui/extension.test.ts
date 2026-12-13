import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import type { Account } from "../../src/core/account.ts";
import { register } from "../../src/core/connect.ts";
import { exportEntries } from "../../src/core/exporters.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import type { FillOutcome } from "../../src/platform/fill.ts";
import type { Platform, SessionStore } from "../../src/platform/platform.ts";
import { otpCode, parseOtp } from "../../src/core/totp.ts";
import { ssoData } from "../../src/core/sso.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import { editEntry } from "../../src/ui/views/vault.ts";
import { editSso } from "../../src/ui/views/sso-item.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

const fast = { memory: 19_456, iterations: 2, parallelism: 1 };
const password = "correct horse battery staple";

let server: Awaited<ReturnType<typeof startServer>>;
let counter = 0;

function memorySession(): SessionStore & {
	value: { snapshot: unknown; lockAt: number } | null;
} {
	const store = {
		value: null as { snapshot: unknown; lockAt: number } | null,
		load: async () => (store.value ? structuredClone(store.value) : null),
		save: async (snapshot: unknown, lockAt: number) => void (store.value = structuredClone({ snapshot, lockAt })),
		clear: async () => void (store.value = null),
	};
	return store;
}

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

async function account(): Promise<Account> {
	counter += 1;
	const created = await register(
		server.url,
		`extuser${counter}`,
		`ext${counter}@example.com`,
		password,
		{ pins: new KdfPins(memoryStore()), securityKeys: null },
		fast,
	);
	await created.import([
		emptyEntry({
			website: "burrowgate.org",
			username: "octocat",
			password: "Secret-1",
		}),
		emptyEntry({
			website: "mail.rabbit-company.com",
			username: "me",
			password: "Secret-2",
		}),
	]);
	return created;
}

async function open(platform: Platform): Promise<HTMLElement> {
	const root = document.createElement("div");
	document.body.replaceChildren(root);
	await startApp(root, platform, "10.0.0");
	return root;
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

describe.skipIf(serverMissing)("the extension popup", () => {
	test("prefills a new login with the current website", async () => {
		const owner = await account();
		const platform = testPlatform({
			name: "extension",
			currentTab: async () => ({ url: "https://auth.rabbitpay.net/sign-in", fill: async () => "no-fields" }),
		});
		const context = await startApp(document.createElement("div"), platform, "10.0.0");
		context.setAccount(owner);
		editEntry(context, null, () => undefined);
		await until(() => document.querySelector<HTMLInputElement>('dialog[open] input[name="website"]')?.value === "auth.rabbitpay.net");
		expect(document.querySelector<HTMLInputElement>('dialog[open] input[name="website"]')?.value).toBe("auth.rabbitpay.net");
	});

	test("prefills a new SSO reminder with the current website", async () => {
		const owner = await account();
		const platform = testPlatform({
			name: "extension",
			currentTab: async () => ({ url: "https://auth.rabbitpay.net/sign-in", fill: async () => "no-fields" }),
		});
		const context = await startApp(document.createElement("div"), platform, "10.0.0");
		context.setAccount(owner);
		editSso(context, null, () => undefined);
		await until(() => document.querySelector<HTMLInputElement>('dialog[open] input[name="sso-website"]')?.value === "auth.rabbitpay.net");
		expect(document.querySelector<HTMLInputElement>('dialog[open] input[name="sso-website"]')?.value).toBe("auth.rabbitpay.net");
	});

	test("reopens straight into the vault while the session lasts", async () => {
		const session = memorySession();
		const owner = await account();
		const platform = testPlatform({ name: "extension", session });

		const first = document.createElement("div");
		document.body.replaceChildren(first);
		const context = await startApp(first, platform, "10.0.0");
		context.setAccount(owner);
		context.show({ name: "main", section: "vault" });

		expect(session.value!.lockAt).toBeGreaterThan(Date.now());
		expect(JSON.stringify(session.value)).not.toContain("Secret-1");

		const root = await open(testPlatform({ name: "extension", session }));
		await until(() => root.textContent?.includes("burrowgate.org") === true);
		expect(root.querySelector("input[name=password]")).toBeNull();
	});

	test("asks for the master password after the auto lock time", async () => {
		const session = memorySession();
		const owner = await account();
		await session.save(owner.snapshot(), Date.now() - 1);

		const root = await open(testPlatform({ name: "extension", session }));
		expect(root.querySelector("input[name=password]")).not.toBeNull();
		expect(root.textContent).not.toContain("burrowgate.org");

		const input = root.querySelector<HTMLInputElement>("input[name=password]")!;
		input.value = password;
		root.querySelector("form")!.requestSubmit();
		await until(() => root.textContent?.includes("burrowgate.org") === true);
	});

	test("forgets the session on sign out", async () => {
		const session = memorySession();
		const owner = await account();
		const context = await startApp(document.createElement("div"), testPlatform({ name: "extension", session }), "10.0.0");
		context.setAccount(owner);
		expect(session.value).not.toBeNull();

		context.setAccount(null);
		expect(session.value).toBeNull();
	});

	test("starts over when the saved session is damaged", async () => {
		const session = memorySession();
		session.value = {
			snapshot: { kind: "rest", session: { token: "broken" } },
			lockAt: Date.now() + 60_000,
		};

		const root = await open(testPlatform({ name: "extension", session }));
		expect(root.querySelector("input[name=username]")).not.toBeNull();
		await until(() => session.value === null);
	});

	test("suggests and fills passwords for the open page", async () => {
		const owner = await account();
		const fills: string[][] = [];
		let closed = 0;
		const originalClose = window.close;
		window.close = () => void (closed += 1);

		try {
			const root = document.createElement("div");
			document.body.replaceChildren(root);
			const tab = {
				url: "https://burrowgate.org/login",
				fill: async (...args: string[]) => (fills.push(args), "filled" as FillOutcome),
			};
			const context = await startApp(root, testPlatform({ name: "extension", currentTab: async () => tab }), "10.0.0");
			context.setAccount(owner);
			context.show({ name: "main", section: "vault" });

			await until(() => root.textContent?.includes("Suggested for burrowgate.org") === true);
			const block = root.querySelector("section[aria-label='Suggested for burrowgate.org']")!;
			expect(block.textContent).toContain("octocat");
			expect(block.textContent).not.toContain("mail.rabbit-company.com");

			buttonNamed(block, "Fill burrowgate.org")!.click();
			await until(() => closed === 1);
			expect(fills).toEqual([["octocat", "Secret-1", "burrowgate.org", "", ""]]);
		} finally {
			window.close = originalClose;
		}
	});

	test("reminds which provider to use on the open page without offering password fill", async () => {
		const owner = await account();
		await owner.import([emptyEntry({ website: "passky.org", username: "me@example.com", kind: "note", data: ssoData("Google") })]);
		const root = document.createElement("div");
		document.body.replaceChildren(root);
		const context = await startApp(
			root,
			testPlatform({ name: "extension", currentTab: async () => ({ url: "https://passky.org/login", fill: async () => "failed" as FillOutcome }) }),
			"10.0.0",
		);
		context.setAccount(owner);
		context.show({ name: "main", section: "vault" });
		await until(() => root.textContent?.includes("Suggested for passky.org") === true);
		const block = root.querySelector("section[aria-label='Suggested for passky.org']")!;
		expect(block.textContent).toContain("Sign in with Google");
		expect(buttonNamed(block, "Fill passky.org")).toBeUndefined();
	});

	test("fills the password and copies the code when the page has no code field", async () => {
		const owner = await account();
		await owner.import([
			emptyEntry({
				website: "uptime-monitor.org",
				username: "tanuki",
				password: "Secret-3",
				otp: "JBSWY3DPEHPK3PXP",
			}),
		]);
		const fills: string[][] = [];
		const copied: string[] = [];
		const originalClose = window.close;
		const originalWrite = navigator.clipboard.writeText;
		window.close = () => undefined;
		navigator.clipboard.writeText = async (text: string) => void copied.push(text);

		try {
			const root = document.createElement("div");
			document.body.replaceChildren(root);
			const tab = {
				url: "https://uptime-monitor.org/users/sign_in",
				fill: async (...args: string[]) => (fills.push(args), "filled" as FillOutcome),
			};
			const context = await startApp(root, testPlatform({ name: "extension", currentTab: async () => tab }), "10.0.0");
			context.setAccount(owner);
			context.show({ name: "main", section: "vault" });

			await until(() => buttonNamed(root, "Fill uptime-monitor.org") !== undefined);
			buttonNamed(root, "Fill uptime-monitor.org")!.click();
			await until(() => fills.length === 1);

			const { code } = await otpCode(parseOtp("JBSWY3DPEHPK3PXP")!);
			await until(() => copied.length === 1);
			expect(copied[0]).toBe(fills[0]![3]);
			expect(fills[0]!.slice(0, 3)).toEqual(["tanuki", "Secret-3", "uptime-monitor.org"]);
			expect(fills[0]![3]).toMatch(/^\d{6}$/);
			expect([code, (await otpCode(parseOtp("JBSWY3DPEHPK3PXP")!, Date.now() - 30_000)).code]).toContain(fills[0]![3]!);
		} finally {
			window.close = originalClose;
			navigator.clipboard.writeText = originalWrite;
		}
	});

	test("does not offer filling on insecure pages", async () => {
		const owner = await account();
		const root = document.createElement("div");
		document.body.replaceChildren(root);
		const context = await startApp(
			root,
			testPlatform({
				name: "extension",
				currentTab: async () => ({
					url: "http://burrowgate.org/login",
					fill: async () => "filled" as FillOutcome,
				}),
			}),
			"10.0.0",
		);
		context.setAccount(owner);
		context.show({ name: "main", section: "vault" });

		await until(() => root.textContent?.includes("Suggested for burrowgate.org") === true);
		expect(root.textContent).toContain("only fills passwords on secure (https) pages");
		expect(buttonNamed(root, "Fill burrowgate.org")).toBeUndefined();
	});

	test("saves a deleted login right away, so the suggestions on websites forget it too", async () => {
		const owner = await account();
		const saved: { stored: unknown[] }[] = [];
		const root = document.createElement("div");
		document.body.replaceChildren(root);
		const session = {
			load: async () => null,
			save: async (snapshot: unknown) => void saved.push(snapshot as { stored: unknown[] }),
			clear: async () => undefined,
		};
		const context = await startApp(root, testPlatform({ name: "extension", session }), "10.0.0");
		context.setAccount(owner);
		context.show({ name: "main", section: "vault" });
		const count = owner.entries.length;
		saved.length = 0;

		await owner.remove(owner.entries[0]!.id);
		expect(saved.at(-1)?.stored).toHaveLength(count - 1);

		context.setAccount(null);
		saved.length = 0;
		owner["onEntriesChanged"]?.();
		expect(saved).toHaveLength(0);
	});

	test("uses the compact layout and keeps every field labelled", async () => {
		for (const screen of ["sign-in", "register"] as const) {
			const root = document.createElement("div");
			document.body.replaceChildren(root);
			const context = await startApp(root, testPlatform({ name: "extension" }), "10.0.0");
			context.show({ name: screen });

			expect(buttonNamed(root, "Custom")).toBeDefined();
			for (const input of root.querySelectorAll<HTMLInputElement>("input:not([type=checkbox])")) {
				const label = root.querySelector<HTMLLabelElement>(`label[for="${input.id}"]`);
				expect(label?.className).toBe("sr-only");
				expect(input.placeholder.length).toBeGreaterThan(0);
			}
		}

		const root = document.createElement("div");
		document.body.replaceChildren(root);
		const context = await startApp(root, testPlatform(), "10.0.0");
		context.show({ name: "register" });
		expect(root.querySelector("label[class='sr-only']")).toBeNull();
		expect(buttonNamed(root, "Custom server")).toBeDefined();
	});

	test("offers to open the vault in a full tab only in the popup", async () => {
		const owner = await account();
		const opened: boolean[] = [];
		const popupRoot = document.createElement("div");
		document.body.replaceChildren(popupRoot);
		const popup = await startApp(
			popupRoot,
			testPlatform({
				name: "extension",
				openInTab: async () => void opened.push(true),
			}),
			"10.0.0",
		);
		popup.setAccount(owner);
		popup.show({ name: "main", section: "vault" });
		buttonNamed(popupRoot, "Open in a tab")!.click();
		await until(() => opened.length === 1);

		const tabRoot = document.createElement("div");
		document.body.replaceChildren(tabRoot);
		const tab = await startApp(tabRoot, testPlatform({ name: "extension", compactOnly: false }), "10.0.0");
		tab.setAccount(owner);
		tab.show({ name: "main", section: "vault" });
		expect(buttonNamed(tabRoot, "Open in a tab")).toBeUndefined();
	});

	test("opens Transfer in a tab before choosing a Bitwarden file", async () => {
		const owner = await account();
		const session = memorySession();
		const opened: ("transfer" | undefined)[] = [];
		const popupRoot = document.createElement("div");
		document.body.replaceChildren(popupRoot);
		const popup = await startApp(popupRoot, testPlatform({ name: "extension", session, openInTab: async (section) => void opened.push(section) }), "10.0.0");
		popup.setAccount(owner);
		popup.show({ name: "main", section: "vault" });
		const save = session.save;
		let finishSave: (() => void) | null = null;
		session.save = async (snapshot, lockAt) => {
			await new Promise<void>((resolve) => (finishSave = resolve));
			await save(snapshot, lockAt);
		};
		buttonNamed(popupRoot, "Transfer")!.click();
		await until(() => finishSave !== null);
		expect(opened).toEqual([]);
		finishSave!();
		await until(() => opened.length === 1);
		expect(opened).toEqual(["transfer"]);
		expect(document.querySelector("input[type=file]")).toBeNull();

		const tabRoot = document.createElement("div");
		document.body.replaceChildren(tabRoot);
		const tab = await startApp(tabRoot, testPlatform({ name: "extension", compactOnly: false, session }), "10.0.0", { initialSection: "transfer" });
		expect(buttonNamed(tabRoot, "Import from Bitwarden")).toBeDefined();

		const file = exportEntries("bitwarden", [emptyEntry({ website: "new.example.com", username: "alex", password: "Sample-1" })]);
		const click = HTMLInputElement.prototype.click;
		try {
			HTMLInputElement.prototype.click = function () {
				if (this.type !== "file") return click.call(this);
				Object.defineProperty(this, "files", { value: [new File([file.content], file.name)], configurable: true });
				this.dispatchEvent(new Event("change"));
			};
			buttonNamed(tabRoot, "Import from Bitwarden")!.click();
			await until(() => document.querySelector("dialog[open]") !== null);
			document.querySelector<HTMLFormElement>("dialog[open] form")!.requestSubmit();
			await until(() => tab.account?.entries.some((entry) => entry.website === "new.example.com") === true);
		} finally {
			HTMLInputElement.prototype.click = click;
		}
	});

	test("shows no suggestions outside the extension", async () => {
		const owner = await account();
		const root = document.createElement("div");
		document.body.replaceChildren(root);
		const context = await startApp(root, testPlatform(), "10.0.0");
		context.setAccount(owner);
		context.show({ name: "main", section: "vault" });
		await Bun.sleep(50);

		expect(root.textContent).not.toContain("Suggested for");
	});
});
