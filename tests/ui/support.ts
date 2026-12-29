import type { Platform } from "../../src/platform/platform.ts";
import { memoryStore } from "../../src/platform/storage.ts";

export function testPlatform(overrides: Partial<Platform> = {}): Platform & {
	copied: string[];
	saved: { name: string; content: string }[];
	opened: string[];
} {
	const copied: string[] = [];
	const saved: { name: string; content: string }[] = [];
	const opened: string[] = [];

	return {
		name: "web",
		store: memoryStore(),
		copy: async (text) => void copied.push(text),
		clearClipboard: async () => void copied.push(""),
		openUrl: async (url) => void opened.push(url),
		saveFile: async (file) => void saved.push({ name: file.name, content: file.content }),
		securityKeys: null,
		session: null,
		vaults: null,
		storageSend: null,
		vaultFolders: null,
		allowStorage: null,
		currentTab: async () => null,
		sshAgent: null,
		biometrics: null,
		compactOnly: overrides.name === "extension",
		openInTab: null,
		setWindowTheme: null,
		backButton: null,
		autofill: null,
		passkeyRequest: null,
		windowControls: null,
		passkeyProvider: null,
		credentialIdentities: null,
		passkeySignals: null,
		breachLookup: null,
		ssoDetection: null,
		waitingPasskey: null,
		updater: null,
		errorStore: null,
		premiumSales: true,
		backgroundClipboard: null,
		copied,
		saved,
		opened,
		...overrides,
	};
}
