import { describe, expect, test } from "bun:test";
import { emptyEntry, type Entry, type StoredEntry } from "@rabbit-company/passky-api";
import { WebAuthn } from "@rabbit-company/webauthn";

import type { Account } from "../src/core/account.ts";
import {
	applySignal,
	applySignalQueue,
	keepPasskey,
	readSignal,
	readSignalQueue,
	SIGNAL_CHANGES_PER_SITE,
	SIGNAL_QUEUE_MAX,
	type PasskeySignal,
} from "../src/core/passkey-signals.ts";
import { createPasskey, matchingPasskeys, readPasskey, type StoredPasskey } from "../src/core/passkey.ts";
import { passkeyBroker } from "../src/extension/passkey-broker.ts";
import { REQUEST_PORT, type PasskeyAnswer } from "../src/extension/passkey-messages.ts";
import { passkeySignals, SIGNAL_CHANGES_PER_HOUR } from "../src/extension/passkey-signals.ts";
import { SESSION_KEY } from "../src/platform/extension-api.ts";
import { fakeExtension } from "./support/extension.ts";

const now = Date.parse("2026-05-01T12:00:00.000Z");

async function passkey(rpId: string, userId: string, name: string): Promise<StoredPasskey> {
	const site = new WebAuthn({ rpId, rpName: rpId, origins: [`https://${rpId}`] });
	const { options } = site.registrationOptions({ user: { id: userId, name } });
	return (await createPasskey(options, `https://${rpId}`)).passkey;
}

function stored(id: number, key: StoredPasskey, extra: Partial<Entry> = {}): StoredEntry {
	return { ...emptyEntry({ website: key.rpId, username: key.userName, kind: "passkey", data: JSON.stringify(key), ...extra }), id };
}

const passkeys = async () => {
	const ana = await passkey("burrowgate.org", "YW5h", "ana");
	const anaPhone = await passkey("burrowgate.org", "YW5h", "ana");
	const bob = await passkey("burrowgate.org", "Ym9i", "bob");
	const other = await passkey("lanternfold.net", "YW5h", "ana");
	return { ana, anaPhone, bob, other, entries: [stored(1, ana, { folder: "Work" }), stored(2, anaPhone), stored(3, bob), stored(4, other)] };
};

const dataOf = (change: { entry: Entry }) => readPasskey(change.entry.data)!;

