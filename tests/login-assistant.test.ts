import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { register, restore } from "../src/core/connect.ts";
import { KdfPins } from "../src/core/kdf-pins.ts";
import { siteDomain } from "../src/core/site-domain.ts";
import { generateSshKey } from "../src/core/ssh.ts";
import type { AccountSnapshot } from "../src/core/snapshot.ts";
import { lockedSnapshot } from "../src/core/snapshot-lock.ts";
import { otpCode, parseOtp } from "../src/core/totp.ts";
import { withLoginAccount } from "../src/core/login-email.ts";
import { ssoData } from "../src/core/sso.ts";
import { memoryStore } from "../src/platform/storage.ts";
import { SESSION_KEY } from "../src/platform/extension-api.ts";
import { setBrowserHelp } from "../src/extension/browser-help.ts";
import { createLoginChannel } from "../src/extension/create-login.ts";
import { freshVault } from "../src/extension/fresh-vault.ts";
import { clearLoginSecrets, loginBroker, readLoginOffer } from "../src/extension/login-broker.ts";
import {
	LOGIN_CREATE,
	LOGIN_CREATE_READY,
	LOGIN_FILL,
	LOGIN_GET,
	LOGIN_OFFER,
	LOGIN_RETURN,
	LOGIN_SUBMIT,
	SSH_CREATE,
	SSH_FILL,
	SSH_GET,
} from "../src/extension/login-assistant.ts";
import { sshBroker } from "../src/extension/ssh-broker.ts";
import { SSO_EXISTS, SSO_RETURN, SSO_SAVE, SSO_START } from "../src/extension/sso-capture.ts";
import { ssoSaveBroker } from "../src/extension/sso-save.ts";
import { fakeExtension } from "./support/extension.ts";
import { serverMissing, startServer } from "./support/server.ts";

let server: Awaited<ReturnType<typeof startServer>>;
let counter = 0;

beforeAll(async () => {
	if (!serverMissing) server = await startServer();
});

afterAll(async () => {
	if (!serverMissing) await server.stop();
});

