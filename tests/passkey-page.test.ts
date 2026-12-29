import { beforeEach, describe, expect, test } from "bun:test";
import { WebAuthn } from "@rabbit-company/webauthn";

import { createPasskey, signPasskey, type StoredPasskey } from "../src/core/passkey.ts";
import { installPasskeyBridge } from "../src/extension/passkey-bridge.ts";
import { REQUEST_PORT, type PasskeyAnswer, type PasskeyRequest } from "../src/extension/passkey-messages.ts";
import { encode, installPasskeyHook } from "../src/extension/passkey-page.ts";
import { fakeExtension } from "./support/extension.ts";

const origin = location.origin;
const rpId = location.hostname;
const site = new WebAuthn({ rpId, rpName: "Example", origins: [origin] });

let respond: (request: PasskeyRequest) => Promise<PasskeyAnswer>;
let seen: PasskeyRequest[];
let native: { kind: string; options: unknown }[];

window.postMessage = ((data: unknown) => {
	queueMicrotask(() =>
		window.dispatchEvent(
			new MessageEvent("message", {
				data,
				origin: location.origin,
				source: window,
			}),
		),
	);
}) as typeof window.postMessage;

const bridgeListeners: [string, EventListener][] = [];

function installFresh(): void {
	seen = [];
	native = [];
	const credentials = {
		create: async (options: unknown) => (native.push({ kind: "create", options }), null),
		get: async (options: unknown) => (native.push({ kind: "get", options }), null),
	};
	Object.defineProperty(navigator, "credentials", {
		value: credentials,
		configurable: true,
	});

	const fake = fakeExtension();
	fake.api.runtime.onConnect.addListener((port) => {
		if (port.name !== REQUEST_PORT) return;
		port.onMessage.addListener(async (message) => {
			const { request } = message as { request: PasskeyRequest };
			seen.push(request);
			port.postMessage(await respond(request));
		});
	});
	// The bridge of an earlier test would answer as well, so it goes first.
	for (const [type, listener] of bridgeListeners.splice(0)) window.removeEventListener(type, listener);
	const add = window.addEventListener;
	window.addEventListener = ((type: string, listener: EventListener, options?: AddEventListenerOptions) => {
		bridgeListeners.push([type, listener]);
		add.call(window, type, listener, options);
	}) as typeof window.addEventListener;
	try {
		installPasskeyBridge(fake.api);
	} finally {
		window.addEventListener = add;
	}
	installPasskeyHook();
}

const bytes = (text: string) => new TextEncoder().encode(text);

beforeEach(() => {
	installFresh();
});

