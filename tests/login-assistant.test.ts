import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { register } from "../src/core/connect.ts";
import { KdfPins } from "../src/core/kdf-pins.ts";
import { siteDomain } from "../src/core/site-domain.ts";
import { lockedSnapshot } from "../src/core/snapshot-lock.ts";
import { ssoData } from "../src/core/sso.ts";
import { memoryStore } from "../src/platform/storage.ts";
import { SESSION_KEY } from "../src/platform/extension-api.ts";
import { loginBroker, readLoginOffer } from "../src/extension/login-broker.ts";
import { LOGIN_FILL, LOGIN_GET, LOGIN_OFFER, LOGIN_RETURN, LOGIN_SUBMIT } from "../src/extension/login-assistant.ts";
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
		await account.import([emptyEntry({ website: "auth.planetscale.com", kind: "note", data: ssoData("GitHub") })]);
		const fake = fakeExtension();
		fake.session.set(SESSION_KEY, { snapshot, lockAt: Date.now() + 60_000 });
		fake.setSender({ id: "passky-id", url: "https://auth.planetscale.com/sign-in", tab: { id: 8, url: "https://auth.planetscale.com/sign-in" } });
		ssoSaveBroker(fake.api);
		expect(await fake.api.runtime.sendMessage({ type: SSO_EXISTS, provider: "GitHub" })).toBe(true);
		expect(await fake.api.runtime.sendMessage({ type: SSO_EXISTS, provider: "Google" })).toBe(false);
		expect(await fake.api.runtime.sendMessage({ type: SSO_START, provider: "GitHub" })).toBe(true);
		fake.setSender({ id: "passky-id", url: "https://app.planetscale.com/", tab: { id: 8, url: "https://app.planetscale.com/" } });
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
	expect(siteDomain("auth.planetscale.com")).toBe("planetscale.com");
	expect(siteDomain("login.example.co.uk")).toBe("example.co.uk");
	expect(siteDomain("alice.github.io")).toBe("alice.github.io");
});
