import { afterEach, describe, expect, test } from "bun:test";

import { iosAutofillPlatform, iosPasskeyChannel, iosSaveChannel, type AutofillBridge } from "../src/platform/ios-autofill.ts";
import { BiometricError } from "../src/platform/platform.ts";
import { sharedStore } from "../src/platform/storage.ts";
import { SIGNAL_QUEUE_KEY } from "../src/core/passkey-signals.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

function fakeBridge(
	options: {
		vault?: string | null;
		unlock?: string | Error;
		domain?: string | null;
		oneTimeCode?: boolean;
		recordId?: string;
		passkey?: unknown;
		save?: unknown;
	} = {},
) {
	const values = new Map<string, string>();
	const sent: { command: string; [key: string]: unknown }[] = [];
	const bridge: AutofillBridge = {
		async postMessage(message) {
			sent.push(message);
			switch (message.command) {
				case "storeGet":
					return values.get(message.key as string) ?? null;
				case "storeSet":
					return void values.set(message.key as string, message.value as string);
				case "storeRemove":
					return void values.delete(message.key as string);
				case "biometricStatus":
					return { available: true, enrolled: true, method: "face-id", enabled: true, unlockable: true, expiresAt: 1 };
				case "biometricLoad":
					return options.vault === undefined ? '{"kind":"rest"}' : options.vault;
				case "biometricUnlock":
					if (options.unlock instanceof Error) throw options.unlock;
					return options.unlock ?? '{"authenticationHash":"x"}';
				case "request":
					return {
						domain: options.domain === undefined ? "github.com" : options.domain,
						label: null,
						oneTimeCode: options.oneTimeCode === true,
						recordId: options.recordId ?? null,
					};
				case "passkeyRequest":
					return options.passkey ?? null;
				case "saveRequest":
					return options.save ?? null;
				default:
					return null;
			}
		},
	};
	return { bridge, values, sent };
}

