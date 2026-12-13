import { onBackButtonPress } from "@tauri-apps/api/app";
import { Channel, invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { androidPasskeyChannel, type AndroidPasskeyRequest } from "./android-passkeys.ts";
import { lockedSnapshot, snapshotKeys } from "../core/snapshot-lock.ts";
import type { AccountSnapshot } from "../core/snapshot.ts";
import { promptedSecurityKeys } from "../ui/components/security-key-prompt.ts";
import { t } from "../ui/i18n.ts";
import { nativeSecurityKeys } from "./native-keys.ts";
import {
	type AppUpdate,
	BiometricError,
	type BiometricMethod,
	type BiometricProgress,
	type BiometricStatus,
	type Biometrics,
	type Platform,
	type SessionStore,
	type SshAgent,
	type SshAgentPrompt,
	type SshAgentStatus,
	type UpdateProgress,
	type Updater,
	type WindowControls,
} from "./platform.ts";
import { loopbackOnly } from "./loopback.ts";
import { localStore } from "./storage.ts";

export function isTauri(): boolean {
	return "__TAURI_INTERNALS__" in globalThis;
}

function sshAgent(): SshAgent {
	return {
		status: () => invoke<SshAgentStatus>("ssh_agent_status"),
		setKeys: (keys) => invoke<number[]>("ssh_agent_set_keys", { keys }),
		attach: async (onPrompt) => {
			const prompts = new Channel<SshAgentPrompt>();
			prompts.onmessage = onPrompt;
			await invoke("ssh_agent_attach", { prompts });
		},
		answer: async (id, allow, remember) => void (await invoke("ssh_agent_answer", { id, allow, remember })),
		setup: (enable) => invoke<SshAgentStatus>("ssh_agent_setup", { enable }),
	};
}

function updater(): Updater {
	return {
		check: () => invoke<AppUpdate | null>("update_check"),
		async install(onProgress) {
			const progress = new Channel<UpdateProgress>();
			progress.onmessage = onProgress;
			await invoke("update_install", { progress });
		},
	};
}

function windowControls(): WindowControls {
	const window = getCurrentWindow();
	return {
		minimize: () => window.minimize(),
		toggleMaximize: () => window.toggleMaximize(),
		close: () => window.close(),
		isMaximized: () => window.isMaximized(),
	};
}

function biometric<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
	return invoke<T>(command, args).catch((reason) => Promise.reject(new BiometricError(String(reason))));
}

function progressChannel(onProgress: (progress: BiometricProgress) => void): Channel<BiometricProgress> {
	const channel = new Channel<BiometricProgress>();
	channel.onmessage = onProgress;
	return channel;
}

function encodedKeys(snapshot: unknown): string | null {
	const keys = snapshotKeys(snapshot as AccountSnapshot);
	return keys ? JSON.stringify(keys) : null;
}

function biometrics(method: BiometricMethod): Biometrics {
	return {
		method,
		status: () => biometric<BiometricStatus>("biometric_status"),
		async enable(snapshot, onProgress) {
			const keys = encodedKeys(snapshot);
			if (!keys) throw new BiometricError("locked");
			await biometric("biometric_enable", {
				locked: JSON.stringify(lockedSnapshot(snapshot as AccountSnapshot)),
				keys,
				progress: progressChannel(onProgress),
				reason: t("touchIdReason"),
			});
		},
		unlock: async (onProgress, purpose) =>
			JSON.parse(
				await biometric<string>("biometric_unlock", {
					progress: progressChannel(onProgress),
					reason: t(purpose === "confirm" ? "touchIdConfirmReason" : "touchIdReason"),
					title: purpose === "confirm" ? t("confirmIdentity") : null,
				}),
			),
		async renew(snapshot) {
			const keys = encodedKeys(snapshot);
			if (keys) await biometric("biometric_renew", { keys });
		},
		cancel: () => biometric("biometric_cancel"),
		disable: () => biometric("biometric_disable"),
	};
}

