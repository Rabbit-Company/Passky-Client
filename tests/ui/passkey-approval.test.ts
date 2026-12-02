import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { emptyEntry, PasskyApiError } from "@rabbit-company/passky-api";
import { WebAuthn } from "@rabbit-company/webauthn";

import type { Account } from "../../src/core/account.ts";
import { register } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { createPasskey, type PasskeyAssertion, type PasskeyRegistration } from "../../src/core/passkey.ts";
import type { PasskeyAnswer, PasskeyRequest } from "../../src/extension/passkey-messages.ts";
import { extensionPlatform } from "../../src/platform/extension.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import { passkeyApproval, type PasskeyChannel } from "../../src/ui/views/passkey-approval.ts";
import { fakeExtension } from "../support/extension.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

setDefaultTimeout(30_000);

const origin = "https://example.com";
const site = new WebAuthn({
	rpId: "example.com",
	rpName: "Example",
	origins: [origin],
});

let server: Awaited<ReturnType<typeof startServer>>;
let counter = 0;
let root: HTMLElement;
let account: Account;
let answers: PasskeyAnswer[];

async function until(check: () => boolean, timeout = 10_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

const buttonNamed = (name: string) => [...root.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent?.trim() === name);

async function approve(request: PasskeyRequest | null): Promise<void> {
	const channel: PasskeyChannel = {
		load: async () => (request ? { request, origin } : null),
		answer: (answer) => void answers.push(answer),
	};
	root = document.createElement("div");
	document.body.replaceChildren(root);
	const context = await startApp(root, testPlatform({ name: "extension" }), "10.0.0", { mainView: (current) => passkeyApproval(current, channel) });
	context.setAccount(account);
	context.show({ name: "main", section: "vault" });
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
	answers = [];
	counter += 1;
	account = await register(
		server.url,
		`approvaluser${counter}`,
		`approval${counter}@example.com`,
		"correct horse battery staple",
		{ pins: new KdfPins(memoryStore()), securityKeys: null },
		{ memory: 19_456, iterations: 2, parallelism: 1 },
	);
});

