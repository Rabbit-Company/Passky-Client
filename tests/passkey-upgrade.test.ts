import { describe, expect, test } from "bun:test";
import type { Entry } from "@rabbit-company/passky-api";
import { WebAuthn } from "@rabbit-company/webauthn";

import type { Account } from "../src/core/account.ts";
import { createPasskey, fromBase64Url, type PasskeyRegistration } from "../src/core/passkey.ts";
import { isLoginSecretKey } from "../src/extension/login-broker.ts";
import { passkeyBroker } from "../src/extension/passkey-broker.ts";
import { PASSKEY_SITES_KEY, REQUEST_PORT, type PasskeyAnswer } from "../src/extension/passkey-messages.ts";
import { passkeyUpgrade, rememberFill, UPGRADE_PREFIX, UPGRADE_WINDOW } from "../src/extension/passkey-upgrade.ts";
import { SESSION_KEY } from "../src/platform/extension-api.ts";
import { fakeExtension } from "./support/extension.ts";

const origin = "https://burrowgate.org";
const site = new WebAuthn({ rpId: "burrowgate.org", rpName: "Burrowgate", origins: [origin] });

function options(name = "octocat") {
	return site.registrationOptions({ user: { id: "octocat-handle", name } });
}

function fakeVault(entries: Entry[] = [], extra: Partial<Account> = {}) {
	const added: Entry[] = [];
	const vault = {
		locked: false,
		vaultProblem: null,
		capabilities: { itemTypes: true },
		get entries() {
			return [...entries, ...added];
		},
		add: async (entry: Entry) => void added.push(entry),
		snapshot: () => ({ saved: added.length }),
		...extra,
	} as unknown as Account;
	return { vault, added };
}

/** What marks a saved session as unlocked: it holds its keys. */
const open = { kind: "legacy", keys: { authenticationHash: "5b1e9d0c" } };

function setup(vault: Account | null = fakeVault().vault) {
	const fake = fakeExtension();
	fake.session.set(SESSION_KEY, { snapshot: { ...open, saved: 0 }, lockAt: Date.now() + 60_000 });
	return { fake, upgrade: passkeyUpgrade(fake.api, async () => vault) };
}

const fill = { site: "burrowgate.org", names: ["octocat", "octocat@example.com"], folder: "Work" };

