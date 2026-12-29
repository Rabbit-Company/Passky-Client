import { fillCardFields } from "./fill-card.ts";
import { fillIdentityFields, type IdentityFillOutcome } from "./fill-identity.ts";
import { fillSshPublicKey, type SshPublicKeyFillOutcome } from "./fill-ssh.ts";
import { fillCredentials, type FillOutcome } from "./fill.ts";
import { readSettings } from "../core/settings.ts";
import { ERRORS_KEY, extensionApi, LOCK_ALARM, SESSION_KEY, type ExtensionApi } from "./extension-api.ts";
import { readBrowserHelp, setBrowserHelp } from "../extension/browser-help.ts";
import { backgroundClipboard } from "../extension/clipboard-clear.ts";
import { enableSiteFeature } from "../extension/site-access.ts";
import { clearLoginSecrets } from "../extension/login-broker.ts";
import { PASSKEY_ORIGINS, PASSKEY_SCRIPTS, PASSKEY_SITES_KEY, POPUP_PORT, type PasskeyRequest } from "../extension/passkey-messages.ts";
import { SSO_IGNORED_KEY, SSO_SCRIPT, SSO_THEME_KEY } from "../extension/sso-capture.ts";
import { browserVaults } from "./browser-vault-files.ts";
import { pickVaultFile } from "./pick-vault-file.ts";
import type { PasskeyProvider, Platform, SsoDetection, WaitingPasskey } from "./platform.ts";
import { localStore, type KeyValueStore } from "./storage.ts";
import { webPlatform } from "./web.ts";
import { breachLookup } from "../core/breach.ts";

export type ExtensionView = "popup" | "tab" | "passkey" | "create";

async function waitingPasskey(api: ExtensionApi): Promise<WaitingPasskey | null> {
	const [tab] = await api.tabs.query({ active: true, currentWindow: true });
	if (tab?.id === undefined) return null;

	const port = api.runtime.connect({ name: POPUP_PORT });
	const found = await new Promise<{
		id: string;
		request: PasskeyRequest;
		origin: string;
	} | null>((resolve) => {
		port.onMessage.addListener((message) => {
			const { type, waiting } = (message ?? {}) as {
				type?: string;
				waiting?: {
					id: string;
					request: PasskeyRequest;
					origin: string;
				} | null;
			};
			if (type === "waiting") resolve(waiting ?? null);
		});
		port.onDisconnect.addListener(() => resolve(null));
		setTimeout(() => resolve(null), 2_000);
		port.postMessage({ type: "waiting", tabId: tab.id });
	});

	if (!found || found.request.kind !== "get") {
		port.disconnect();
		return null;
	}
	const request = found.request;
	return {
		origin: found.origin,
		request,
		answer(answer) {
			port.postMessage({ type: "answer", id: found.id, answer });
			setTimeout(() => window.close(), 50);
		},
	};
}

/**
 * Asks the browser to let the extension reach a storage, which it may without any rule at the bucket once the
 * person allows the address. The browser answers at once when it is allowed already. Nothing is awaited before
 * the question, because Firefox only takes it while the click is still being handled.
 */
export function allowStorage(api: ExtensionApi, endpoint: string): Promise<boolean> {
	let url: URL;
	try {
		url = new URL(endpoint);
	} catch {
		return Promise.resolve(false);
	}
	// The extension may only ask for the addresses its manifest names: encrypted ones, and localhost. A storage on
	// another address of this computer has to let the extension in by itself.
	if (url.protocol !== "https:" && url.hostname !== "localhost") return Promise.resolve(true);
	const origin = `${url.protocol}//${url.hostname}/*`;
	return api.permissions
		.request({ origins: [origin] })
		.then(async (allowed) => {
			if (allowed) await rememberStorage(api, origin).catch(() => undefined);
			return allowed;
		})
		.catch(() => false);
}

/** The addresses of storages the person allowed, the newest last. */
const STORAGE_ORIGINS_KEY = "storageOrigins";
/** More than anyone syncs with. An address that falls out is asked for again when it is needed. */
const MAX_STORAGE_ORIGINS = 8;

async function storageOrigins(api: ExtensionApi): Promise<string[]> {
	const stored = (await api.storage.local.get(STORAGE_ORIGINS_KEY))[STORAGE_ORIGINS_KEY];
	return Array.isArray(stored) ? stored.filter((origin): origin is string => typeof origin === "string") : [];
}