describe("the page passkey hook", () => {
	test("creates a passkey through Passky that the site accepts", async () => {
		let stored: StoredPasskey | null = null;
		respond = async (request) => {
			if (request.kind !== "create") throw new Error("unexpected");
			const created = await createPasskey(request.options, origin);
			stored = created.passkey;
			return { status: "ok", response: created.response };
		};

		const { options, challenge } = site.registrationOptions({
			user: { id: "YWxpY2U", name: "alice@example.com" },
		});
		const credential = (await navigator.credentials.create({
			publicKey: {
				...options,
				challenge: Uint8Array.from(atob(options.challenge.replace(/-/g, "+").replace(/_/g, "/")), (character) => character.charCodeAt(0)),
				user: { ...options.user, id: bytes("alice") },
				excludeCredentials: [],
			},
		} as CredentialCreationOptions)) as PublicKeyCredential & {
			response: AuthenticatorAttestationResponse;
		};

		expect(native).toEqual([]);
		expect(seen[0]!.kind).toBe("create");
		expect((seen[0] as Extract<PasskeyRequest, { kind: "create" }>).options.user.id).toBe(encode(bytes("alice")));
		expect(credential.rawId).toBeInstanceOf(ArrayBuffer);
		expect(credential.response.getPublicKeyAlgorithm()).toBe(-7);
		expect(credential.getClientExtensionResults()).toEqual({});

		const json = {
			id: credential.id,
			rawId: encode(credential.rawId),
			type: "public-key" as const,
			response: {
				clientDataJSON: encode(credential.response.clientDataJSON),
				attestationObject: encode(credential.response.attestationObject),
			},
		};
		const verified = await site.verifyRegistration(json, { challenge });
		expect(verified.id).toBe(stored!.credentialId);
	});

	test("signs in with the chosen passkey", async () => {
		const { passkey } = await createPasskey(
			{
				rp: { id: rpId },
				user: { id: "dXNlcg", name: "user" },
				challenge: "Y2hhbGxlbmdlLWNoYWxsZW5nZQ",
			},
			origin,
		);
		respond = async (request) =>
			request.kind === "get"
				? {
						status: "ok",
						response: await signPasskey(passkey, request.options, origin),
					}
				: { status: "fallback" };

		const credential = (await navigator.credentials.get({
			publicKey: {
				challenge: bytes("a challenge of enough length"),
				rpId,
				allowCredentials: [
					{
						type: "public-key",
						id: Uint8Array.from(
							atob(passkey.credentialId.replace(/-/g, "+").replace(/_/g, "/") + "==".slice(0, (4 - (passkey.credentialId.length % 4)) % 4)),
							(character) => character.charCodeAt(0),
						),
					},
				],
			},
		})) as PublicKeyCredential & { response: AuthenticatorAssertionResponse };

		expect(credential.id).toBe(passkey.credentialId);
		expect(credential.response.signature).toBeInstanceOf(ArrayBuffer);
		expect(encode(credential.response.userHandle!)).toBe(passkey.userHandle);
		expect((seen[0] as Extract<PasskeyRequest, { kind: "get" }>).options.allowCredentials).toEqual([{ id: passkey.credentialId }]);
	});

	test("hands the request to the browser when Passky steps aside", async () => {
		respond = async () => ({ status: "fallback" });
		const request = {
			publicKey: { challenge: bytes("a challenge of enough length"), rpId },
		};

		await navigator.credentials.get(request);
		expect(native).toEqual([{ kind: "get", options: request }]);
	});

	test("reports refusals as the browser would", async () => {
		respond = async () => ({
			status: "error",
			name: "InvalidStateError",
			message: "A passkey for this account is already saved.",
		});
		const attempt = navigator.credentials.create({
			publicKey: {
				rp: { name: "x" },
				user: { id: bytes("u"), name: "u", displayName: "u" },
				challenge: bytes("a challenge of enough length"),
				pubKeyCredParams: [{ type: "public-key", alg: -7 }],
			},
		});

		await expect(attempt).rejects.toMatchObject({ name: "InvalidStateError" });
	});

	test("lets Passky answer autofill requests and cancels the browser", async () => {
		const { passkey } = await createPasskey(
			{
				rp: { id: rpId },
				user: { id: "dXNlcg", name: "user" },
				challenge: "Y2hhbGxlbmdlLWNoYWxsZW5nZQ",
			},
			origin,
		);
		let browserSignal: AbortSignal | undefined;
		Object.defineProperty(navigator, "credentials", {
			value: {
				get: (options: CredentialRequestOptions) => ((browserSignal = options.signal), new Promise(() => undefined)),
				create: async () => null,
			},
			configurable: true,
		});
		installPasskeyHook();
		respond = async (request) =>
			request.kind === "get" && request.conditional
				? {
						status: "ok",
						response: await signPasskey(passkey, request.options, origin),
					}
				: { status: "fallback" };

		const credential = await navigator.credentials.get({
			mediation: "conditional",
			publicKey: { challenge: bytes("a challenge of enough length"), rpId },
		});
		expect(credential!.id).toBe(passkey.credentialId);
		expect(browserSignal!.aborted).toBe(true);
	});

	test("keeps the browser autofill when Passky steps aside", async () => {
		let finishBrowser: (credential: Credential) => void = () => undefined;
		Object.defineProperty(navigator, "credentials", {
			value: {
				get: () => new Promise((resolve) => (finishBrowser = resolve)),
				create: async () => null,
			},
			configurable: true,
		});
		installPasskeyHook();
		respond = async () => ({ status: "fallback" });

		const attempt = navigator.credentials.get({
			mediation: "conditional",
			publicKey: { challenge: bytes("a challenge of enough length"), rpId },
		});
		await Bun.sleep(20);
		finishBrowser({ id: "from-the-browser" } as Credential);
		expect((await attempt)!.id).toBe("from-the-browser");
	});

	test("leaves password requests and aborted requests alone", async () => {
		respond = async () => ({ status: "fallback" });
		await navigator.credentials.get({
			password: true,
		} as CredentialRequestOptions);
		expect(seen).toEqual([]);
		expect(native.map((call) => call.kind)).toEqual(["get"]);

		const controller = new AbortController();
		controller.abort();
		await expect(
			navigator.credentials.get({
				signal: controller.signal,
				publicKey: { challenge: bytes("challenge") },
			}),
		).rejects.toMatchObject({ name: "AbortError" });
	});
});