describe("passkey upgrades after a password sign-in", () => {
	test("save a passkey without asking when Passky just filled the password of that account", async () => {
		const { vault, added } = fakeVault();
		const { fake, upgrade } = setup(vault);
		await rememberFill(fake.api, 7, fill);
		const { options: request, challenge } = options();

		const answer = await upgrade(request, origin, "burrowgate.org", 7);
		expect(answer.status).toBe("ok");
		const response = (answer as { response: PasskeyRegistration }).response;

		// Nobody approved it just now, so the flags say so: backed up, attested data, but not present and not verified.
		expect(fromBase64Url(response.response.authenticatorData)[32]).toBe(0x58);
		const client = JSON.parse(new TextDecoder().decode(fromBase64Url(response.response.clientDataJSON)));
		expect(client).toMatchObject({ type: "webauthn.create", challenge, origin });
		expect(response.response.publicKeyAlgorithm).toBe(-7);

		expect(added).toHaveLength(1);
		expect(added[0]).toMatchObject({ kind: "passkey", website: "burrowgate.org", username: "octocat", folder: "Work" });
		expect(fake.session.get(PASSKEY_SITES_KEY)).toEqual(["burrowgate.org"]);
		expect(fake.session.get(SESSION_KEY)).toMatchObject({ snapshot: { saved: 1 } });

		// The fill is used up.
		expect(await upgrade(options().options, origin, "burrowgate.org", 7)).toEqual({ status: "fallback" });
		expect(added).toHaveLength(1);
	});

	test("match the email of the login as well, in any case", async () => {
		const { vault, added } = fakeVault();
		const { fake, upgrade } = setup(vault);
		await rememberFill(fake.api, 7, fill);
		expect((await upgrade(options("OctoCat@Example.com").options, origin, "burrowgate.org", 7)).status).toBe("ok");
		expect(added).toHaveLength(1);
	});

	test("step aside without a fill, in another tab, for another account or another site", async () => {
		const { vault, added } = fakeVault();
		const { fake, upgrade } = setup(vault);
		expect(await upgrade(options().options, origin, "burrowgate.org", 7)).toEqual({ status: "fallback" });

		await rememberFill(fake.api, 7, fill);
		expect(await upgrade(options().options, origin, "burrowgate.org", 8)).toEqual({ status: "fallback" });
		expect(await upgrade(options().options, origin, "burrowgate.org", undefined)).toEqual({ status: "fallback" });
		expect(await upgrade(options("someone-else").options, origin, "burrowgate.org", 7)).toEqual({ status: "fallback" });

		await rememberFill(fake.api, 7, fill);
		const other = { ...options().options, rp: { id: "uptime-monitor.org", name: "Uptime" } };
		expect(await upgrade(other, "https://uptime-monitor.org", "uptime-monitor.org", 7)).toEqual({ status: "fallback" });
		expect(added).toHaveLength(0);
	});

	test("step aside after the time is up", async () => {
		const { vault, added } = fakeVault();
		const { fake, upgrade } = setup(vault);
		fake.session.set(`${UPGRADE_PREFIX}7`, { ...fill, at: Date.now() - UPGRADE_WINDOW - 1 });
		expect(await upgrade(options().options, origin, "burrowgate.org", 7)).toEqual({ status: "fallback" });
		fake.session.set(`${UPGRADE_PREFIX}7`, { ...fill, at: Date.now() + 60_000 });
		expect(await upgrade(options().options, origin, "burrowgate.org", 7)).toEqual({ status: "fallback" });
		expect(added).toHaveLength(0);
	});

	test("never make a second passkey for an account that has one", async () => {
		const { passkey } = await createPasskey(
			{ rp: { id: "burrowgate.org" }, user: { id: "b2xkLWhhbmRsZQ", name: "octocat" }, challenge: "Y2hhbGxlbmdl" },
			origin,
		);
		const { vault, added } = fakeVault([
			{
				kind: "passkey",
				website: "burrowgate.org",
				username: "octocat",
				data: JSON.stringify(passkey),
				password: "",
				message: "",
				folder: "",
				favorite: false,
				otp: "",
			} as unknown as Entry,
		]);
		const { fake, upgrade } = setup(vault);
		await rememberFill(fake.api, 7, fill);
		expect(await upgrade(options().options, origin, "burrowgate.org", 7)).toEqual({ status: "fallback" });
		expect(added).toHaveLength(0);
	});

	test("step aside when the vault is locked, damaged or the server cannot keep passkeys", async () => {
		for (const vault of [
			null,
			fakeVault([], { locked: true }).vault,
			fakeVault([], { vaultProblem: "damaged" as never }).vault,
			fakeVault([], { capabilities: { itemTypes: false } as never }).vault,
		]) {
			const { fake, upgrade } = setup(vault);
			await rememberFill(fake.api, 7, fill);
			expect(await upgrade(options().options, origin, "burrowgate.org", 7)).toEqual({ status: "fallback" });
		}
	});

	test("forget the fill when Passky locks", () => {
		expect(isLoginSecretKey(`${UPGRADE_PREFIX}7`)).toBe(true);
	});

	test("are answered by the broker without opening a window", async () => {
		const fake = fakeExtension();
		const asked: unknown[] = [];
		passkeyBroker(fake.api, async (request, from, rpId, tabId) => {
			asked.push({ user: request.user.name, from, rpId, tabId });
			return { status: "fallback" };
		});
		const port = fake.connectFrom(REQUEST_PORT, { url: "https://burrowgate.org/account", frameId: 0, tab: { id: 7 } });
		const received: PasskeyAnswer[] = [];
		port.onMessage.addListener((message) => void received.push(message as PasskeyAnswer));
		port.postMessage({ request: { kind: "create", conditional: true, options: options().options }, origin });
		for (let round = 0; round < 10; round += 1) await Bun.sleep(0);

		expect(asked).toEqual([{ user: "octocat", from: origin, rpId: "burrowgate.org", tabId: 7 }]);
		expect(received).toEqual([{ status: "fallback" }]);
		expect(fake.windows.size).toBe(0);
	});
});
