import type { Account } from "../core/account.ts";
import type { SecretClipboard } from "../core/clipboard.ts";
import type { KdfPins } from "../core/kdf-pins.ts";
import type { VaultAnchors } from "../core/vault-anchors.ts";
import type { Settings } from "../core/settings.ts";
import type { Platform } from "../platform/platform.ts";

export type Section = "vault" | "sharing" | "generator" | "transfer" | "settings";

/** `renew` asks only for a second factor when the server session expired while the vault stayed unlocked. */
export type Screen = { name: "sign-in" } | { name: "register" } | { name: "locked" } | { name: "renew" } | { name: "main"; section: Section };

export interface Context {
	platform: Platform;
	pins: KdfPins;
	anchors: VaultAnchors;
	clipboard: SecretClipboard;
	settings: Settings;
	account: Account | null;
	version: string;
	compact: boolean;
	updateSettings(changes: Partial<Settings>): Promise<void>;
	setAccount(account: Account | null): void;
	show(screen: Screen): void;
	unlocked(method: "password" | "fingerprint"): void;
	offerSecurityUpgrade(): void;
	copySecret(text: string, field: string): Promise<boolean>;
}