describe.skipIf(serverMissing)("the passkey approval window", () => {
	test("saves a new passkey in the vault and hands it to the site", async () => {
		const { options, challenge } = site.registrationOptions({
			user: { id: "YWxpY2U", name: "alice@example.com" },
		});
		await approve({ kind: "create", options });

		await until(() => root.textContent?.includes("example.com wants to create a passkey for alice@example.com") === true);
		buttonNamed("Save passkey")!.click();
		await until(() => answers.length === 1);

		const answer = answers[0] as Extract<PasskeyAnswer, { status: "ok" }>;
		const credential = await site.verifyRegistration(answer.response as PasskeyRegistration, { challenge });
		expect(account.entries).toHaveLength(1);
		expect(account.entries[0]).toMatchObject({
			kind: "passkey",
			website: "example.com",
			username: "alice@example.com",
		});
		expect(JSON.parse(account.entries[0]!.data).credentialId).toBe(credential.id);
	});

	test("says why a passkey could not be saved and logs it, behind the logo", async () => {
		const { options } = site.registrationOptions({
			user: { id: "YWxpY2U", name: "alice@example.com" },
		});
		account.add = async () => {
			throw new PasskyApiError("PASSWORD_LIMIT_REACHED", "This account can store at most 100 passwords.", 403);
		};
		await approve({ kind: "create", options });

		await until(() => buttonNamed("Save passkey") !== undefined);
		buttonNamed("Save passkey")!.click();
		await until(() => root.textContent?.includes("You have reached the maximum number of passwords for your plan.") === true);
		expect(answers).toEqual([]);

		const logo = root.querySelector<HTMLImageElement>("img[src='assets/logo.svg']")!;
		for (let click = 0; click < 5; click++) logo.click();
		const log = document.querySelector<HTMLDialogElement>("dialog[open]")!;
		expect(log.querySelector("h2")?.textContent).toBe("Recent errors");
		await until(() => log.querySelector("[data-error]") !== null);
		const newest = log.querySelector("[data-error]")!.textContent;
		expect(newest).toContain("Saving a passkey");
		expect(newest).toContain("PasskyApiError: This account can store at most 100 passwords. | code PASSWORD_LIMIT_REACHED | HTTP 403");
		log.close();
	});

	test("refuses a second passkey for an account the site already knows", async () => {
		const first = await createPasskey(
			{
				rp: { id: "example.com" },
				user: { id: "YWxpY2U", name: "alice" },
				challenge: "Y2hhbGxlbmdlLWNoYWxsZW5nZQ",
			},
			origin,
		);
		await account.add(
			emptyEntry({
				website: "example.com",
				username: "alice",
				kind: "passkey",
				data: JSON.stringify(first.passkey),
			}),
		);
		const { options } = site.registrationOptions({
			user: { id: "YWxpY2U", name: "alice" },
			excludeCredentials: [{ id: first.passkey.credentialId }],
		});
		await approve({ kind: "create", options });

		await until(() => buttonNamed("Save passkey") !== undefined);
		buttonNamed("Save passkey")!.click();
		await until(() => answers.length === 1);
		expect(answers[0]).toMatchObject({
			status: "error",
			name: "InvalidStateError",
		});
		expect(account.entries).toHaveLength(1);
	});

	test("signs in with the passkey the user picks", async () => {
		const { options: creation, challenge: creationChallenge } = site.registrationOptions({
			user: {
				id: "YWxpY2U",
				name: "alice@example.com",
				displayName: "Alice",
			},
		});
		const created = await createPasskey(creation, origin);
		const credential = await site.verifyRegistration(created.response, {
			challenge: creationChallenge,
		});
		await account.add(
			emptyEntry({
				website: "example.com",
				username: "alice@example.com",
				kind: "passkey",
				data: JSON.stringify(created.passkey),
			}),
		);

		const { options, challenge } = site.authenticationOptions({
			allowCredentials: [{ id: credential.id }],
		});
		await approve({ kind: "get", options });
		await until(() => root.textContent?.includes("Choose the passkey to use on example.com.") === true);

		[...root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Alice"))!.click();
		await until(() => answers.length === 1);

		const answer = answers[0] as Extract<PasskeyAnswer, { status: "ok" }>;
		const result = await site.verifyAuthentication(answer.response as PasskeyAssertion, {
			challenge,
			credential: {
				id: credential.id,
				publicKey: credential.publicKey,
				signCount: credential.signCount,
			},
		});
		expect(result.credentialId).toBe(credential.id);
	});

	test("lets the browser take over and explains when nothing matches", async () => {
		const { options } = site.authenticationOptions();
		await approve({ kind: "get", options });

		await until(() => root.textContent?.includes("Passky has no passkey for example.com.") === true);
		buttonNamed("Use another device")!.click();
		await until(() => answers.length === 1);
		expect(answers).toEqual([{ status: "fallback" }]);
	});

	test("says when the request has already ended", async () => {
		await approve(null);
		await until(() => root.textContent?.includes("This request has ended.") === true);
		expect(answers).toEqual([]);
	});
});

describe.skipIf(serverMissing)("the popup passkey offer", () => {
	test("signs in to a site that waits for an autofill passkey", async () => {
		const { options: creation, challenge: creationChallenge } = site.registrationOptions({
			user: {
				id: "YWxpY2U",
				name: "alice@example.com",
				displayName: "Alice",
			},
		});
		const created = await createPasskey(creation, origin);
		const credential = await site.verifyRegistration(created.response, {
			challenge: creationChallenge,
		});
		await account.add(
			emptyEntry({
				website: "example.com",
				username: "alice@example.com",
				kind: "passkey",
				data: JSON.stringify(created.passkey),
			}),
		);
		await account.add(
			emptyEntry({
				website: "example.com",
				username: "alice@example.com",
				password: "Secret-Password-1!",
			}),
		);

		const { options, challenge } = site.authenticationOptions();
		root = document.createElement("div");
		document.body.replaceChildren(root);
		const context = await startApp(
			root,
			testPlatform({
				name: "extension",
				waitingPasskey: async () => ({
					origin,
					request: { kind: "get", conditional: true, options },
					answer: (answer) => void answers.push(answer),
				}),
			}),
			"10.0.0",
		);
		context.setAccount(account);
		context.show({ name: "main", section: "vault" });

		await until(() => root.querySelector("section[aria-label='Sign in to example.com with a passkey']") !== null);
		const offer = root.querySelector("section[aria-label='Sign in to example.com with a passkey']")!;
		[...offer.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Alice"))!.click();
		await until(() => answers.length === 1);

		const answer = answers[0] as Extract<PasskeyAnswer, { status: "ok" }>;
		const result = await site.verifyAuthentication(answer.response as PasskeyAssertion, {
			challenge,
			credential: {
				id: credential.id,
				publicKey: credential.publicKey,
				signCount: credential.signCount,
			},
		});
		expect(result.credentialId).toBe(credential.id);
	});

	test("stays hidden when no passkey matches", async () => {
		const { options } = site.authenticationOptions();
		root = document.createElement("div");
		document.body.replaceChildren(root);
		const context = await startApp(
			root,
			testPlatform({
				name: "extension",
				waitingPasskey: async () => ({
					origin,
					request: { kind: "get", conditional: true, options },
					answer: (answer) => void answers.push(answer),
				}),
			}),
			"10.0.0",
		);
		context.setAccount(account);
		context.show({ name: "main", section: "vault" });
		await Bun.sleep(100);

		expect(root.querySelector("section[aria-label^='Sign in to']")).toBeNull();
	});
});

describe.skipIf(serverMissing)("the list of sites with passkeys", () => {
	test("follows the unlocked vault and is cleared on sign-out", async () => {
		const remembered: string[][] = [];
		const provider = {
			enabled: async () => true,
			enable: async () => true,
			disable: async () => undefined,
			remember: async (sites: string[]) => void remembered.push(sites),
		};
		const created = await createPasskey(
			{
				rp: { id: "example.com" },
				user: { id: "YWxpY2U", name: "alice" },
				challenge: "Y2hhbGxlbmdlLWNoYWxsZW5nZQ",
			},
			origin,
		);
		await account.add(
			emptyEntry({
				website: "example.com",
				username: "alice",
				kind: "passkey",
				data: JSON.stringify(created.passkey),
			}),
		);
		await account.add(
			emptyEntry({
				website: "login.example.org",
				username: "bob",
				password: "Secret-Password-1!",
			}),
		);

		root = document.createElement("div");
		document.body.replaceChildren(root);
		const context = await startApp(root, testPlatform({ name: "extension", passkeyProvider: provider }), "10.0.0");
		context.setAccount(account);
		context.show({ name: "main", section: "vault" });
		expect(remembered.at(-1)).toEqual(["example.com"]);

		account.lock();
		context.show({ name: "locked" });
		expect(remembered.at(-1)).toEqual(["example.com"]);

		context.setAccount(null);
		expect(remembered.at(-1)).toEqual([]);
	});
});

describe.skipIf(serverMissing)("the passkey provider switch", () => {
	test("asks for website access and installs the page scripts", async () => {
		const fake = fakeExtension();
		const provider = extensionPlatform(fake.api).passkeyProvider!;
		expect(await provider.enabled()).toBe(false);

		expect(await provider.enable()).toBe(true);
		expect(await provider.enabled()).toBe(true);
		expect(
			[...fake.scripts.values()].map((script) => ({
				id: script.id,
				js: script.js,
				world: script.world,
				matches: script.matches,
			})),
		).toEqual([
			{
				id: "passky-passkey-page",
				js: ["passkey-page.js"],
				world: "MAIN",
				matches: ["https://*/*", "http://localhost/*"],
			},
			{
				id: "passky-passkey-bridge",
				js: ["passkey-bridge.js"],
				world: "ISOLATED",
				matches: ["https://*/*", "http://localhost/*"],
			},
		]);

		expect(await provider.enable()).toBe(true);
		expect(fake.scripts.size).toBe(2);

		await provider.disable();
		expect(await provider.enabled()).toBe(false);
		expect(fake.scripts.size).toBe(0);
		expect(fake.granted.size).toBe(0);
	});

	test("stays off when the user declines the browser prompt", async () => {
		const fake = fakeExtension();
		fake.denyPermissions();
		const provider = extensionPlatform(fake.api).passkeyProvider!;

		expect(await provider.enable()).toBe(false);
		expect(fake.scripts.size).toBe(0);
	});

	test("is only offered by the extension", () => {
		expect(testPlatform().passkeyProvider).toBeNull();
	});
});