describe("website updates about passkeys", () => {
	test("mark only the passkey the website does not know, and only on that website", async () => {
		const { ana, entries } = await passkeys();
		const changes = applySignal(entries, "burrowgate.org", { type: "unknown", credentialId: ana.credentialId }, now);

		expect(changes.map((change) => change.id)).toEqual([1]);
		expect(dataOf(changes[0]!)).toEqual({ ...ana, siteRemovedAt: "2026-05-01T12:00:00.000Z" });
		expect(changes[0]!.entry).toMatchObject({ folder: "Work", kind: "passkey", username: "ana" });
		expect(changes[0]!.entry).not.toHaveProperty("id");

		// Another website can not speak for it, and a second time changes nothing.
		expect(applySignal(entries, "lanternfold.net", { type: "unknown", credentialId: ana.credentialId }, now)).toEqual([]);
		const marked = [stored(1, dataOf(changes[0]!)), ...entries.slice(1)];
		expect(applySignal(marked, "burrowgate.org", { type: "unknown", credentialId: ana.credentialId }, now)).toEqual([]);
	});

	test("mark the passkeys of the account that the website left out, and take the mark away from listed ones", async () => {
		const { ana, anaPhone, entries } = await passkeys();
		const marked = [stored(1, { ...ana, siteRemovedAt: "2026-04-01T00:00:00.000Z" }), ...entries.slice(1)];
		const changes = applySignal(marked, "burrowgate.org", { type: "accepted", userId: "YW5h", credentialIds: [ana.credentialId] }, now);

		expect(changes.map((change) => change.id)).toEqual([1, 2]);
		expect(dataOf(changes[0]!)).toEqual(ana);
		expect(dataOf(changes[1]!).siteRemovedAt).toBe("2026-05-01T12:00:00.000Z");
		expect(dataOf(changes[1]!).credentialId).toBe(anaPhone.credentialId);
	});

	test("update the account name of the passkeys of that account", async () => {
		const { entries } = await passkeys();
		const changes = applySignal(entries, "burrowgate.org", { type: "user", userId: "YW5h", name: "ana.novak", displayName: "Ana Novak" }, now);

		expect(changes.map((change) => change.id)).toEqual([1, 2]);
		expect(changes[0]!.entry.username).toBe("ana.novak");
		expect(dataOf(changes[0]!)).toMatchObject({ userName: "ana.novak", userDisplayName: "Ana Novak" });

		// An empty name keeps the one it had, and the same name changes nothing.
		const renamed = changes.map((change) => ({ ...change.entry, id: change.id }) as StoredEntry);
		expect(applySignal(renamed, "burrowgate.org", { type: "user", userId: "YW5h", name: "", displayName: "Ana Novak" }, now)).toEqual([]);
	});

	test("are read only when well formed", () => {
		expect(readSignal({ type: "unknown", credentialId: "abc_-1" })).toEqual({ type: "unknown", credentialId: "abc_-1" });
		expect(readSignal({ type: "unknown", credentialId: "not base64url!" })).toBeNull();
		expect(readSignal({ type: "unknown", credentialId: "a".repeat(1365) })).toBeNull();
		expect(readSignal({ type: "accepted", userId: "YW5h", credentialIds: ["a", 5] })).toBeNull();
		expect(readSignal({ type: "accepted", userId: "YW5h", credentialIds: Array(1001).fill("a") })).toBeNull();
		expect(readSignal({ type: "accepted", userId: "a".repeat(87), credentialIds: [] })).toBeNull();
		expect(readSignal({ type: "user", userId: "YW5h", name: " ana ", displayName: "Ana" })).toEqual({
			type: "user",
			userId: "YW5h",
			name: "ana",
			displayName: "Ana",
		});
		expect(readSignal({ type: "user", userId: "YW5h", name: "x".repeat(256), displayName: "" })).toBeNull();
		expect(readSignal({ type: "delete-everything" })).toBeNull();
		expect(readSignal(null)).toBeNull();
	});

	test("hide a marked passkey from sign-in unless the website asks for it by its ID, and the person can keep it", async () => {
		const { ana, anaPhone } = await passkeys();
		const removed = { ...ana, siteRemovedAt: "2026-05-01T12:00:00.000Z" };
		const caller = "https://burrowgate.org";

		expect(matchingPasskeys([removed, anaPhone], { challenge: "Y2hhbGxlbmdl" }, caller)).toEqual([anaPhone]);
		expect(matchingPasskeys([removed, anaPhone], { challenge: "Y2hhbGxlbmdl", allowCredentials: [{ id: ana.credentialId }] }, caller)).toEqual([removed]);
		expect(readPasskey(keepPasskey(JSON.stringify(removed)))).toEqual(ana);
		expect(keepPasskey(JSON.stringify(ana))).toBe(JSON.stringify(ana));
	});
});

function fakeVault(entries: StoredEntry[], extra: Partial<Account> = {}) {
	const updates: { id: number; entry: Entry }[] = [];
	let current = [...entries];
	const vault = {
		locked: false,
		vaultProblem: null,
		capabilities: { itemTypes: true },
		get entries() {
			return current;
		},
		update: async (id: number, entry: Entry) => {
			updates.push({ id, entry });
			current = current.map((item) => (item.id === id ? { ...entry, id } : item));
		},
		snapshot: () => ({ updated: updates.length }),
		...extra,
	} as unknown as Account;
	return { vault, updates };
}

