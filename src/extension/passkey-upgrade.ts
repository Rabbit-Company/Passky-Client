import { emptyEntry } from "@rabbit-company/passky-api";

import type { Account } from "../core/account.ts";
import { createPasskey, readPasskey, type PasskeyCreationOptions } from "../core/passkey.ts";
import { siteDomain } from "../core/site-domain.ts";
import { snapshotKeys } from "../core/snapshot-lock.ts";
import type { AccountSnapshot } from "../core/snapshot.ts";
import { SESSION_KEY, type ExtensionApi } from "../platform/extension-api.ts";
import { PASSKEY_SITES_KEY, type PasskeyAnswer } from "./passkey-messages.ts";

export const UPGRADE_PREFIX = "passky-passkey-upgrade-";
/** How long after Passky filled a password a website may still ask for a passkey for that account. */
export const UPGRADE_WINDOW = 5 * 60_000;

/** A password Passky filled in a tab: the site, the account names of the login and its folder. */
export interface RecentFill {
	site: string;
	names: string[];
	folder: string;
	at: number;
}

const FALLBACK: PasskeyAnswer = { status: "fallback" };

/** Remembers the fill for {@link UPGRADE_WINDOW}. The key is a login secret, so locking Passky forgets it. */
export async function rememberFill(api: ExtensionApi, tabId: number, fill: Omit<RecentFill, "at">): Promise<void> {
	const key = `${UPGRADE_PREFIX}${tabId}`;
	const at = Date.now();
	await api.storage.session.set({ [key]: { ...fill, at } satisfies RecentFill });
	try {
		await api.alarms.create(key, { when: at + UPGRADE_WINDOW });
	} catch {
		await api.storage.session.remove(key);
	}
}

/** The fill of a tab, which can be used only once. */
async function takeFill(api: ExtensionApi, tabId: number): Promise<RecentFill | null> {
	const key = `${UPGRADE_PREFIX}${tabId}`;
	const fill = (await api.storage.session.get(key))[key] as Partial<RecentFill> | undefined;
	await api.storage.session.remove(key);
	await api.alarms.clear(key);
	if (
		typeof fill?.site !== "string" ||
		typeof fill.folder !== "string" ||
		!Array.isArray(fill.names) ||
		!fill.names.every((name) => typeof name === "string") ||
		typeof fill.at !== "number" ||
		fill.at > Date.now() ||
		Date.now() - fill.at >= UPGRADE_WINDOW
	)
		return null;
	return fill as RecentFill;
}

/** Keeps the copy of the vault that the popup and the other parts of the extension read up to date. */
export async function keepSession(api: ExtensionApi, vault: Account, rpId: string): Promise<void> {
	const stored = (await api.storage.session.get(SESSION_KEY))[SESSION_KEY] as { snapshot?: AccountSnapshot; lockAt?: number } | undefined;
	// A session the person locked meanwhile holds no keys and stays as it is: writing this vault over it would open it again.
	if (stored?.snapshot && snapshotKeys(stored.snapshot) != null && typeof stored.lockAt === "number" && stored.lockAt > Date.now())
		await api.storage.session.set({ [SESSION_KEY]: { ...stored, snapshot: vault.snapshot() } });
	const sites = (await api.storage.session.get(PASSKEY_SITES_KEY))[PASSKEY_SITES_KEY];
	const known = Array.isArray(sites) ? sites.filter((site): site is string => typeof site === "string") : [];
	if (!known.includes(rpId)) await api.storage.session.set({ [PASSKEY_SITES_KEY]: [...known, rpId] });
}

/**
 * Answers the passkey a website asks for right after a password sign-in, without asking the person. It only does so
 * when Passky filled the password of that same account on that site a few minutes ago, the vault is open and has no
 * passkey for that account yet. Otherwise the browser decides, which normally refuses without a word.
 */
export function passkeyUpgrade(api: ExtensionApi, currentVault: () => Promise<Account | null>) {
	return async (options: PasskeyCreationOptions, origin: string, rpId: string, tabId: number | undefined): Promise<PasskeyAnswer> => {
		if (tabId === undefined) return FALLBACK;
		const fill = await takeFill(api, tabId);
		if (!fill) return FALLBACK;

		let host: string;
		try {
			host = new URL(origin).hostname;
		} catch {
			return FALLBACK;
		}
		if (siteDomain(host) !== fill.site || siteDomain(rpId) !== fill.site) return FALLBACK;
		const name = options.user.name.trim().toLowerCase();
		if (!name || !fill.names.some((known) => known.trim().toLowerCase() === name)) return FALLBACK;

		const vault = await currentVault();
		if (!vault || vault.locked || vault.vaultProblem || !vault.capabilities.itemTypes) return FALLBACK;
		const existing = vault.entries.filter((entry) => entry.kind === "passkey").flatMap((entry) => readPasskey(entry.data) ?? []);
		// A passkey the website no longer accepts does not stand in the way of a new one.
		if (
			existing.some(
				(passkey) =>
					!passkey.siteRemovedAt && passkey.rpId === rpId && (passkey.userHandle === options.user.id || passkey.userName.trim().toLowerCase() === name),
			)
		)
			return FALLBACK;

		try {
			const { passkey, response } = await createPasskey(options, origin, existing, { silent: true });
			await vault.add(
				emptyEntry({
					website: passkey.rpId,
					username: passkey.userName,
					kind: "passkey",
					data: JSON.stringify(passkey),
					folder: fill.folder,
				}),
			);
			await keepSession(api, vault, rpId).catch(() => undefined);
			return { status: "ok", response };
		} catch {
			return FALLBACK;
		}
	};
}
