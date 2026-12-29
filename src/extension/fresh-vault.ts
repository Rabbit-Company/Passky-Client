import { sessionEnded, sessionRevoked, type Account } from "../core/account.ts";
import { restore } from "../core/connect.ts";
import type { AccountSnapshot } from "../core/snapshot.ts";
import type { VaultFiles } from "../core/vault-files.ts";
import { browserVaults } from "../platform/browser-vault-files.ts";
import { SESSION_KEY, type ExtensionApi } from "../platform/extension-api.ts";

const CHECK_EVERY = 10_000;
/** After a failed check, such as without a connection, the next one waits longer. */
const RETRY_AFTER = 60_000;
/** A slow server must not hold up the menu, so the saved copy is used until the check is done. */
const WAIT = 1_500;

type Stored = { snapshot?: AccountSnapshot; lockAt?: number } | undefined;

async function readSession(api: ExtensionApi): Promise<Stored> {
	return (await api.storage.session.get(SESSION_KEY))[SESSION_KEY] as Stored;
}

const active = (stored: Stored): stored is { snapshot: AccountSnapshot; lockAt: number } =>
	!!stored?.snapshot && typeof stored.lockAt === "number" && stored.lockAt > Date.now();

const unchanged = (before: Stored, now: Stored): boolean => active(before) && active(now) && JSON.stringify(now.snapshot) === JSON.stringify(before.snapshot);

/** The unlocked vault from the saved session, or null. `files` are the local vaults this browser keeps. */
export async function openVault(api: ExtensionApi, files: VaultFiles | null = browserVaults()): Promise<Account | null> {
	const stored = await readSession(api);
	if (!active(stored)) return null;
	const opened = await restore(stored.snapshot, null, undefined, files).catch(() => null);
	return opened && !opened.locked && unchanged(stored, await readSession(api)) ? opened : null;
}

/** The server wants a code or a security key before it gives a new session, which only the person can give. */
class NeedsPerson extends Error {}

/** Brings the vault up to date, and tells whether that took a new session. */
async function refreshed(account: Account): Promise<boolean> {
	try {
		await account.refreshIfChanged();
		return false;
	} catch (caught) {
		if (!sessionEnded(caught) || sessionRevoked(caught)) throw caught;
		if (await account.renewSession()) throw new NeedsPerson();
		return true;
	}
}

/**
 * Opens the vault like {@link openVault}, after asking the server whether another window or device changed it. A
 * local vault is read from the copy this browser keeps, and its storage is asked once a minute at most.
 */
export function freshVault(api: ExtensionApi, wait = WAIT, files: VaultFiles | null = browserVaults()): () => Promise<Account | null> {
	let nextCheck = 0;
	let checking: Promise<void> | null = null;
	let cached: { source: string; account: Account } | null = null;
	let waitsForPerson = "";
	const clear = () => {
		cached?.account.lock();
		cached = null;
	};
	api.storage.onChanged.addListener((changes, area) => {
		if (area !== "session" || !(SESSION_KEY in changes) || !cached) return;
		const stored = changes[SESSION_KEY]?.newValue as Stored;
		if (!active(stored) || cached.source !== JSON.stringify(stored.snapshot)) clear();
	});

	const check = async () => {
		const before = await readSession(api);
		if (!active(before)) return;
		let source = JSON.stringify(before.snapshot);
		if (source === waitsForPerson) return;
		const account = await restore(before.snapshot, null, undefined, files).catch(() => null);
		if (!account || account.locked) return;
		const renewed = await refreshed(account).catch((caught: unknown) => {
			if (caught instanceof NeedsPerson) waitsForPerson = source;
			throw caught;
		});
		const now = await readSession(api);
		if (!unchanged(before, now)) {
			// Someone locked Passky or signed in again meanwhile, so nothing would ever use the new session.
			if (renewed) await account.signOut();
			return;
		}
		if (renewed) {
			// Otherwise every check would sign in again, and the popup as well.
			await api.storage.session.set({ [SESSION_KEY]: { ...now, snapshot: account.snapshot() } });
			const saved = await readSession(api);
			if (!active(saved)) return;
			source = JSON.stringify(saved.snapshot);
		}
		if (account.vaultProblem) return;
		clear();
		cached = { source, account };
	};

	return async () => {
		if (!checking && Date.now() >= nextCheck) {
			nextCheck = Date.now() + CHECK_EVERY;
			checking = check()
				.catch(() => void (nextCheck = Date.now() + RETRY_AFTER))
				.finally(() => (checking = null));
		}
		if (checking) await Promise.race([checking, new Promise((resolve) => setTimeout(resolve, wait))]);
		const stored = await readSession(api);
		if (!active(stored)) {
			clear();
			return null;
		}
		if (cached?.source === JSON.stringify(stored.snapshot)) return cached.account;
		clear();
		return openVault(api, files);
	};
}