async function rememberStorage(api: ExtensionApi, origin: string): Promise<void> {
	const origins = [...(await storageOrigins(api)).filter((known) => known !== origin), origin].slice(-MAX_STORAGE_ORIGINS);
	await api.storage.local.set({ [STORAGE_ORIGINS_KEY]: origins });
}

/**
 * Turning off a feature that reads websites takes back the permission for every encrypted address, and a browser
 * may count the address of a storage among them. Then the sync of a local vault would stop without a word. So the
 * addresses of the storages are asked for again right away. A browser that does not take the question at this
 * point, as Firefox may, is asked the next time the person syncs from the settings.
 */
export async function keepStorageAccess(api: ExtensionApi): Promise<void> {
	const missing: string[] = [];
	for (const origin of await storageOrigins(api)) if (!(await api.permissions.contains({ origins: [origin] }))) missing.push(origin);
	if (missing.length > 0) await api.permissions.request({ origins: missing }).catch(() => false);
}

/** Takes back the permission to read websites, and keeps the one for the storages of local vaults. */
async function removeSiteAccess(api: ExtensionApi): Promise<void> {
	await api.permissions.remove({ origins: PASSKEY_ORIGINS });
	await keepStorageAccess(api).catch(() => undefined);
}

function passkeyProvider(api: ExtensionApi): PasskeyProvider {
	const registered = async () =>
		(
			await api.scripting.getRegisteredContentScripts({
				ids: [...PASSKEY_SCRIPTS],
			})
		).length === PASSKEY_SCRIPTS.length;

	return {
		enabled: async () => (await api.permissions.contains({ origins: PASSKEY_ORIGINS })) && (await registered()),
		enable: () => enableSiteFeature(api, "passkeys"),
		async disable() {
			await api.scripting.unregisterContentScripts({ ids: [...PASSKEY_SCRIPTS] }).catch(() => undefined);
			if ((await api.scripting.getRegisteredContentScripts({ ids: [SSO_SCRIPT] })).length === 0) await removeSiteAccess(api);
		},
		remember: (sites) => api.storage.session.set({ [PASSKEY_SITES_KEY]: sites }),
	};
}

function ssoDetection(api: ExtensionApi): SsoDetection {
	return {
		actions: () => readBrowserHelp(api),
		setAction: (action, on) => setBrowserHelp(api, action, on),
		async ignoredSites() {
			const stored = (await api.storage.local.get(SSO_IGNORED_KEY))[SSO_IGNORED_KEY];
			return Array.isArray(stored) ? stored.filter((site): site is string => typeof site === "string") : [];
		},
		async forgetSite(site) {
			const sites = await this.ignoredSites();
			await api.storage.local.set({ [SSO_IGNORED_KEY]: sites.filter((value) => value !== site) });
		},
		enabled: async () =>
			(await api.permissions.contains({ origins: PASSKEY_ORIGINS })) && (await api.scripting.getRegisteredContentScripts({ ids: [SSO_SCRIPT] })).length > 0,
		enable: () => enableSiteFeature(api, "sso"),
		async disable() {
			await api.scripting.unregisterContentScripts({ ids: [SSO_SCRIPT] }).catch(() => undefined);
			if ((await api.scripting.getRegisteredContentScripts({ ids: [...PASSKEY_SCRIPTS] })).length === 0) await removeSiteAccess(api);
		},
	};
}

function extensionStore(api: ExtensionApi): KeyValueStore {
	const store = localStore();
	const syncTheme = async (value: string | null) => {
		await api.storage.local.set({ [SSO_THEME_KEY]: readSettings(value).theme }).catch(() => undefined);
	};
	return {
		get: async (key) => {
			const value = await store.get(key);
			if (key === "settings") await syncTheme(value);
			return value;
		},
		set: async (key, value) => {
			await store.set(key, value);
			if (key === "settings") await syncTheme(value);
		},
		remove: async (key) => {
			await store.remove(key);
			if (key === "settings") await syncTheme(null);
		},
	};
}