describe("the page passkey hook after a password sign-in", () => {
	test("passes the passkey a site asks for after a password sign-in to Passky, and the browser gets it when Passky steps aside", async () => {
		respond = async () => ({ status: "fallback" });
		const request = {
			mediation: "conditional",
			publicKey: {
				rp: { name: "Example" },
				user: { id: bytes("u"), name: "octocat", displayName: "Octocat" },
				challenge: bytes("a challenge of enough length"),
				pubKeyCredParams: [{ type: "public-key" as const, alg: -7 }],
			},
		} as CredentialCreationOptions;

		await navigator.credentials.create(request);
		expect(seen).toHaveLength(1);
		expect(seen[0]).toMatchObject({ kind: "create", conditional: true, options: { user: { name: "octocat" } } });
		expect(native).toEqual([{ kind: "create", options: request }]);

		seen = [];
		await navigator.credentials.create({ publicKey: (request as { publicKey: PublicKeyCredentialCreationOptions }).publicKey }).catch(() => undefined);
		expect(seen[0]).not.toHaveProperty("conditional");
	});

	test("tells sites that passkeys can be made after a password sign-in", async () => {
		const scope = window as unknown as { PublicKeyCredential?: unknown };
		const before = scope.PublicKeyCredential;
		scope.PublicKeyCredential = class {
			static getClientCapabilities = async () => ({ hybridTransport: true, conditionalCreate: false });
		};
		try {
			installFresh();
			const capabilities = await (scope.PublicKeyCredential as { getClientCapabilities(): Promise<Record<string, boolean>> }).getClientCapabilities();
			expect(capabilities).toEqual({ hybridTransport: true, conditionalCreate: true, conditionalGet: true });
		} finally {
			scope.PublicKeyCredential = before;
		}
	});

	test("shows a short notice only after Passky saved a passkey this way", async () => {
		respond = async (request) => {
			const options = (request as Extract<PasskeyRequest, { kind: "create" }>).options;
			const created = await createPasskey({ ...options, rp: { id: rpId } }, origin, [], { silent: true });
			return { status: "ok", response: created.response };
		};
		const notices = () => [...document.documentElement.children].filter((element) => element instanceof HTMLElement && element.dataset.theme);
		const ask = (mediation?: string) =>
			navigator.credentials.create({
				...(mediation ? { mediation } : {}),
				publicKey: {
					rp: { name: "Example" },
					user: { id: bytes("u"), name: "octocat", displayName: "Octocat" },
					challenge: bytes("a challenge of enough length"),
					pubKeyCredParams: [{ type: "public-key", alg: -7 }],
				},
			} as CredentialCreationOptions);

		await ask();
		await Bun.sleep(20);
		expect(notices()).toHaveLength(0);

		await ask("conditional");
		await Bun.sleep(20);
		expect(notices()).toHaveLength(1);
		notices().forEach((notice) => notice.remove());
	});
});

