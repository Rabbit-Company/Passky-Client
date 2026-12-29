import type { StoredEntry } from "@rabbit-company/passky-api";

import { hostname } from "../core/website.ts";
import type { CredentialIdentity } from "../platform/platform.ts";
import { readPasskey } from "./views/passkey-item.ts";

/**
 * The logins and passkeys the system may list before Passky opens: the website and the account name, never a
 * password or a key. Logins without a username or a website the system can match are left out.
 */
export function credentialIdentitiesOf(entries: readonly StoredEntry[]): CredentialIdentity[] {
	return entries.flatMap((entry): CredentialIdentity[] => {
		if (entry.kind === "passkey") {
			const passkey = readPasskey(entry.data);
			// The website said it no longer accepts this one.
			if (!passkey || passkey.siteRemovedAt) return [];
			return [
				{
					kind: "passkey",
					id: String(entry.id),
					domain: passkey.rpId,
					userName: passkey.userName || passkey.userDisplayName || "",
					credentialId: passkey.credentialId,
					userHandle: passkey.userHandle,
				},
			];
		}
		const domain = entry.kind === "login" && entry.username && entry.password ? hostname(entry.website) : null;
		return domain ? [{ kind: "password", id: String(entry.id), domain, userName: entry.username }] : [];
	});
}
