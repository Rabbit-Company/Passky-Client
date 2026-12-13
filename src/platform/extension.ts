import { fillCardFields } from "./fill-card.ts";
import { fillIdentityFields, type IdentityFillOutcome } from "./fill-identity.ts";
import { fillSshPublicKey, type SshPublicKeyFillOutcome } from "./fill-ssh.ts";
import { fillCredentials, type FillOutcome } from "./fill.ts";
import { readSettings } from "../core/settings.ts";
import { ERRORS_KEY, extensionApi, LOCK_ALARM, SESSION_KEY, type ExtensionApi } from "./extension-api.ts";
import { readBrowserHelp, setBrowserHelp } from "../extension/browser-help.ts";
import { backgroundClipboard } from "../extension/clipboard-clear.ts";
import { clearLoginSecrets } from "../extension/login-broker.ts";
import { PASSKEY_ORIGINS, PASSKEY_SCRIPTS, PASSKEY_SITES_KEY, POPUP_PORT, type PasskeyRequest } from "../extension/passkey-messages.ts";
import { SSO_IGNORED_KEY, SSO_SCRIPT, SSO_THEME_KEY } from "../extension/sso-capture.ts";
import type { PasskeyProvider, Platform, SsoDetection, WaitingPasskey } from "./platform.ts";
import { localStore, type KeyValueStore } from "./storage.ts";
import { webPlatform } from "./web.ts";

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

function passkeyProvider(api: ExtensionApi): PasskeyProvider {
	const scripts = [
		{ id: PASSKEY_SCRIPTS[0], js: ["passkey-page.js"], world: "MAIN" as const },
		{
			id: PASSKEY_SCRIPTS[1],
			js: ["passkey-bridge.js"],
			world: "ISOLATED" as const,
		},
	];
	const registered = async () =>
		(
			await api.scripting.getRegisteredContentScripts({
				ids: [...PASSKEY_SCRIPTS],
			})
		).length === PASSKEY_SCRIPTS.length;

	return {
		enabled: async () => (await api.permissions.contains({ origins: PASSKEY_ORIGINS })) && (await registered()),
		async enable() {
			if (!(await api.permissions.request({ origins: PASSKEY_ORIGINS }))) return false;
			await api.scripting.unregisterContentScripts({ ids: [...PASSKEY_SCRIPTS] }).catch(() => undefined);
			await api.scripting.registerContentScripts(
				scripts.map((script) => ({
					...script,
					matches: PASSKEY_ORIGINS,
					runAt: "document_start" as const,
					allFrames: false,
					persistAcrossSessions: true,
				})),
			);
			return true;
		},
		async disable() {
			await api.scripting.unregisterContentScripts({ ids: [...PASSKEY_SCRIPTS] }).catch(() => undefined);
			if ((await api.scripting.getRegisteredContentScripts({ ids: [SSO_SCRIPT] })).length === 0) await api.permissions.remove({ origins: PASSKEY_ORIGINS });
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
		async enable() {
			if (!(await api.permissions.request({ origins: PASSKEY_ORIGINS }))) return false;
			await api.scripting.unregisterContentScripts({ ids: [SSO_SCRIPT] }).catch(() => undefined);
			await api.scripting.registerContentScripts([
				{ id: SSO_SCRIPT, js: ["sso-capture.js"], matches: PASSKEY_ORIGINS, runAt: "document_start", allFrames: false, persistAcrossSessions: true },
			]);
			return true;
		},
		async disable() {
			await api.scripting.unregisterContentScripts({ ids: [SSO_SCRIPT] }).catch(() => undefined);
			if ((await api.scripting.getRegisteredContentScripts({ ids: [...PASSKEY_SCRIPTS] })).length === 0)
				await api.permissions.remove({ origins: PASSKEY_ORIGINS });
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
		backgroundClipboard: backgroundClipboard(api),
		openUrl: async (url) => void (await api.tabs.create({ url })),
		saveFile: web.saveFile,
		securityKeys: null,
		sshAgent: null,
		biometrics: null,
		compactOnly: view !== "tab",
		passkeyProvider: passkeyProvider(api),
		ssoDetection: ssoDetection(api),
		waitingPasskey: view === "popup" ? () => waitingPasskey(api) : null,
		updater: null,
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
		session: {
			async load() {
				const stored = (await api.storage.session.get(SESSION_KEY))[SESSION_KEY] as { snapshot?: unknown; lockAt?: unknown } | undefined;
				if (!stored || typeof stored.lockAt !== "number" || !stored.snapshot) return null;
				return { snapshot: stored.snapshot, lockAt: stored.lockAt };
			},
			async save(snapshot, lockAt) {
				await api.storage.session.set({ [SESSION_KEY]: { snapshot, lockAt } });
				const state = snapshot as { kind?: string; session?: { keys?: unknown }; keys?: unknown } | null;
				if ((state?.kind === "rest" && state.session?.keys === null) || (state?.kind === "legacy" && state.keys === null)) await clearLoginSecrets(api);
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
