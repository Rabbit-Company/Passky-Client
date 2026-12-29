import type { Account } from "../core/account.ts";
import { applySignal, type PasskeySignal } from "../core/passkey-signals.ts";
import type { ExtensionApi } from "../platform/extension-api.ts";
import { keepSession } from "./passkey-upgrade.ts";

/** How many passkeys one website may change in an hour, so a website can not keep the server busy. */
export const SIGNAL_CHANGES_PER_HOUR = 20;
const HOUR = 60 * 60_000;

/**
 * Saves what a website said about its own passkeys: marks the ones it no longer accepts, takes the mark away again
 * from the ones it lists, and updates the account name. It works only while the vault is open, and never asks the
 * person. The broker already checked that the website may speak for `rpId`.
 */
export function passkeySignals(api: ExtensionApi, currentVault: () => Promise<Account | null>, now = () => Date.now()) {
	const recent = new Map<string, number[]>();

	return async (rpId: string, signal: PasskeySignal): Promise<void> => {
		const vault = await currentVault();
		if (!vault || vault.locked || vault.vaultProblem || !vault.capabilities.itemTypes) return;
		const changes = applySignal(vault.entries, rpId, signal, now());
		if (changes.length === 0) return;

		const times = (recent.get(rpId) ?? []).filter((at) => now() - at < HOUR);
		const allowed = changes.slice(0, Math.max(0, SIGNAL_CHANGES_PER_HOUR - times.length));
		recent.set(rpId, [...times, ...allowed.map(() => now())]);
		if (allowed.length === 0) return;

		for (const { id, entry } of allowed) await vault.update(id, entry);
		await keepSession(api, vault, rpId).catch(() => undefined);
	};
}
