import { authenticate, isSupported, register } from "@rabbit-company/webauthn/browser";

import { h } from "../ui/dom.ts";
import { browserVaults } from "./browser-vault-files.ts";
import { pickVaultFile } from "./pick-vault-file.ts";
import type { Platform } from "./platform.ts";
import { localStore } from "./storage.ts";
import { clearText, copyText } from "./web-clipboard.ts";
import { breachLookup } from "../core/breach.ts";

export function webPlatform(): Platform {
	return {
		name: "web",
		store: localStore(),
		copy: (text) => copyText(text),
		clearClipboard: (expected) => clearText(expected),
		async openUrl(url) {
			window.open(url, "_blank", "noopener,noreferrer");
		},
		async saveFile(file) {
			const url = URL.createObjectURL(new Blob([file.content], { type: file.type }));
			const link = h("a", { href: url, download: file.name, hidden: true });
			document.body.append(link);
			link.click();
			link.remove();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
		},
		session: null,
		// A page reaches a storage with its own `fetch`, so the bucket has to let this website in (CORS).
		vaults: browserVaults({ pick: pickVaultFile, persist: () => void navigator.storage?.persist?.().catch(() => undefined) }),
		storageSend: null,
		vaultFolders: null,
		allowStorage: null,
		currentTab: async () => null,
		sshAgent: null,
		biometrics: null,
		compactOnly: false,
		openInTab: null,
		setWindowTheme: null,
		backButton: null,
		autofill: null,
		passkeyRequest: null,
		windowControls: null,
		passkeyProvider: null,
		credentialIdentities: null,
		passkeySignals: null,
		breachLookup,
		ssoDetection: null,
		waitingPasskey: null,
		updater: null,
		errorStore: null,
		premiumSales: true,
		backgroundClipboard: null,
		securityKeys: isSupported()
			? {
					register: (options) => register(options),
					authenticate: (options) => authenticate(options),
				}
			: null,
	};
}