describe.skipIf(serverMissing)("browser login assistance", () => {
	test("offers SSH public keys and keeps private key material out of page injections", async () => {
		counter += 1;
		const account = await register(
			server.url,
			`helper${counter}`,
			`helper${counter}@example.com`,
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		const key = await generateSshKey("ci");
		await account.add(emptyEntry({ website: "CI key", kind: "ssh-key", data: JSON.stringify({ publicKey: key.publicKey, privateKey: key.privateKey }) }));
		const fake = fakeExtension();
		fake.session.set(SESSION_KEY, { snapshot: account.snapshot(), lockAt: Date.now() + 60_000 });
		fake.setSender({ id: "passky-id", url: "https://autofill.me/form/ssh-key-generator", tab: { id: 8, url: "https://autofill.me/form/ssh-key-generator" } });
		sshBroker(fake.api);
		const found = (await fake.api.runtime.sendMessage({ type: SSH_GET })) as { keys: { id: number; title: string }[]; canCreate: boolean };
		expect(found).toEqual({ keys: [{ id: account.entries[0]!.id, title: "CI key" }], canCreate: true });
		expect(await fake.api.runtime.sendMessage({ type: SSH_FILL, id: found.keys[0]!.id, target: "12345678-1234-1234-1234-123456789abc" })).toBe(true);
		expect(fake.injected[0]?.args).toEqual([key.publicKey.trim(), "autofill.me", "12345678-1234-1234-1234-123456789abc"]);
		expect(await fake.api.runtime.sendMessage({ type: SSH_CREATE })).toBe(true);
		expect(fake.opened).toEqual(["chrome-extension://passky-id/index.html?view=tab&new=ssh-key"]);

		await setBrowserHelp(fake.api, "suggestSshKeys", false);
		expect(await fake.api.runtime.sendMessage({ type: SSH_GET })).toEqual({ keys: [], canCreate: false });
		expect(await fake.api.runtime.sendMessage({ type: SSH_FILL, id: found.keys[0]!.id, target: "12345678-1234-1234-1234-123456789abc" })).toBe(false);
		expect(await fake.api.runtime.sendMessage({ type: SSH_CREATE })).toBe(false);
		expect(fake.injected).toHaveLength(1);
		expect(fake.opened).toHaveLength(1);
	});

	test("skips a saved SSO provider even when the extension snapshot is older", async () => {
		counter += 1;
		const account = await register(
			server.url,
			`helper${counter}`,
			`helper${counter}@example.com`,
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		const snapshot = account.snapshot();
		await account.import([emptyEntry({ website: "auth.rabbitpay.net", kind: "note", data: ssoData("GitHub") })]);
		const fake = fakeExtension();
		fake.session.set(SESSION_KEY, { snapshot, lockAt: Date.now() + 60_000 });
		fake.setSender({ id: "passky-id", url: "https://auth.rabbitpay.net/sign-in", tab: { id: 8, url: "https://auth.rabbitpay.net/sign-in" } });
		ssoSaveBroker(fake.api);
		expect(await fake.api.runtime.sendMessage({ type: SSO_EXISTS, provider: "GitHub" })).toBe(true);
		expect(await fake.api.runtime.sendMessage({ type: SSO_EXISTS, provider: "Google" })).toBe(false);
		expect(await fake.api.runtime.sendMessage({ type: SSO_START, provider: "GitHub" })).toBe(true);
		fake.setSender({ id: "passky-id", url: "https://app.rabbitpay.net/", tab: { id: 8, url: "https://app.rabbitpay.net/" } });
		expect(await fake.api.runtime.sendMessage({ type: SSO_RETURN })).toBe("GitHub");
		expect(await fake.api.runtime.sendMessage({ type: SSO_EXISTS, provider: "GitHub" })).toBe(true);
		expect(await fake.api.runtime.sendMessage({ type: SSO_SAVE, provider: "GitHub" })).toBe(true);
		expect(fake.opened).toHaveLength(0);
	});

	test("suggests only matching logins, fills the selected item, and offers a new login for review", async () => {
		counter += 1;
		const account = await register(
			server.url,
			`helper${counter}`,
			`helper${counter}@example.com`,
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		await account.import([
			emptyEntry({ website: "example.com", username: "alice", password: "Secret-1", otp: "JBSWY3DPEHPK3PXP" }),
			emptyEntry({ website: "other.example", username: "bob", password: "Secret-2" }),
		]);
		const fake = fakeExtension();
		fake.session.set(SESSION_KEY, { snapshot: account.snapshot(), lockAt: Date.now() + 60_000 });
		fake.setSender({ id: "passky-id", url: "https://login.example.com/sign-in", tab: { id: 8, url: "https://login.example.com/sign-in" } });
		loginBroker(fake.api);
		const matches = (await fake.api.runtime.sendMessage({ type: LOGIN_GET })) as { id: number; username: string }[];
		expect(matches.map((item) => item.username)).toEqual(["alice"]);
		const filled = await fake.api.runtime.sendMessage({ type: LOGIN_FILL, id: matches[0]!.id });
		expect(fake.injected[0]?.args.slice(0, 3)).toEqual(["alice", "Secret-1", "login.example.com"]);
		expect(fake.injected[0]?.args[3]).toMatch(/^\d{6}$/);
		expect(filled).toEqual({ filled: true, copyCode: fake.injected[0]?.args[3] });
		expect(await fake.api.runtime.sendMessage({ type: LOGIN_SUBMIT, username: "newuser", password: "New-Secret-1" })).toBe(true);
		expect(fake.alarms.get("passky-login-pending-8")).toBeGreaterThan(Date.now());
		fake.setSender({ id: "passky-id", url: "https://app.example.com/home", tab: { id: 8, url: "https://app.example.com/home" } });
		expect(await fake.api.runtime.sendMessage({ type: LOGIN_RETURN })).toEqual({ website: "example.com", username: "newuser" });
		expect(await fake.api.runtime.sendMessage({ type: LOGIN_OFFER })).toBe(true);
		const id = new URL(fake.opened[0]!).searchParams.get("login")!;
		expect(fake.alarms.has("passky-login-pending-8")).toBe(false);
		expect(fake.alarms.get(`passky-login-offer-${id}`)).toBeGreaterThan(Date.now());
		expect(await readLoginOffer(fake.api, id)).toMatchObject({ website: "example.com", username: "newuser", password: "New-Secret-1" });
		expect(fake.alarms.has(`passky-login-offer-${id}`)).toBe(false);
		expect(await readLoginOffer(fake.api, id)).toBeNull();
		fake.setSender({ id: "passky-id", url: "https://login.example.com/sign-in", tab: { id: 8, url: "https://login.example.com/sign-in" } });
		expect(await fake.api.runtime.sendMessage({ type: LOGIN_SUBMIT, username: "alice", password: "Secret-1" })).toBe(true);
		fake.setSender({ id: "passky-id", url: "https://app.example.com/home", tab: { id: 8, url: "https://app.example.com/home" } });
		expect(await fake.api.runtime.sendMessage({ type: LOGIN_RETURN })).toBeNull();
		fake.session.set(SESSION_KEY, { snapshot: lockedSnapshot(account.snapshot()), lockAt: Date.now() + 60_000 });
		expect(await fake.api.runtime.sendMessage({ type: LOGIN_SUBMIT, username: "alice", password: "Secret-1" })).toBe(false);
		expect(fake.session.has("passky-login-pending-8")).toBe(false);
		fake.session.set("passky-login-pending-8", {
			website: "example.com",
			site: "example.com",
			username: "alice",
			password: "Secret-1",
			at: Date.now(),
			returned: true,
		});
		expect(await fake.api.runtime.sendMessage({ type: LOGIN_OFFER })).toBe(false);
		expect(fake.session.has("passky-login-pending-8")).toBe(false);
		expect(fake.opened).toHaveLength(1);
	});

	test("fills from the keyboard shortcut only for one login on a secure page, and never one in Recently deleted", async () => {
		counter += 1;
		const account = await register(
			server.url,
			`helper${counter}`,
			`helper${counter}@example.com`,
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		await account.import([
			emptyEntry({ website: "example.com", username: "alice", password: "Secret-1", otp: "JBSWY3DPEHPK3PXP" }),
			emptyEntry({ website: "two.example", username: "bob", password: "Secret-2" }),
			emptyEntry({ website: "two.example", username: "carol", password: "Secret-3" }),
			emptyEntry({ website: "bin.example", username: "dave", password: "Secret-4" }),
		]);
		await account.moveToDeleted(account.entries.find((entry) => entry.website === "bin.example")!.id);
		const fake = fakeExtension();
		fake.session.set(SESSION_KEY, { snapshot: account.snapshot(), lockAt: Date.now() + 60_000 });
		const broker = loginBroker(fake.api);

		expect(await broker.fillOnlyLogin(8, "https://login.example.com/sign-in")).toBe(true);
		expect(fake.injected[0]?.target).toEqual({ tabId: 8 });
		expect(fake.injected[0]?.args.slice(0, 3)).toEqual(["alice", "Secret-1", "login.example.com"]);
		expect(fake.injected[0]?.args[3]).toMatch(/^\d{6}$/);

		expect(await broker.fillOnlyLogin(8, "https://two.example/")).toBe(false);
		expect(await broker.fillOnlyLogin(8, "https://bin.example/")).toBe(false);
		expect(await broker.fillOnlyLogin(8, "http://example.com/")).toBe(false);
		await setBrowserHelp(fake.api, "suggestLogins", false);
		expect(await broker.fillOnlyLogin(8, "https://login.example.com/sign-in")).toBe(false);
		expect(fake.injected).toHaveLength(1);
	});

	test("stops suggesting a login that another device deleted", async () => {
		counter += 1;
		const account = await register(
			server.url,
			`helper${counter}`,
			`helper${counter}@example.com`,
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		await account.import([
			emptyEntry({ website: "example.com", username: "alice", password: "Secret-1" }),
			emptyEntry({ website: "example.com", username: "bob", password: "Secret-2" }),
		]);
		const fake = fakeExtension();
		const lockAt = Date.now() + 60_000;
		const snapshot = account.snapshot();
		fake.session.set(SESSION_KEY, { snapshot, lockAt });
		fake.setSender({ id: "passky-id", url: "https://example.com/login", tab: { id: 8, url: "https://example.com/login" } });
		await account.remove(account.entries.find((entry) => entry.username === "alice")!.id);

		loginBroker(fake.api);
		const matches = (await fake.api.runtime.sendMessage({ type: LOGIN_GET })) as { username: string }[];
		expect(matches.map((item) => item.username)).toEqual(["bob"]);
		expect(fake.session.get(SESSION_KEY)).toEqual({ snapshot, lockAt });
	});

	test("keeps a vault locked that was locked during the check, and works without a connection", async () => {
		counter += 1;
		const account = await register(
			server.url,
			`helper${counter}`,
			`helper${counter}@example.com`,
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		await account.add(emptyEntry({ website: "example.com", username: "alice", password: "Secret-1" }));
		const snapshot = account.snapshot();
		await account.add(emptyEntry({ website: "example.com", username: "bob", password: "Secret-2" }));
		const fake = fakeExtension();
		fake.session.set(SESSION_KEY, { snapshot, lockAt: Date.now() + 60_000 });
		const opening = freshVault(fake.api)();
		await Bun.sleep(0);
		const locked = { snapshot: lockedSnapshot(snapshot), lockAt: 0 };
		fake.session.set(SESSION_KEY, locked);
		expect(await opening).toBeNull();
		expect(fake.session.get(SESSION_KEY)).toEqual(locked);

		fake.session.set(SESSION_KEY, { snapshot, lockAt: Date.now() + 60_000 });
		const realFetch = globalThis.fetch;
		globalThis.fetch = (async () => {
			throw new TypeError("offline");
		}) as unknown as typeof fetch;
		try {
			expect((await freshVault(fake.api)())?.entries.map((entry) => entry.username)).toEqual(["alice"]);
		} finally {
			globalThis.fetch = realFetch;
		}
	});

	test("keeps the session it had to renew, and asks only once when that needs the person", async () => {
		counter += 1;
		const account = await register(
			server.url,
			`helper${counter}`,
			`helper${counter}@example.com`,
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		await account.add(emptyEntry({ website: "example.com", username: "alice", password: "Secret-1" }));
		const snapshot = account.snapshot();
		const lockAt = Date.now() + 600_000;
		const signIns: string[] = [];
		const realFetch = globalThis.fetch;
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input, init);
			if (request.method === "POST" && /\/sessions$/.test(new URL(request.url).pathname)) signIns.push(request.url);
			return realFetch(request);
		}) as typeof fetch;
		const now = Date.now;
		try {
			// Signing out ends the session that the snapshot holds.
			await account.signOut();
			const fake = fakeExtension();
			fake.session.set(SESSION_KEY, { snapshot, lockAt });
			const currentVault = freshVault(fake.api, 10_000);
			expect((await currentVault())?.entries.map((entry) => entry.username)).toEqual(["alice"]);
			expect(signIns).toHaveLength(1);
			const saved = fake.session.get(SESSION_KEY) as { snapshot: unknown; lockAt: number };
			expect(saved.lockAt).toBe(lockAt);
			expect(saved.snapshot).not.toEqual(snapshot);

			Date.now = () => now() + 11_000;
			expect(await currentVault()).not.toBeNull();
			expect(await freshVault(fake.api, 10_000)()).not.toBeNull();
			expect(signIns).toHaveLength(1);

			// Locked while the new session was on its way.
			fake.session.set(SESSION_KEY, { snapshot, lockAt });
			const opening = freshVault(fake.api, 10_000)();
			await Bun.sleep(0);
			const locked = { snapshot: lockedSnapshot(snapshot), lockAt: 0 };
			fake.session.set(SESSION_KEY, locked);
			expect(await opening).toBeNull();
			expect(fake.session.get(SESSION_KEY)).toEqual(locked);

			// A second factor needs the person, so the background does not keep trying.
			const other = await restore(saved.snapshot as AccountSnapshot, null);
			const setup = await other.startTotp();
			await other.confirmTotp((await otpCode(parseOtp(setup.secret)!)).code);
			const protectedSnapshot = other.snapshot();
			await other.signOut();
			fake.session.set(SESSION_KEY, { snapshot: protectedSnapshot, lockAt });
			signIns.length = 0;
			const waiting = freshVault(fake.api, 10_000);
			expect((await waiting())?.entries).toHaveLength(1);
			expect(signIns).toHaveLength(1);
			Date.now = () => now() + 100_000;
			expect(await waiting()).not.toBeNull();
			expect(signIns).toHaveLength(1);
		} finally {
			Date.now = now;
			globalThis.fetch = realFetch;
		}
	});

	test("locks a refreshed vault in memory when the saved session is locked", async () => {
		counter += 1;
		const account = await register(
			server.url,
			`helper${counter}`,
			`helper${counter}@example.com`,
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		await account.add(emptyEntry({ website: "example.com", username: "alice", password: "Secret-1" }));
		const snapshot = account.snapshot();
		const fake = fakeExtension();
		await fake.api.storage.session.set({ [SESSION_KEY]: { snapshot, lockAt: Date.now() + 60_000 } });
		const currentVault = freshVault(fake.api);
		const opened = await currentVault();
		expect(opened?.locked).toBe(false);
		await fake.api.storage.session.set({ [SESSION_KEY]: { snapshot: lockedSnapshot(snapshot), lockAt: Date.now() + 60_000 } });
		await Bun.sleep(0);
		expect(opened?.locked).toBe(true);
		expect(await currentVault()).toBeNull();
	});

	test("puts no login back when Passky gets locked while the server answers", async () => {
		counter += 1;
		const account = await register(
			server.url,
			`helper${counter}`,
			`helper${counter}@example.com`,
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		const fake = fakeExtension();
		const snapshot = account.snapshot();
		fake.session.set(SESSION_KEY, { snapshot, lockAt: Date.now() + 60_000 });
		fake.setSender({ id: "passky-id", url: "https://example.com/home", tab: { id: 8, url: "https://example.com/home" } });
		loginBroker(fake.api);
		expect(await fake.api.runtime.sendMessage({ type: LOGIN_SUBMIT, username: "newuser", password: "New-Secret-1" })).toBe(true);
		const realFetch = globalThis.fetch;
		globalThis.fetch = (async (...request: Parameters<typeof fetch>) => {
			const response = await realFetch(...request);
			fake.session.set(SESSION_KEY, { snapshot: lockedSnapshot(snapshot), lockAt: 0 });
			await clearLoginSecrets(fake.api);
			return response;
		}) as typeof fetch;
		try {
			expect(await fake.api.runtime.sendMessage({ type: LOGIN_RETURN })).toBeNull();
		} finally {
			globalThis.fetch = realFetch;
		}
		expect([...fake.session.keys()]).toEqual([SESSION_KEY]);
		expect([...fake.alarms.keys()]).toEqual([]);
	});

	test("does only what is turned on", async () => {
		counter += 1;
		const account = await register(
			server.url,
			`helper${counter}`,
			`helper${counter}@example.com`,
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		await account.import([emptyEntry({ website: "example.com", username: "alice", password: "Secret-1", otp: "JBSWY3DPEHPK3PXP" })]);
		const fake = fakeExtension();
		fake.session.set(SESSION_KEY, { snapshot: account.snapshot(), lockAt: Date.now() + 60_000 });
		fake.setSender({ id: "passky-id", url: "https://example.com/welcome", tab: { id: 8, url: "https://example.com/welcome" } });
		loginBroker(fake.api);
		const send = (message: object) => fake.api.runtime.sendMessage(message);
		const login = { type: LOGIN_SUBMIT, username: "newuser", password: "New-Secret-1" };
		const signup = { ...login, signup: true };
		const pending = "passky-login-pending-8";

		await setBrowserHelp(fake.api, "saveSignups", false);
		expect(await send(signup)).toBe(false);
		expect(fake.session.has(pending)).toBe(false);
		expect(await send(login)).toBe(true);
		await setBrowserHelp(fake.api, "saveLogins", false);
		expect(await send({ type: LOGIN_RETURN })).toBeNull();
		expect(fake.session.has(pending)).toBe(false);
		expect(await send(login)).toBe(false);

		await setBrowserHelp(fake.api, "saveSignups", true);
		expect(await send(signup)).toBe(true);
		expect(await send({ type: LOGIN_RETURN })).toEqual({ website: "example.com", username: "newuser" });

		const [match] = (await send({ type: LOGIN_GET })) as { id: number }[];
		// The code is the fourth argument of the function that fills the page.
		const fill = async () => ({ result: await send({ type: LOGIN_FILL, id: match!.id }), code: fake.injected.at(-1)?.args[3] });
		await setBrowserHelp(fake.api, "fillCodes", false);
		expect(await fill()).toEqual({ result: { filled: true, copyCode: expect.stringMatching(/^\d{6}$/) }, code: "" });
		await setBrowserHelp(fake.api, "copyCodes", false);
		expect(await fill()).toEqual({ result: { filled: true, copyCode: "" }, code: "" });
		await setBrowserHelp(fake.api, "fillCodes", true);
		expect(await fill()).toEqual({ result: { filled: true, copyCode: "" }, code: expect.stringMatching(/^\d{6}$/) });
		await setBrowserHelp(fake.api, "suggestLogins", false);
		expect(await send({ type: LOGIN_GET })).toEqual([]);
		expect(await send({ type: LOGIN_FILL, id: match!.id })).toBe(false);
	});

	test("creates a login for a sign-up and offers an update when the website got something else", async () => {
		counter += 1;
		const account = await register(
			server.url,
			`helper${counter}`,
			`helper${counter}@example.com`,
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		const fake = fakeExtension();
		loginBroker(fake.api);
		fake.setSender({ id: "passky-id", url: "https://shop.example.com/register", tab: { id: 8, url: "https://shop.example.com/register" } });
		const send = (message: object) => fake.api.runtime.sendMessage(message);
		expect(await send({ type: LOGIN_CREATE_READY })).toBe(false);
		fake.session.set(SESSION_KEY, { snapshot: lockedSnapshot(account.snapshot()), lockAt: 0 });
		expect(await send({ type: LOGIN_CREATE_READY })).toBe(true);
		fake.session.set(SESSION_KEY, { snapshot: account.snapshot(), lockAt: Date.now() + 60_000 });

		expect(await send({ type: LOGIN_CREATE, username: "", email: "alice@example.com", asks: ["email"], maxLength: 16 })).toBe(true);
		const firstWindow = [...fake.windows.keys()][0]!;
		expect(await send({ type: LOGIN_CREATE, username: "", email: "alice@example.com", asks: ["email"], maxLength: 16 })).toBe(true);
		expect(fake.windows.has(firstWindow)).toBe(false);
		const reference = new URL([...fake.windows.values()][0]!).searchParams.get("request")!;
		expect(await createLoginChannel(fake.api, "8.00000000-0000-0000-0000-000000000000").load()).toBeNull();

		let closed = 0;
		const channel = createLoginChannel(fake.api, reference, () => void (closed += 1));
		expect(await channel.load()).toMatchObject({
			host: "shop.example.com",
			website: "example.com",
			username: "",
			email: "alice@example.com",
			asks: ["email"],
			maxLength: 16,
		});
		await account.add(emptyEntry({ website: "example.com", username: "alice@example.com", password: "Generated-1" }));
		const id = account.entries[0]!.id;
		expect(await channel.fill("alice@example.com", "", "Generated-1")).toBe("filled");
		expect(fake.injected.at(-1)).toMatchObject({ target: { tabId: 8 }, args: ["alice@example.com", "Generated-1", "shop.example.com", ""] });
		channel.close();
		await Bun.sleep(5);
		expect(closed).toBe(1);
		expect(await createLoginChannel(fake.api, reference).load()).toBeNull();

		const signup = (username: string, password: string, names: string[] = []) => send({ type: LOGIN_SUBMIT, signup: true, username, password, names });
		await channel.saved(id);
		expect(await signup("alice", "Generated-1", ["alice", "alice@example.com"])).toBe(true);
		expect(await send({ type: LOGIN_RETURN })).toBeNull();

		await channel.saved(id);
		expect(await signup("alice2@example.com", "Generated-1")).toBe(true);
		expect(await send({ type: LOGIN_RETURN })).toEqual({ website: "example.com", username: "alice2@example.com", update: true });
		expect(await send({ type: LOGIN_OFFER })).toBe(true);
		const offer = new URL(fake.opened.at(-1)!).searchParams.get("login")!;
		expect(await readLoginOffer(fake.api, offer)).toMatchObject({ username: "alice2@example.com", password: "Generated-1", entryId: id });

		expect(await send({ type: LOGIN_SUBMIT, username: "alice@example.com", password: "Changed-2" })).toBe(true);
		expect(await send({ type: LOGIN_RETURN })).toEqual({ website: "example.com", username: "alice@example.com", update: true });
		expect(await signup("bob@example.com", "Another-3")).toBe(true);
		expect(await send({ type: LOGIN_RETURN })).toEqual({ website: "example.com", username: "bob@example.com" });

		await setBrowserHelp(fake.api, "suggestPasswords", false);
		expect(await send({ type: LOGIN_CREATE_READY })).toBe(false);
		expect(await send({ type: LOGIN_CREATE, username: "" })).toBe(false);
	});

	test("fills and recognizes a login by its username and by its email", async () => {
		counter += 1;
		const account = await register(
			server.url,
			`helper${counter}`,
			`helper${counter}@example.com`,
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		const both = withLoginAccount("", { username: "alice", email: "alice@example.com" });
		await account.import([
			emptyEntry({ website: "example.com", ...both, password: "Secret-1" }),
			emptyEntry({ website: "example.com", username: "bob@example.com", password: "Secret-2" }),
		]);
		const id = (password: string) => account.entries.find((entry) => entry.password === password)!.id;
		const fake = fakeExtension();
		fake.session.set(SESSION_KEY, { snapshot: account.snapshot(), lockAt: Date.now() + 60_000 });
		fake.setSender({ id: "passky-id", url: "https://example.com/login", tab: { id: 8, url: "https://example.com/login" } });
		loginBroker(fake.api);
		const send = (message: object) => fake.api.runtime.sendMessage(message);
		const offered = async (message: object) => {
			expect(await send({ type: LOGIN_SUBMIT, ...message })).toBe(true);
			if (!(await send({ type: LOGIN_RETURN }))) return null;
			await send({ type: LOGIN_OFFER });
			return readLoginOffer(fake.api, new URL(fake.opened.at(-1)!).searchParams.get("login")!);
		};

		await send({ type: LOGIN_FILL, id: id("Secret-1") });
		expect(fake.injected.at(-1)?.args).toEqual(["alice", "Secret-1", "example.com", "", "alice@example.com"]);

		expect(await offered({ username: "alice@example.com", password: "Secret-1" })).toBeNull();
		expect(await offered({ username: "alice@example.com", password: "Changed-1" })).toMatchObject({
			username: "alice",
			email: "alice@example.com",
			entryId: id("Secret-1"),
		});
		expect(await offered({ username: "bob@example.com", password: "Changed-2" })).toMatchObject({ username: "bob@example.com", entryId: id("Secret-2") });
		expect(await offered({ signup: true, username: "bob", email: "bob@example.com", password: "Changed-2" })).toMatchObject({
			username: "bob",
			email: "bob@example.com",
			entryId: id("Secret-2"),
		});
		expect(await offered({ signup: true, username: "carol", email: "carol@example.com", password: "Secret-3" })).toMatchObject({
			username: "carol",
			email: "carol@example.com",
		});
	});

	test("does not offer a login already saved after the extension snapshot", async () => {
		counter += 1;
		const account = await register(
			server.url,
			`helper${counter}`,
			`helper${counter}@example.com`,
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		const snapshot = account.snapshot();
		await account.import([
			emptyEntry({
				website: "authenticationtest.com",
				username: "totp@authenticationtest.com",
				password: "Secret-1",
				otp: "otpauth://totp/AuthenticationTest:totp%40authenticationtest.com?secret=JBSWY3DPEHPK3PXP",
			}),
		]);
		const fake = fakeExtension();
		fake.session.set(SESSION_KEY, { snapshot, lockAt: Date.now() + 60_000 });
		fake.setSender({ id: "passky-id", url: "https://authenticationtest.com/login", tab: { id: 8, url: "https://authenticationtest.com/login" } });
		loginBroker(fake.api);
		expect(await fake.api.runtime.sendMessage({ type: LOGIN_SUBMIT, username: "totp@authenticationtest.com", password: "Secret-1" })).toBe(true);
		fake.setSender({ id: "passky-id", url: "https://authenticationtest.com/", tab: { id: 8, url: "https://authenticationtest.com/" } });
		expect(await fake.api.runtime.sendMessage({ type: LOGIN_RETURN })).toBeNull();
		expect(fake.session.has("passky-login-pending-8")).toBe(false);
	});
});

test("site preferences include sibling hosts without crossing public suffixes", () => {
	expect(siteDomain("auth.rabbitpay.net")).toBe("rabbitpay.net");
	expect(siteDomain("login.example.co.uk")).toBe("example.co.uk");
	expect(siteDomain("alice.github.io")).toBe("alice.github.io");
});