export function extensionPlatform(api: ExtensionApi = extensionApi(), view: ExtensionView = "popup"): Platform {
	const web = webPlatform();

	return {
		name: "extension",
		store: extensionStore(api),
		copy: web.copy,
		clearClipboard: web.clearClipboard,
		// Safari can not read the clipboard from an extension, so it can not check what to clear once the popup closed.
		backgroundClipboard: process.env.PASSKY_TARGET === "safari" ? null : backgroundClipboard(api),
		openUrl: async (url) => void (await api.tabs.create({ url })),
		saveFile: web.saveFile,
		securityKeys: null,
		sshAgent: null,
		biometrics: null,
		compactOnly: view !== "tab",
		passkeyProvider: passkeyProvider(api),
		credentialIdentities: null,
		passkeySignals: null,
		breachLookup,
		ssoDetection: ssoDetection(api),
		waitingPasskey: view === "popup" ? () => waitingPasskey(api) : null,
		updater: null,
		premiumSales: process.env.PASSKY_TARGET !== "safari",
		errorStore: {
			read: async () => (await api.storage.session.get(ERRORS_KEY))[ERRORS_KEY],
			write: (entries) => api.storage.session.set({ [ERRORS_KEY]: entries }),
		},
		setWindowTheme: null,
		backButton: null,
		autofill: null,
		passkeyRequest: null,
		windowControls: null,
		openInTab:
			view === "popup"
				? async (section) => {
						await api.tabs.create({
							url: api.runtime.getURL(`index.html?view=tab${section === "transfer" ? "&section=transfer" : ""}`),
						});
						window.close();
					}
				: null,
		// The windows of the extension and its background read the same copies (src/extension/fresh-vault.ts).
		vaults: browserVaults({ pick: pickVaultFile, persist: () => void navigator.storage?.persist?.().catch(() => undefined) }),
		storageSend: null,
		vaultFolders: null,
		allowStorage: (endpoint) => allowStorage(api, endpoint),
		session: {
			async load() {
				const stored = (await api.storage.session.get(SESSION_KEY))[SESSION_KEY] as { snapshot?: unknown; lockAt?: unknown } | undefined;
				if (!stored || typeof stored.lockAt !== "number" || !stored.snapshot) return null;
				return { snapshot: stored.snapshot, lockAt: stored.lockAt };
			},
			async save(snapshot, lockAt) {
				await api.storage.session.set({ [SESSION_KEY]: { snapshot, lockAt } });
				const state = snapshot as { kind?: string; session?: { keys?: unknown }; keys?: unknown } | null;
				if ((state?.kind === "rest" && state.session?.keys === null) || ((state?.kind === "legacy" || state?.kind === "local") && state.keys === null))
					await clearLoginSecrets(api);
				await api.alarms.create(LOCK_ALARM, { when: lockAt });
			},
			async clear() {
				await api.storage.session.remove(SESSION_KEY);
				await clearLoginSecrets(api);
				await api.alarms.clear(LOCK_ALARM);
			},
		},
		async currentTab() {
			if (view !== "popup") return null;
			const [tab] = await api.tabs.query({ active: true, currentWindow: true });
			if (!tab?.id || !tab.url) return null;
			const tabId = tab.id;

			return {
				url: tab.url,
				async hasCardFields() {
					const [result] = await api.scripting.executeScript({
						target: { tabId },
						func: fillCardFields as never,
						args: [null, ""],
					});
					return result?.result === "has-fields";
				},
				async fillCard(card, expectedHost) {
					const [result] = await api.scripting.executeScript({
						target: { tabId },
						func: fillCardFields as never,
						args: [card, expectedHost],
					});
					const outcome = result?.result;
					return outcome === "filled" || outcome === "wrong-page" ? outcome : "no-fields";
				},
				async hasIdentityFields() {
					const [result] = await api.scripting.executeScript({
						target: { tabId },
						func: fillIdentityFields as never,
						args: ["check", ""],
					});
					return result?.result === "has-fields";
				},
				async fillIdentity(identity, expectedHost) {
					const [result] = await api.scripting.executeScript({
						target: { tabId },
						func: fillIdentityFields as never,
						args: [identity, expectedHost],
					});
					return (result?.result as IdentityFillOutcome | undefined) ?? "no-fields";
				},
				async hasSshPublicKeyField() {
					const [result] = await api.scripting.executeScript({
						target: { tabId },
						func: fillSshPublicKey as never,
						args: [null, ""],
					});
					return result?.result === "has-fields";
				},
				async fillSshPublicKey(publicKey, expectedHost) {
					const [result] = await api.scripting.executeScript({
						target: { tabId },
						func: fillSshPublicKey as never,
						args: [publicKey, expectedHost],
					});
					return (result?.result as SshPublicKeyFillOutcome | undefined) ?? "no-fields";
				},
				async fill(username, password, expectedHost, code = "", email = "") {
					const [result] = await api.scripting.executeScript({
						target: { tabId },
						func: fillCredentials as never,
						args: [username, password, expectedHost, code, email],
					});
					return (result?.result as FillOutcome | undefined) ?? "no-fields";
				},
			};
		},
	};
}