describe("website updates in the extension", () => {
	function request(fake: ReturnType<typeof fakeExtension>, message: unknown, url = "https://login.burrowgate.org/account") {
		fake.setSender({ id: "passky-id", url, tab: { id: 7, url }, frameId: 0 });
		const port = fake.api.runtime.connect({ name: REQUEST_PORT });
		return new Promise<PasskeyAnswer>((resolve) => {
			port.onMessage.addListener((answer) => resolve(answer as PasskeyAnswer));
			port.postMessage(message);
		});
	}

	test("save what the website said about its own passkeys, without a window", async () => {
		const { ana, entries } = await passkeys();
		const { vault, updates } = fakeVault(entries);
		const fake = fakeExtension();
		fake.session.set(SESSION_KEY, { snapshot: { kind: "legacy", keys: { authenticationHash: "5b1e9d0c" }, updated: 0 }, lockAt: Date.now() + 60_000 });
		passkeyBroker(
			fake.api,
			undefined,
			passkeySignals(fake.api, async () => vault),
		);

		const signal = { kind: "signal", rpId: "burrowgate.org", signal: { type: "unknown", credentialId: ana.credentialId } };
		expect(await request(fake, { request: signal, origin: "https://login.burrowgate.org" })).toEqual({ status: "fallback" });
		await Bun.sleep(5);
		expect(updates.map((update) => update.id)).toEqual([1]);
		expect(fake.session.get(SESSION_KEY)).toMatchObject({ snapshot: { updated: 1 } });
		expect(fake.opened).toEqual([]);
	});

	test("never open again a vault the person locked while the website's word was being saved", async () => {
		const { ana, entries } = await passkeys();
		const { vault, updates } = fakeVault(entries);
		const fake = fakeExtension();
		// Locking in the popup saves the session without its keys, with the time it would have locked anyway.
		const locked = { snapshot: { kind: "legacy", keys: null, updated: 0 }, lockAt: Date.now() + 60_000 };
		fake.session.set(SESSION_KEY, locked);
		passkeyBroker(
			fake.api,
			undefined,
			passkeySignals(fake.api, async () => vault),
		);

		const signal = { kind: "signal", rpId: "burrowgate.org", signal: { type: "unknown", credentialId: ana.credentialId } };
		await request(fake, { request: signal, origin: "https://login.burrowgate.org" });
		await Bun.sleep(5);
		expect(updates.map((update) => update.id)).toEqual([1]);
		expect(fake.session.get(SESSION_KEY)).toEqual(locked);
	});

	test("refuse a website that speaks for another site, a frame, or a broken update", async () => {
		const { ana, entries } = await passkeys();
		const { vault, updates } = fakeVault(entries);
		const fake = fakeExtension();
		passkeyBroker(
			fake.api,
			undefined,
			passkeySignals(fake.api, async () => vault),
		);
		const unknown = { type: "unknown", credentialId: ana.credentialId };

		await request(fake, { request: { kind: "signal", rpId: "burrowgate.org", signal: unknown }, origin: "https://evil.example" }, "https://evil.example/");
		await request(fake, { request: { kind: "signal", rpId: "org", signal: unknown }, origin: "https://burrowgate.org" }, "https://burrowgate.org/");
		await request(
			fake,
			{ request: { kind: "signal", rpId: "burrowgate.org", signal: { type: "unknown", credentialId: "!" } }, origin: "https://burrowgate.org" },
			"https://burrowgate.org/",
		);
		fake.setSender({ id: "passky-id", url: "https://burrowgate.org/", tab: { id: 7, url: "https://burrowgate.org/" }, frameId: 3 });
		const framed = fake.api.runtime.connect({ name: REQUEST_PORT });
		framed.postMessage({ request: { kind: "signal", rpId: "burrowgate.org", signal: unknown }, origin: "https://burrowgate.org" });
		await Bun.sleep(10);
		expect(updates).toEqual([]);
	});

	test("do nothing while the vault is locked or damaged, and limit how much one website can change", async () => {
		const many = await Promise.all(Array.from({ length: SIGNAL_CHANGES_PER_HOUR + 5 }, () => passkey("burrowgate.org", "YW5h", "ana")));
		const entries = many.map((key, index) => stored(index + 1, key));
		const fake = fakeExtension();
		const signal: PasskeySignal = { type: "accepted", userId: "YW5h", credentialIds: [] };

		for (const extra of [{ locked: true }, { vaultProblem: { older: true } }, { capabilities: { itemTypes: false } }] as Partial<Account>[]) {
			const { vault, updates } = fakeVault(entries, extra);
			await passkeySignals(fake.api, async () => vault)("burrowgate.org", signal);
			expect(updates).toEqual([]);
		}
		await passkeySignals(fake.api, async () => null)("burrowgate.org", signal);

		let clock = now;
		const { vault, updates } = fakeVault(entries);
		const handle = passkeySignals(
			fake.api,
			async () => vault,
			() => clock,
		);
		await handle("burrowgate.org", signal);
		expect(updates).toHaveLength(SIGNAL_CHANGES_PER_HOUR);
		await handle("burrowgate.org", signal);
		expect(updates).toHaveLength(SIGNAL_CHANGES_PER_HOUR);
		clock += 61 * 60_000;
		await handle("burrowgate.org", signal);
		expect(updates).toHaveLength(SIGNAL_CHANGES_PER_HOUR + 5);
	});
});

