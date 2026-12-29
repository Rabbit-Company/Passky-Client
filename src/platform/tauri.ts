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
	type CredentialIdentities,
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
import { pickVaultFile } from "./pick-vault-file.ts";
import { localStore, sharedStore, takeFrom, type KeyValueStore } from "./storage.ts";
import { storageSender, type StorageAnswer } from "./storage-send.ts";
import { FolderError, type VaultFolders } from "../core/vault-storage.ts";
import { S3Error } from "../vault-sync/index.ts";
import { SIGNAL_QUEUE_KEY } from "../core/passkey-signals.ts";
import { VaultFilesError, storeInbox, type StoredVaultFile, type VaultFiles, type VaultFilesReason } from "../core/vault-files.ts";
import { breachLookup } from "../core/breach.ts";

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

/** The logins and passkeys iOS suggests for Passky above the keyboard and when a website asks for a passkey. */
function credentialIdentities(): CredentialIdentities {
	return {
		replace: (identities) => invoke("ios_credential_identities", { json: JSON.stringify(identities) }),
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

const vaultFileReasons: readonly VaultFilesReason[] = ["exists", "changed", "missing", "invalid-name", "too-large"];

type FolderCopy = { state: "missing" } | { state: "unchanged" } | { state: "copy"; text: string; tag: string };

/**
 * The folders a vault can sync through (src-tauri/src/vault_folders.rs). The app only takes a path that the person
 * picked in a file dialog, so nothing here can name a file of its own accord.
 */
function vaultFolders(): VaultFolders {
	const call = <T>(command: string, args: Record<string, unknown>): Promise<T> =>
		invoke<T>(command, args).catch((caught: unknown) => {
			const code = typeof caught === "string" ? caught : String(caught);
			// The sync starts over with the copy that is there now.
			if (code === "changed") throw new S3Error("changed");
			if (code === "too-large") throw new S3Error("too-large");
			if (code === "forbidden" || code === "unavailable") throw new S3Error("invalid-settings");
			throw new FolderError(code);
		});

	return {
		choose: (vault) => call<string | null>("vault_folder_choose", { name: vault }),
		open: (path) => ({
			async read(known) {
				const found = await call<FolderCopy>("vault_folder_read", { path, known: known ?? null });
				return found.state === "missing" ? null : found.state === "unchanged" ? "unchanged" : { text: found.text, tag: found.tag };
			},
			write: (text, replaces) => call<string>("vault_folder_write", { path, text, replaces }),
			remove: () => call<void>("vault_folder_remove", { path }),
			// Nothing to try out: a write that names the copy it replaces is what the app does itself.
			check: async () => void (await call<FolderCopy>("vault_folder_read", { path, known: null })),
		}),
	};
}

/**
 * The local vaults, which the app keeps as files in its own folder (src-tauri/src/vault_files.rs). `shared` is the
 * store the iOS app shares with AutoFill, which runs outside the app there.
 */
function vaultFiles(shared: KeyValueStore | null): VaultFiles {
	const call = <T>(command: string, args: Record<string, unknown> = {}): Promise<T> =>
		invoke<T>(command, args).catch((reason) => {
			const known = vaultFileReasons.find((candidate) => candidate === reason);
			return Promise.reject(known ? new VaultFilesError(known) : new VaultFilesError("failed", String(reason)));
		});

	return {
		...(shared ? { inbox: storeInbox(shared) } : {}),
		list: () => call<string[]>("vault_list"),
		read: (name) => call<StoredVaultFile | null>("vault_read", { name }),
		write: (name, text, replaces, options) => call<string>("vault_write", { name, text, replaces, forgetBackups: options?.forgetBackups === true }),
		backups: (name) => call<number[]>("vault_backups", { name }),
		readBackup: (name, time) => call<string | null>("vault_backup_read", { name, time }),
		readSync: (name) => call<string | null>("vault_sync_read", { name }),
		writeSync: (name, text) => call<void>("vault_sync_write", { name, text }),
		remove: (name) => call<void>("vault_remove", { name }),
		choose: shared
			? pickVaultFile
			: async () => {
					const chosen = await call<{ name: string; text: string; path: string | null } | null>("vault_choose");
					return chosen && { name: chosen.name, text: chosen.text, ...(chosen.path ? { path: chosen.path } : {}) };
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
	const appStore = await invoke<boolean>("app_store").catch(() => false);
	const biometricStatus = await invoke<BiometricStatus>("biometric_status").catch(() => null);
	const biometricsAvailable = biometricStatus?.available === true;
	const android = isAndroid();
	// Only the iOS app has this command, so it also tells whether Passky runs on iOS.
	const ios = await invoke("ios_setup").then(
		() => true,
		() => false,
	);
	const updatesAvailable = !android && !ios && (await invoke<boolean>("update_supported").catch(() => false));
	const agentAvailable = await invoke<SshAgentStatus>("ssh_agent_status").then(
		(status) => status.available,
		() => false,
	);

	const store = ios
		? await sharedStore({
				get: (key) => invoke<string | null>("ios_store_get", { key }),
				set: (key, value) => invoke("ios_store_set", { key, value }),
				remove: (key) => invoke("ios_store_remove", { key }),
			})
		: localStore();

	return {
		name: "app",
		store,
		// Whole seconds, as the system takes them.
		copy: (text, clearAfterSeconds) =>
			invoke("clipboard_write", { text, clearAfter: clearAfterSeconds === undefined ? null : Math.max(1, Math.ceil(clearAfterSeconds)) }),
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
		// On the computers and on iOS. Android follows.
		vaults: android ? null : vaultFiles(ios ? store : null),
		storageSend: android ? null : storageSender((request) => invoke<StorageAnswer>("storage_request", { ...request })),
		vaultFolders: !android && !ios && (await invoke<boolean>("vault_folder_available").catch(() => false)) ? vaultFolders() : null,
		allowStorage: null,
		biometrics: biometricStatus && biometricsAvailable ? biometrics(biometricStatus.method) : null,
		compactOnly: false,
		openInTab: null,
		setWindowTheme: android ? androidBars : ios ? (theme) => invoke("ios_theme", { theme }) : (theme) => getCurrentWindow().setTheme(theme),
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
		credentialIdentities: ios ? credentialIdentities() : null,
		passkeySignals: ios ? () => takeFrom(store, SIGNAL_QUEUE_KEY) : null,
		breachLookup,
		ssoDetection: null,
		waitingPasskey: null,
		backgroundClipboard: null,
		updater: updatesAvailable ? updater() : null,
		errorStore: null,
		premiumSales: !appStore,
		sshAgent: agentAvailable ? sshAgent() : null,
		currentTab: async () => null,
		securityKeys: keysAvailable ? promptedSecurityKeys(nativeSecurityKeys(invoke, () => new Channel())) : null,
	};
}
