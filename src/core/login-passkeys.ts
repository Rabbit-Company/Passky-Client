import type { Entry } from "@rabbit-company/passky-api";

import { loginAccount } from "./login-email.ts";
import { siteDomain } from "./site-domain.ts";
import { hostname } from "./website.ts";

type Item = Pick<Entry, "kind" | "website" | "username" | "data"> & { id: number };

/** Which logins and passkeys belong to the same account. Both stay separate items, this only connects them for display. */
export interface PasskeyLinks {
	passkeysOf(loginId: number): number[];
	loginsOf(passkeyId: number): number[];
}

function site(website: string): string | null {
	const host = hostname(website);
	return host ? siteDomain(host.replace(/^www\./, "")) : null;
}

const account = (name: string) => name.trim().toLowerCase();

/**
 * Connects a passkey with the logins of the same site that use the same account name, as the username or the email.
 * When a site has exactly one login and one passkey, they belong together even if the names differ, as sites often
 * show a display name on the passkey.
 */
export function passkeyLinks(entries: readonly Item[]): PasskeyLinks {
	const bySite = new Map<string, { logins: Item[]; passkeys: Item[] }>();
	for (const entry of entries) {
		if (entry.kind !== "login" && entry.kind !== "passkey") continue;
		const key = site(entry.website);
		if (!key) continue;
		const group = bySite.get(key) ?? { logins: [], passkeys: [] };
		(entry.kind === "login" ? group.logins : group.passkeys).push(entry);
		bySite.set(key, group);
	}

	const passkeys = new Map<number, number[]>();
	const logins = new Map<number, number[]>();
	const link = (login: Item, passkey: Item) => {
		passkeys.set(login.id, [...(passkeys.get(login.id) ?? []), passkey.id]);
		logins.set(passkey.id, [...(logins.get(passkey.id) ?? []), login.id]);
	};

	for (const group of bySite.values()) {
		for (const passkey of group.passkeys) {
			const name = account(passkey.username);
			const named = name
				? group.logins.filter((login) => {
						const { username, email } = loginAccount(login);
						return account(username) === name || account(email) === name;
					})
				: [];
			if (named.length > 0) named.forEach((login) => link(login, passkey));
			else if (group.logins.length === 1 && group.passkeys.length === 1) link(group.logins[0]!, passkey);
		}
	}

	return {
		passkeysOf: (loginId) => passkeys.get(loginId) ?? [],
		loginsOf: (passkeyId) => logins.get(passkeyId) ?? [],
	};
}
