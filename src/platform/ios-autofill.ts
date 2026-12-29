import { passkeyRequestFrom } from "./android-passkeys.ts";
import { BiometricError, type BiometricStatus, type Platform } from "./platform.ts";
import type { PasskeyChannel } from "../ui/views/passkey-approval.ts";
import type { SavePasswordChannel } from "../ui/views/save-password.ts";
import type { Account } from "../core/account.ts";
import { lockedSnapshot } from "../core/snapshot-lock.ts";
import type { AccountSnapshot } from "../core/snapshot.ts";
import { t } from "../ui/i18n.ts";
import { autofillVaultFiles } from "./autofill-vault.ts";
import { takeFrom, type KeyValueStore } from "./storage.ts";
import { SIGNAL_QUEUE_KEY } from "../core/passkey-signals.ts";

/**
 * Passky inside the iOS AutoFill extension. The extension shows the same app in its own web view and answers these
 * messages in Swift (src-tauri/gen/apple/passky_AutoFill). It opens the vault the app saved for Face ID unlock in the
 * folder they share, and brings it up to date with the session the app saved. It never starts a new session: when the
 * session ended, AutoFill keeps the saved vault and the person signs in again in the app.
 */
export interface AutofillBridge {
	postMessage(message: { command: string } & Record<string, unknown>): Promise<unknown>;
}

declare global {
	interface Window {
		webkit?: { messageHandlers?: { passkyAutofill?: AutofillBridge } };
	}
}

export function iosAutofillBridge(): AutofillBridge | null {
	return globalThis.window?.webkit?.messageHandlers?.passkyAutofill ?? null;
}

function biometric<T>(bridge: AutofillBridge, command: string, args: Record<string, unknown> = {}): Promise<T> {
	return (bridge.postMessage({ command, ...args }) as Promise<T>).catch((reason: unknown) =>
		Promise.reject(new BiometricError(reason instanceof Error ? reason.message : String(reason))),
	);
}

export async function iosAutofillPlatform(bridge: AutofillBridge): Promise<Platform> {
	const { method } = await biometric<BiometricStatus>(bridge, "biometricStatus");
	const saving = await iosSaveChannel(bridge);
	globalThis.fetch = withoutSignIn(globalThis.fetch);
	let saved = "";

	const store: KeyValueStore = {
		get: async (key) => ((await bridge.postMessage({ command: "storeGet", key })) as string | null) ?? null,
		set: async (key, value) => void (await bridge.postMessage({ command: "storeSet", key, value })),
		remove: async (key) => void (await bridge.postMessage({ command: "storeRemove", key })),
	};
	// A local vault comes with the saved session, and goes back to the app through the store the two share.
	const vaults = autofillVaultFiles(store);

	return {
		name: "app",
		store,
		copy: async (text) => void (await bridge.postMessage({ command: "copy", text })),
		clearClipboard: async (expected) => void (await bridge.postMessage({ command: "clearClipboard", expected })),
		backgroundClipboard: null,
		openUrl: async () => undefined,
		saveFile: () => Promise.reject(new Error("unavailable")),
		securityKeys: null,
		vaults,
		storageSend: null,
		vaultFolders: null,
		allowStorage: null,
		// AutoFill saves the vault without its keys after it changed, so the next AutoFill starts from it. Signing out is
		// for the app, so AutoFill never clears it.
		session: {
			async load() {
				const locked = await biometric<string | null>(bridge, "biometricLoad");
				saved = locked ?? "";
				const snapshot = locked ? JSON.parse(locked) : null;
				vaults.hold(snapshot);
				return locked ? { snapshot, lockAt: 0 } : null;
			},
			async save(snapshot) {
				// The saved session of a local vault is the app's. What AutoFill changed waits in the shared store.
				if ((snapshot as AccountSnapshot).kind === "local") return;
				const locked = JSON.stringify(lockedSnapshot(snapshot as AccountSnapshot));
				if (locked === saved) return;
				await bridge.postMessage({ command: "biometricSave", locked });
				saved = locked;
			},
			clear: async () => undefined,
		},
		biometrics: {
			method,
			status: () => biometric<BiometricStatus>(bridge, "biometricStatus"),
			enable: () => Promise.reject(new BiometricError("unavailable")),
			unlock: async (_onProgress, purpose) =>
				JSON.parse(await biometric<string>(bridge, "biometricUnlock", { reason: t(purpose === "confirm" ? "touchIdConfirmReason" : "touchIdReason") })),
			renew: async () => undefined,
			cancel: () => biometric(bridge, "biometricCancel"),
			disable: async () => undefined,
		},
		currentTab: async () => null,
		sshAgent: null,
		compactOnly: false,
		openInTab: null,
		setWindowTheme: null,
		backButton: null,
		autofill: {
			request: async () => {
				const found = (await bridge.postMessage({ command: "request" })) as {
					domain?: string | null;
					label?: string | null;
					oneTimeCode?: boolean;
					recordId?: string | null;
				} | null;
				return found?.domain || found?.label
					? {
							package: null,
							label: found.label ?? null,
							domain: found.domain ?? null,
							oneTimeCode: found.oneTimeCode === true,
							entryId: typeof found.recordId === "string" ? found.recordId : null,
						}
					: null;
			},
			fill: async (username, password) => void (await bridge.postMessage({ command: "fill", username, password })),
			fillCode: async (code) => void (await bridge.postMessage({ command: "fillCode", code })),
			savePassword: async () => saving,
			keepsSession: true,
			enabled: async () => true,
			setup: async () => undefined,
		},
		passkeyRequest: () => iosPasskeyChannel(bridge),
		windowControls: null,
		passkeyProvider: null,
		passkeySignals: () => takeFrom(store, SIGNAL_QUEUE_KEY),
		// The vault opens here only to fill a login.
		breachLookup: null,
		credentialIdentities: {
			replace: async (identities) => void (await bridge.postMessage({ command: "credentialIdentities", json: JSON.stringify(identities) })),
		},
		ssoDetection: null,
		waitingPasskey: null,
		updater: null,
		errorStore: null,
		premiumSales: false,
	};
}