describe("the page passkey hook for website updates", () => {
	type Signals = {
		signalUnknownCredential(options: unknown): Promise<void>;
		signalAllAcceptedCredentials(options: unknown): Promise<void>;
		signalCurrentUserDetails(options: unknown): Promise<void>;
	};
	const scope = window as unknown as { PublicKeyCredential?: unknown };

	async function withCredential(native: Partial<Signals>, run: (target: Signals) => Promise<void>): Promise<void> {
		const before = scope.PublicKeyCredential;
		scope.PublicKeyCredential = class {};
		Object.assign(scope.PublicKeyCredential as object, native);
		try {
			installFresh();
			await run(scope.PublicKeyCredential as Signals);
		} finally {
			scope.PublicKeyCredential = before;
		}
	}

	test("passes all three updates to Passky, and adds the methods where the browser has none", async () => {
		respond = async () => ({ status: "fallback" });
		await withCredential({}, async (target) => {
			await target.signalUnknownCredential({ rpId, credentialId: "Y3JlZA" });
			await target.signalAllAcceptedCredentials({ rpId, userId: "dXNlcg", allAcceptedCredentialIds: ["Y3JlZA", "b3RoZXI"] });
			await target.signalCurrentUserDetails({ rpId, userId: "dXNlcg", name: "ana", displayName: "Ana" });
			await Bun.sleep(10);
			expect(seen as unknown[]).toEqual([
				{ kind: "signal", rpId, signal: { type: "unknown", credentialId: "Y3JlZA" } },
				{ kind: "signal", rpId, signal: { type: "accepted", userId: "dXNlcg", credentialIds: ["Y3JlZA", "b3RoZXI"] } },
				{ kind: "signal", rpId, signal: { type: "user", userId: "dXNlcg", name: "ana", displayName: "Ana" } },
			]);
		});
	});

	test("still tells the browser, and gives its answer to the website", async () => {
		respond = async () => ({ status: "fallback" });
		const browser: unknown[] = [];
		await withCredential(
			{
				signalUnknownCredential: async (options) => void browser.push(options),
				signalCurrentUserDetails: async () => {
					throw new DOMException("The relying party ID is not valid.", "SecurityError");
				},
			},
			async (target) => {
				await target.signalUnknownCredential({ rpId, credentialId: "Y3JlZA" });
				expect(browser).toEqual([{ rpId, credentialId: "Y3JlZA" }]);
				await expect(target.signalCurrentUserDetails({ rpId, userId: "dXNlcg", name: "ana", displayName: "Ana" })).rejects.toMatchObject({
					name: "SecurityError",
				});
				await Bun.sleep(10);
				expect(seen).toHaveLength(2);
			},
		);
	});

	test("refuses broken updates as browsers do, and sends nothing for them", async () => {
		respond = async () => ({ status: "fallback" });
		await withCredential({}, async (target) => {
			await expect(target.signalUnknownCredential({ rpId, credentialId: "not base64url!" })).rejects.toBeInstanceOf(TypeError);
			await expect(target.signalAllAcceptedCredentials({ rpId, userId: "dXNlcg", allAcceptedCredentialIds: "Y3JlZA" })).rejects.toBeInstanceOf(TypeError);
			await expect(target.signalCurrentUserDetails({ rpId, userId: "dXNlcg" })).rejects.toBeInstanceOf(TypeError);
			await expect(target.signalUnknownCredential(undefined)).rejects.toBeInstanceOf(TypeError);
			await Bun.sleep(10);
			expect(seen).toEqual([]);
		});
	});
});
