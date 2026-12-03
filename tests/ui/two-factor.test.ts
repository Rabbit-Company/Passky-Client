import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { emptyEntry, PasskySession } from "@rabbit-company/passky-api";
import { generateTOTP } from "@rabbit-company/totp";

import type { Account, SecurityKeys } from "../../src/core/account.ts";
import { register } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { SoftwareAuthenticator } from "../support/authenticator.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

const fast = { memory: 19_456, iterations: 2, parallelism: 1 };
const password = "correct horse battery staple";

let server: Awaited<ReturnType<typeof startServer>>;
let counter = 0;
let root: HTMLElement;

async function until(check: () => boolean, timeout = 10_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

function set(scope: ParentNode, selector: string, value: string): void {
	const input = scope.querySelector<HTMLInputElement>(selector)!;
	input.value = value;
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

const buttonNamed = (scope: ParentNode, name: string) =>
	[...scope.querySelectorAll<HTMLButtonElement>("button")].find(
		(candidate) => candidate.textContent?.trim() === name || candidate.getAttribute("aria-label") === name,
	);
const visibleAlert = (scope: ParentNode) => [...scope.querySelectorAll("[role=alert]")].find((alert) => !alert.hasAttribute("hidden"))?.textContent ?? "";
const openDialog = () => document.querySelector<HTMLDialogElement>("dialog[open]")!;

function device(authenticator: SoftwareAuthenticator): SecurityKeys {
	return {
		register: (options) => authenticator.register(options),
		authenticate: (options) => authenticator.authenticate(options),
	};
}

async function account(securityKeys: SecurityKeys | null = null): Promise<{ username: string; account: Account }> {
	counter += 1;
	const username = `twofactor${counter}`;
	const created = await register(server.url, username, `${username}@example.com`, password, { pins: new KdfPins(memoryStore()), securityKeys }, fast);

	return { username, account: created };
}

async function app(securityKeys: SecurityKeys | null = null): Promise<Context> {
	root = document.createElement("div");
	document.body.replaceChildren(root);

	return startApp(root, testPlatform({ securityKeys }), "10.0.0");
}

async function submitPassword(username: string): Promise<void> {
	buttonNamed(root, "Custom server")!.click();
	set(root, "input[name=server]", server.url);
	set(root, "input[name=username]", username);
	set(root, "input[name=password]", password);
	root.querySelector("form")!.requestSubmit();
}

beforeAll(async () => {
	if (serverMissing) return;
	server = await startServer({
		WEBAUTHN_RP_ID: "vault.passky.org",
		WEBAUTHN_ORIGINS: "https://vault.passky.org",
	});
});

afterAll(async () => {
	if (serverMissing) return;
	await server.stop();
});

beforeEach(() => {
	for (const dialog of document.querySelectorAll("dialog")) dialog.remove();
});

describe.skipIf(serverMissing)("signing in with a second factor", () => {
	test("asks for a code, offers backup codes and opens the vault", async () => {
		const { username, account: owner } = await account();
		const setup = await owner.startTotp();
		const codes = (await owner.confirmTotp(await generateTOTP(setup.secret)))!;

		await app();
		await submitPassword(username);
		await until(() => root.querySelector("input[name=otp]") !== null && !root.querySelector("input[name=password]"));

		expect(root.textContent).toContain("Confirm it is you");
		expect(buttonNamed(root, "Use security key")).toBeUndefined();

		set(root, "input[name=otp]", "000000");
		root.querySelector("form")!.requestSubmit();
		await until(() => visibleAlert(root) !== "");
		expect(visibleAlert(root)).toContain("not accepted");

		const switcher = buttonNamed(root, "Use a backup code instead")!;
		expect(switcher.hidden).toBe(false);
		switcher.click();
		expect(buttonNamed(root, "Use an authenticator code instead")!.hidden).toBe(false);
		expect(root.querySelector<HTMLElement>("input[name=backup-code]")!.closest("[hidden]")).toBeNull();
		set(root, "input[name=backup-code]", codes[0]!);
		root.querySelector("form")!.requestSubmit();

		await until(
			() => root.textContent?.includes("No passwords yet") || root.querySelector("[role=tab]") !== null || root.textContent?.includes(username) === true,
		);
		expect(root.querySelector("input[name=backup-code]")).toBeNull();
	});

	test("goes back to the password step", async () => {
		const { username, account: owner } = await account();
		const setup = await owner.startTotp();
		await owner.confirmTotp(await generateTOTP(setup.secret));

		await app();
		await submitPassword(username);
		await until(() => buttonNamed(root, "Back") !== undefined);

		buttonNamed(root, "Back")!.click();
		expect(root.querySelector("input[name=password]")).not.toBeNull();
		expect(buttonNamed(root, "Sign in")!.disabled).toBe(false);
	});

	test("uses a security key when the device has one", async () => {
		const authenticator = await SoftwareAuthenticator.create();
		const { username, account: owner } = await account(device(authenticator));
		await owner.addSecurityKey("Blue key");

		const context = await app(device(authenticator));
		await submitPassword(username);
		await until(() => buttonNamed(root, "Use security key") !== undefined);

		buttonNamed(root, "Use security key")!.click();
		await until(() => context.account !== null);
		expect(context.account!.username).toBe(username);
	});

	test("explains when the security key can not be used here", async () => {
		const authenticator = await SoftwareAuthenticator.create();
		const { username, account: owner } = await account(device(authenticator));
		await owner.addSecurityKey("Blue key");

		await app(null);
		await submitPassword(username);
		await until(() => root.textContent?.includes("can not be used on this device") === true);

		expect(buttonNamed(root, "Use security key")).toBeUndefined();
		expect(root.querySelector<HTMLElement>("input[name=backup-code]")!.closest("[hidden]")).toBeNull();
		expect(root.querySelector<HTMLElement>("input[name=otp]")!.closest("[hidden]")).not.toBeNull();
	});
});

describe.skipIf(serverMissing)("a session that expired while the vault was locked", () => {
	test("asks only for a new code after unlocking", async () => {
		// Three codes are used here and the server takes each only once: the current one, the next and the previous.
		// Start early in a 30 second step, so all three stay valid until the end.
		if (Date.now() % 30_000 > 15_000) await Bun.sleep(30_000 - (Date.now() % 30_000));
		const now = Date.now();
		const { username, account: owner } = await account();
		const setup = await owner.startTotp();
		await owner.confirmTotp(await generateTOTP(setup.secret, { timestamp: now }));

		const context = await app();
		await submitPassword(username);
		await until(() => root.querySelector("input[name=otp]") !== null && !root.querySelector("input[name=password]"));
		set(root, "input[name=otp]", await generateTOTP(setup.secret, { timestamp: now + 30_000 }));
		root.querySelector("form")!.requestSubmit();
		await until(() => context.account !== null);
		const signedIn = context.account!;

		// The server forgets the token, as it does after a long time.
		const snapshot = (signedIn as unknown as { session: PasskySession }).session.snapshot();
		await PasskySession.restore(snapshot).signOut();
		signedIn.lock();
		context.show({ name: "locked" });

		set(root, "input[name=password]", password);
		root.querySelector("form")!.requestSubmit();
		await until(() => root.textContent?.includes("Your session expired") === true);
		expect(context.account).toBe(signedIn);
		expect(root.querySelector("input[name=password]")).toBeNull();

		set(root, "input[name=otp]", await generateTOTP(setup.secret, { timestamp: now - 30_000 }));
		root.querySelector("form")!.requestSubmit();
		await until(() => root.querySelector("input[name=otp]") === null);
		expect(context.account).toBe(signedIn);
		expect(signedIn.locked).toBe(false);
		await signedIn.refresh();
	}, 30_000);
});

describe.skipIf(serverMissing)("security settings", () => {
	async function settingsFor(owner: Account, securityKeys: SecurityKeys | null = null): Promise<Context> {
		const context = await app(securityKeys);
		context.setAccount(owner);
		context.show({ name: "main", section: "settings" });
		return context;
	}

	test("delete every password only after the master password", async () => {
		const { account: owner } = await account();
		await owner.import([
			emptyEntry({
				website: "passky.org",
				username: "me",
				password: "Secret-1",
			}),
		]);
		await settingsFor(owner);

		buttonNamed(root, "Delete all passwords")!.click();
		const dialog = openDialog();
		set(dialog, "input[name=password]", "not the password");
		dialog.querySelector("form")!.requestSubmit();
		await until(() => visibleAlert(dialog) !== "");
		expect(visibleAlert(dialog)).toBe("Master password is incorrect.");
		expect(owner.entries).toHaveLength(1);

		set(dialog, "input[name=password]", password);
		dialog.querySelector("form")!.requestSubmit();
		await until(() => !dialog.open);
		expect(owner.entries).toEqual([]);
	});

	test("set up an authenticator app in two steps", async () => {
		const { account: owner } = await account();
		await settingsFor(owner);

		buttonNamed(root, "Turn on")!.click();
		await until(() => document.querySelector("dialog[open] input[name=totp]") !== null);
		const dialog = openDialog();
		const secret = [...dialog.querySelectorAll("p")].map((paragraph) => paragraph.textContent ?? "").find((text) => /^[A-Z2-7]{16,}$/.test(text))!;
		expect(owner.profile.totp).toBe(false);

		set(dialog, "input[name=totp]", await generateTOTP(secret));
		dialog.querySelector("form")!.requestSubmit();
		await until(() => openDialog() !== dialog && openDialog() !== null);

		expect(openDialog().querySelectorAll("li")).toHaveLength(10);
		expect(owner.profile.totp).toBe(true);
		expect(root.textContent).toContain("10 unused codes");
	});

	test("add, list and remove security keys", async () => {
		const authenticator = await SoftwareAuthenticator.create();
		const { account: owner } = await account(device(authenticator));
		await settingsFor(owner, device(authenticator));

		buttonNamed(root, "Add security key")!.click();
		const naming = openDialog();
		set(naming, "input[name=key-name]", "Blue key");
		naming.querySelector("form")!.requestSubmit();
		await until(() => openDialog() !== naming && openDialog() !== null);
		expect(openDialog().querySelectorAll("li")).toHaveLength(10);
		openDialog().close();

		await until(() => root.textContent?.includes("Blue key") === true);
		buttonNamed(root, "Remove")!.click();
		const removal = openDialog();
		set(removal, "input[name=password]", password);
		removal.querySelector("form")!.requestSubmit();
		await until(() => !removal.open);

		expect(owner.profile.securityKeys).toBe(0);
		await until(() => !root.textContent?.includes("Blue key"));
	});

	test("explain when security keys can not be added on this device", async () => {
		const { account: owner } = await account();
		await settingsFor(owner, null);

		expect(buttonNamed(root, "Add security key")!.disabled).toBe(true);
		expect(root.textContent).toContain("can not be added on this device");
	});
});