interface IosPasskeyRequest {
	kind?: "get" | "create";
	rpId?: string;
	clientDataHash?: string;
	allowCredentials?: string[];
	userName?: string;
	userHandle?: string;
	algorithms?: number[];
	excludeCredentials?: string[];
}

function requestJson(found: IosPasskeyRequest): string {
	const descriptors = (ids: string[] | undefined) => (ids ?? []).map((id) => ({ id, type: "public-key" }));
	return JSON.stringify(
		found.kind === "create"
			? {
					rp: { id: found.rpId, name: found.rpId },
					user: { id: found.userHandle, name: found.userName, displayName: found.userName },
					challenge: found.clientDataHash,
					pubKeyCredParams: (found.algorithms ?? []).map((alg) => ({ type: "public-key", alg })),
					excludeCredentials: descriptors(found.excludeCredentials),
				}
			: { rpId: found.rpId, challenge: found.clientDataHash, allowCredentials: descriptors(found.allowCredentials) },
	);
}

/**
 * A passkey sign-in or a new passkey that iOS asked AutoFill for. iOS gives the hash of the client data and not the
 * challenge, so the hash stands in for the challenge, which signing never reads when it has the hash.
 */
export async function iosPasskeyChannel(bridge: AutofillBridge): Promise<PasskeyChannel | null> {
	const found = (await bridge.postMessage({ command: "passkeyRequest" }).catch(() => null)) as IosPasskeyRequest | null;
	if ((found?.kind !== "get" && found?.kind !== "create") || !found.rpId || !found.clientDataHash) return null;

	const request = passkeyRequestFrom(found.kind, requestJson(found));
	if (!request) {
		await bridge.postMessage({ command: "passkeyCancel" }).catch(() => undefined);
		return null;
	}

	return {
		load: async () => ({ request, origin: `https://${found.rpId}`, rpId: found.rpId, clientDataHash: found.clientDataHash }),
		answer(answer) {
			if (answer.status === "ok") void bridge.postMessage({ command: "passkeyFinish", json: JSON.stringify(answer.response) });
			else void bridge.postMessage({ command: "passkeyCancel" });
		},
		saved: (account) => keepVault(bridge, account),
	};
}

/**
 * Refuses the requests that start a new session, of the current and of the legacy API. A new session would replace
 * the one the app uses, and could ask for a second factor in the middle of filling a form.
 */
export function withoutSignIn(fetcher: typeof fetch): typeof fetch {
	const guarded = (input: RequestInfo | URL, init?: RequestInit) => {
		const request = input instanceof Request ? input : null;
		const url = new URL(request?.url ?? String(input), globalThis.location?.href ?? "http://localhost/");
		const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
		const signsIn = (method === "POST" && /\/api\/v1\/sessions\/?$/.test(url.pathname)) || url.searchParams.get("action") === "getToken";
		return signsIn ? Promise.reject(new TypeError("AutoFill does not sign in")) : fetcher(input, init);
	};
	return Object.assign(guarded, { preconnect: fetcher.preconnect?.bind(fetcher) ?? (() => undefined) });
}

/** The next AutoFill reads the vault the app saved, so what AutoFill added goes in there too. */
async function keepVault(bridge: AutofillBridge, account: Account): Promise<void> {
	// A local vault saved itself to where the app takes it in.
	if (account.local) return;
	await bridge.postMessage({ command: "biometricSave", locked: JSON.stringify(lockedSnapshot(account.snapshot() as AccountSnapshot)) });
}

/** A login iOS offers to keep in Passky (iOS 26.2 and later). */
export async function iosSaveChannel(bridge: AutofillBridge): Promise<SavePasswordChannel | null> {
	const found = (await bridge.postMessage({ command: "saveRequest" }).catch(() => null)) as {
		domain?: string;
		username?: string;
		password?: string;
	} | null;
	if (!found?.domain || typeof found.username !== "string" || !found.password) return null;

	return {
		request: { domain: found.domain, username: found.username, password: found.password },
		saved: (account) => keepVault(bridge, account),
		done: () => void bridge.postMessage({ command: "saveDone" }),
		cancel: () => void bridge.postMessage({ command: "cancel" }),
	};
}