describe("website updates the phone noted while the vault was closed", () => {
	const note = (type: string, options: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ type, options, at: now - 60_000, ...extra });

	test("are read from the notes with the WebAuthn names, and broken, foreign or old ones are left out", () => {
		const credentialId = "AAECAwQFBgcICQ";
		const notes = [
			note("unknown", { rpId: "Burrowgate.org", credentialId }),
			note("accepted", { rpId: "burrowgate.org", userId: "YW5h", allAcceptedCredentialIds: [credentialId] }),
			note("user", { rpId: "burrowgate.org", userId: "YW5h", name: "ana@burrowgate.org" }),
			// A browser on Android names the website, which has to belong to the relying party.
			note("unknown", { rpId: "burrowgate.org", credentialId }, { origin: "https://login.burrowgate.org" }),
			note("unknown", { rpId: "burrowgate.org", credentialId }, { origin: "https://lanternfold.net" }),
			note("unknown", { rpId: "burrowgate.org", credentialId }, { origin: "http://burrowgate.org" }),
			note("unknown", { rpId: "co.uk", credentialId }),
			note("unknown", { rpId: "192.168.1.1", credentialId }),
			note("unknown", { rpId: "burrowgate.org", credentialId: "not base64url!" }),
			note("delete", { rpId: "burrowgate.org", credentialId }),
			note("unknown", { rpId: "burrowgate.org", credentialId }, { at: now - 31 * 24 * 60 * 60_000 }),
			note("unknown", { rpId: "burrowgate.org", credentialId }, { at: now + 10 * 60_000 }),
			null,
			"text",
		];

		expect(readSignalQueue(JSON.stringify(notes), now)).toEqual([
			{ rpId: "burrowgate.org", signal: { type: "unknown", credentialId } },
			{ rpId: "burrowgate.org", signal: { type: "accepted", userId: "YW5h", credentialIds: [credentialId] } },
			{ rpId: "burrowgate.org", signal: { type: "user", userId: "YW5h", name: "ana@burrowgate.org", displayName: "" } },
			{ rpId: "burrowgate.org", signal: { type: "unknown", credentialId } },
		]);
		for (const broken of [null, "", "{", "{}", "[1, 2]"]) expect(readSignalQueue(broken, now)).toEqual([]);

		const many = Array.from({ length: SIGNAL_QUEUE_MAX + 10 }, (_, index) => note("unknown", { rpId: `site${index}.org`, credentialId }));
		const kept = readSignalQueue(JSON.stringify(many), now);
		expect(kept).toHaveLength(SIGNAL_QUEUE_MAX);
		expect(kept[0]!.rpId).toBe("site10.org");
	});

	test("are applied when the vault opens, at most a few per website, and taken only once", async () => {
		const many = await Promise.all(Array.from({ length: SIGNAL_CHANGES_PER_SITE + 5 }, () => passkey("burrowgate.org", "YW5h", "ana")));
		const other = await passkey("lanternfold.net", "Ym9i", "bob");
		const entries = [...many.map((key, index) => stored(index + 1, key)), stored(100, other)];
		const notes = JSON.stringify([
			note("accepted", { rpId: "burrowgate.org", userId: "YW5h", allAcceptedCredentialIds: [] }),
			note("user", { rpId: "lanternfold.net", userId: "Ym9i", name: "robert", displayName: "Robert" }),
		]);

		let taken = 0;
		const take = async () => {
			taken += 1;
			return notes;
		};
		for (const extra of [{ locked: true }, { vaultProblem: { older: true } }, { capabilities: { itemTypes: false } }] as Partial<Account>[]) {
			const { vault, updates } = fakeVault(entries, extra);
			expect(await applySignalQueue(vault, take, now)).toBe(0);
			expect(updates).toEqual([]);
		}
		// Notes stay with the phone until the vault can take them.
		expect(taken).toBe(0);

		const { vault, updates } = fakeVault(entries);
		expect(await applySignalQueue(vault, take, now)).toBe(SIGNAL_CHANGES_PER_SITE + 1);
		expect(taken).toBe(1);
		expect(updates.filter((update) => update.id < 100)).toHaveLength(SIGNAL_CHANGES_PER_SITE);
		expect(updates.find((update) => update.id === 100)!.entry.username).toBe("robert");
		expect(await applySignalQueue(vault, async () => null, now)).toBe(0);
	});
});