describe("Passky in the iOS AutoFill extension", () => {
	test("names Face ID and keeps its values in the folder it shares with the app", async () => {
		const fake = fakeBridge();
		const platform = await iosAutofillPlatform(fake.bridge);
		expect(platform.biometrics?.method).toBe("face-id");

		await platform.store.set("settings", "{}");
		expect(fake.values.get("settings")).toBe("{}");
		expect(await platform.store.get("settings")).toBe("{}");
		await platform.store.remove("settings");
		expect(await platform.store.get("settings")).toBeNull();
	});

	test("goes online with the app's session but never signs in", async () => {
		const requests: string[] = [];
		globalThis.fetch = Object.assign(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				requests.push(`${init?.method ?? "GET"} ${String(input)}`);
				return new Response("{}");
			},
			{ preconnect: () => undefined },
		);
		const platform = await iosAutofillPlatform(fakeBridge().bridge);

		await fetch("https://eu.passky.org/api/v1/passwords?since=4&check=1");
		await fetch("https://eu.passky.org/api/v1/passwords", { method: "POST", body: "{}" });
		await expect(fetch("https://eu.passky.org/api/v1/sessions", { method: "POST", body: "{}" })).rejects.toThrow("AutoFill does not sign in");
		await expect(fetch(new Request("https://eu.passky.org/api/v1/sessions/", { method: "POST", body: "{}" }))).rejects.toThrow("AutoFill does not sign in");
		await expect(fetch("https://old.passky.example/?action=getToken", { method: "POST" })).rejects.toThrow("AutoFill does not sign in");
		expect(requests).toEqual(["GET https://eu.passky.org/api/v1/passwords?since=4&check=1", "POST https://eu.passky.org/api/v1/passwords"]);
		expect(platform.autofill!.keepsSession).toBe(true);
	});

	test("opens the saved vault locked and saves it again only after it changed, without its keys", async () => {
		const fake = fakeBridge({ vault: '{"kind":"rest","session":{"keys":null}}' });
		const platform = await iosAutofillPlatform(fake.bridge);

		expect(await platform.session!.load()).toEqual({ snapshot: { kind: "rest", session: { keys: null } }, lockAt: 0 });
		await platform.session!.save({ kind: "rest", session: { keys: { authenticationHash: "x" } } }, 0);
		await platform.session!.clear();
		expect(fake.sent.map((message) => message.command)).not.toContain("biometricSave");
		await platform.session!.save({ kind: "rest", session: { keys: { authenticationHash: "x" } }, syncedAt: 5 }, 0);
		await platform.session!.save({ kind: "rest", session: { keys: { authenticationHash: "x" } }, syncedAt: 5 }, 0);
		expect(fake.sent.filter((message) => message.command === "biometricSave")).toEqual([
			{ command: "biometricSave", locked: '{"kind":"rest","session":{"keys":null},"syncedAt":5}' },
		]);
		expect(await platform.biometrics!.unlock(() => undefined, "unlock")).toEqual({ authenticationHash: "x" });
		expect(fake.sent.find((message) => message.command === "biometricUnlock")?.reason).toBe("unlock your passwords");
	});

	test("has no saved vault when Face ID unlock is off", async () => {
		const platform = await iosAutofillPlatform(fakeBridge({ vault: null }).bridge);
		expect(await platform.session!.load()).toBeNull();
	});

	test("passes on why Face ID did not open the vault", async () => {
		const platform = await iosAutofillPlatform(fakeBridge({ unlock: new Error("invalidated") }).bridge);
		const failure = await platform.biometrics!.unlock(() => undefined, "unlock").catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(BiometricError);
		expect((failure as BiometricError).reason).toBe("invalidated");
	});

	test("asks for the website iOS named and fills the chosen login", async () => {
		const fake = fakeBridge();
		const platform = await iosAutofillPlatform(fake.bridge);
		expect(await platform.autofill!.request()).toEqual({ package: null, label: null, domain: "github.com", oneTimeCode: false, entryId: null });
		const tapped = await iosAutofillPlatform(fakeBridge({ recordId: "42" }).bridge);
		expect((await tapped.autofill!.request())?.entryId).toBe("42");

		await platform.autofill!.fill("testuser", "secret");
		expect(fake.sent.at(-1)).toEqual({ command: "fill", username: "testuser", password: "secret" });
	});

	test("asks for a verification code and fills it", async () => {
		const fake = fakeBridge({ oneTimeCode: true });
		const platform = await iosAutofillPlatform(fake.bridge);
		expect((await platform.autofill!.request())?.oneTimeCode).toBe(true);

		await platform.autofill!.fillCode!("123456");
		expect(fake.sent.at(-1)).toEqual({ command: "fillCode", code: "123456" });
	});

	test("turns a passkey sign-in from iOS into a request the approval screen signs", async () => {
		const hash = "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU";
		const fake = fakeBridge({ passkey: { kind: "get", rpId: "github.com", clientDataHash: hash, allowCredentials: ["AQID"] } });
		const channel = await iosPasskeyChannel(fake.bridge);
		const loaded = await channel!.load();

		expect(loaded).toEqual({
			request: { kind: "get", options: { rpId: "github.com", challenge: hash, allowCredentials: [{ id: "AQID" }] } },
			origin: "https://github.com",
			rpId: "github.com",
			clientDataHash: hash,
		});
		channel!.answer({ status: "ok", response: { id: "AQID" } } as never);
		expect(fake.sent.at(-1)).toEqual({ command: "passkeyFinish", json: '{"id":"AQID"}' });
		channel!.answer({ status: "cancelled" } as never);
		expect(fake.sent.at(-1)).toEqual({ command: "passkeyCancel" });
	});

	test("creates a passkey iOS asked for and saves the vault without its keys", async () => {
		const hash = "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU";
		const fake = fakeBridge({
			passkey: {
				kind: "create",
				rpId: "webauthn.io",
				clientDataHash: hash,
				userName: "alex",
				userHandle: "dXNlcg",
				algorithms: [-7],
				excludeCredentials: ["AQID"],
			},
		});
		const channel = await iosPasskeyChannel(fake.bridge);
		const loaded = await channel!.load();

		expect(loaded).toEqual({
			request: {
				kind: "create",
				options: {
					rp: { id: "webauthn.io", name: "webauthn.io" },
					user: { id: "dXNlcg", name: "alex", displayName: "alex" },
					challenge: hash,
					pubKeyCredParams: [{ type: "public-key", alg: -7 }],
					excludeCredentials: [{ id: "AQID" }],
				},
			},
			origin: "https://webauthn.io",
			rpId: "webauthn.io",
			clientDataHash: hash,
		} as never);

		const snapshot = { kind: "rest", session: { token: "t", keys: { authenticationHash: "x" } } };
		await channel!.saved!({ snapshot: () => snapshot } as never);
		expect(fake.sent.at(-1)).toEqual({
			command: "biometricSave",
			locked: JSON.stringify({ kind: "rest", session: { token: "t", keys: null } }),
		});
	});

	test("keeps the logins and passkeys iOS suggests current", async () => {
		const fake = fakeBridge();
		const platform = await iosAutofillPlatform(fake.bridge);
		await platform.credentialIdentities!.replace([{ kind: "password", id: "1", domain: "github.com", userName: "alex" }]);
		expect(fake.sent.at(-1)).toEqual({
			command: "credentialIdentities",
			json: '[{"kind":"password","id":"1","domain":"github.com","userName":"alex"}]',
		});
	});

	test("takes the website updates iOS gave while the vault was closed, once", async () => {
		const fake = fakeBridge();
		const platform = await iosAutofillPlatform(fake.bridge);
		expect(await platform.passkeySignals!()).toBeNull();
		fake.values.set(SIGNAL_QUEUE_KEY, "[]");
		expect(await platform.passkeySignals!()).toBe("[]");
		expect(fake.values.has(SIGNAL_QUEUE_KEY)).toBe(false);
	});

	test("offers to save the login iOS gave", async () => {
		const fake = fakeBridge({ save: { domain: "github.com", username: "alex", password: "hunter2" } });
		const platform = await iosAutofillPlatform(fake.bridge);

		const channel = await platform.autofill!.savePassword!();
		expect(channel!.request).toEqual({ domain: "github.com", username: "alex", password: "hunter2" });
		await channel!.saved!({ snapshot: () => ({ kind: "rest", session: { keys: { authenticationHash: "x" } } }) } as never);
		expect(fake.sent.at(-1)).toEqual({ command: "biometricSave", locked: '{"kind":"rest","session":{"keys":null}}' });
		channel!.done();
		expect(fake.sent.at(-1)).toEqual({ command: "saveDone" });
		channel!.cancel();
		expect(fake.sent.at(-1)).toEqual({ command: "cancel" });
	});

	test("has nothing to save when iOS asked for a login", async () => {
		expect(await iosSaveChannel(fakeBridge().bridge)).toBeNull();
		expect(await iosSaveChannel(fakeBridge({ save: { domain: "github.com", username: "alex", password: "" } }).bridge)).toBeNull();
	});

	test("has no passkey request when iOS asked for a login", async () => {
		expect(await iosPasskeyChannel(fakeBridge().bridge)).toBeNull();
	});

	test("has no request when iOS named no website", async () => {
		const platform = await iosAutofillPlatform(fakeBridge({ domain: null }).bridge);
		expect(await platform.autofill!.request()).toBeNull();
	});
});