function biometricSession(): SessionStore {
	let saved = "";

	return {
		async load() {
			const locked = await biometric<string | null>("biometric_load");
			return locked ? { snapshot: JSON.parse(locked), lockAt: 0 } : null;
		},
		async save(snapshot) {
			const locked = JSON.stringify(lockedSnapshot(snapshot as AccountSnapshot));
			const keys = encodedKeys(snapshot);
			if (locked + keys === saved) return;

			await biometric("biometric_save", { locked, keys });
			saved = locked + keys;
		},
		async clear() {
			saved = "";
			await biometric("biometric_disable");
		},
	};
}

export function isAndroid(): boolean {
	return /Android/i.test(navigator.userAgent);
}

function hexColor(css: string): string {
	const [red = 0, green = 0, blue = 0] = (css.match(/\d+/g) ?? []).map(Number);
	return `#${[red, green, blue].map((part) => part.toString(16).padStart(2, "0")).join("")}`;
}

async function androidBars(theme: "light" | "dark" | null): Promise<void> {
	await new Promise((resolve) => requestAnimationFrame(resolve));
	const dark = theme === "dark" || (theme === null && matchMedia("(prefers-color-scheme: dark)").matches);
	await invoke("android_bars", {
		dark,
		color: hexColor(getComputedStyle(document.body).backgroundColor),
	});
}

export async function tauriPlatform(): Promise<Platform> {
	if (await invoke<boolean>("loopback_only").catch(() => false)) globalThis.fetch = loopbackOnly(globalThis.fetch.bind(globalThis));
	const keysAvailable = await invoke<boolean>("security_key_available").catch(() => false);
	const customTitleBar = await invoke<boolean>("custom_title_bar").catch(() => false);
	const biometricStatus = await invoke<BiometricStatus>("biometric_status").catch(() => null);
	const biometricsAvailable = biometricStatus?.available === true;
	const android = isAndroid();
	const updatesAvailable = !android && (await invoke<boolean>("update_supported").catch(() => false));
	const agentAvailable = await invoke<SshAgentStatus>("ssh_agent_status").then(
		(status) => status.available,
		() => false,
	);

	return {
		name: "app",
		store: localStore(),
		copy: (text) => invoke("clipboard_write", { text }),
		clearClipboard: (expected) => invoke("clipboard_clear", { expected }),
		openUrl: (url) => invoke("open_url", { url }),
		saveFile: android
			? (file) =>
					invoke("android_save_file", {
						name: file.name,
						mimeType: file.type,
						content: file.content,
					})
			: (file) =>
					invoke<boolean>("save_file", {
						name: file.name,
						content: file.content,
					}).then(() => undefined),
		session: biometricsAvailable ? biometricSession() : null,
		biometrics: biometricStatus && biometricsAvailable ? biometrics(biometricStatus.method) : null,
		compactOnly: false,
		openInTab: null,
		setWindowTheme: android ? androidBars : (theme) => getCurrentWindow().setTheme(theme),
		autofill: android
			? {
					async request() {
						const found = await invoke<{
							package?: string | null;
							label?: string | null;
							domain?: string | null;
							asksEmail?: boolean;
						}>("android_autofill_request");
						return found.package || found.domain
							? { package: found.package ?? null, label: found.label ?? null, domain: found.domain ?? null, asksEmail: found.asksEmail === true }
							: null;
					},
					fill: (username, password) => invoke("android_autofill_fill", { username, password }),
					enabled: () => invoke<boolean>("android_autofill_status"),
					setup: () => invoke("android_autofill_setup"),
				}
			: null,
		passkeyRequest: android
			? () =>
					androidPasskeyChannel({
						request: () => invoke<AndroidPasskeyRequest>("android_credential_request"),
						finish: (json) => invoke("android_credential_finish", { json }),
						cancel: (name) => invoke("android_credential_cancel", { name }),
					})
			: null,
		backButton: android
			? (handler) =>
					void onBackButtonPress(() => {
						if (!handler()) void invoke("android_move_to_back");
					})
			: null,
		windowControls: customTitleBar ? windowControls() : null,
		passkeyProvider: null,
		ssoDetection: null,
		waitingPasskey: null,
		backgroundClipboard: null,
		updater: updatesAvailable ? updater() : null,
		errorStore: null,
		sshAgent: agentAvailable ? sshAgent() : null,
		currentTab: async () => null,
		securityKeys: keysAvailable ? promptedSecurityKeys(nativeSecurityKeys(invoke, () => new Channel())) : null,
	};
}