describe("the shared store of the iOS app", () => {
	function native() {
		const values = new Map<string, string>();
		return {
			values,
			get: async (key: string) => values.get(key) ?? null,
			set: async (key: string, value: string) => void values.set(key, value),
			remove: async (key: string) => void values.delete(key),
		};
	}

	function webStorage(entries: Record<string, string>): Storage {
		const map = new Map(Object.entries(entries));
		return {
			get length() {
				return map.size;
			},
			key: (index: number) => [...map.keys()][index] ?? null,
			getItem: (key: string) => map.get(key) ?? null,
			setItem: (key: string, value: string) => void map.set(key, value),
			removeItem: (key: string) => void map.delete(key),
			clear: () => map.clear(),
		};
	}

	test("takes over what the app kept in the web view once", async () => {
		const shared = native();
		const local = webStorage({ "passky:settings": '{"theme":"dark"}', "other:thing": "x" });
		await sharedStore(shared, local);
		expect(shared.values.get("settings")).toBe('{"theme":"dark"}');
		expect(shared.values.has("other:thing")).toBe(false);
		expect(shared.values.has("thing")).toBe(false);

		local.setItem("passky:settings", '{"theme":"light"}');
		await sharedStore(shared, local);
		expect(shared.values.get("settings")).toBe('{"theme":"dark"}');
	});

	test("keeps a newer value the extension already saved", async () => {
		const shared = native();
		shared.values.set("settings", "newer");
		await sharedStore(shared, webStorage({ "passky:settings": "older" }));
		expect(shared.values.get("settings")).toBe("newer");
	});
});
