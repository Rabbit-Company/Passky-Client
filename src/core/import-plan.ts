import type { Entry, EntryTimes, StoredEntry } from "@rabbit-company/passky-api";

import { loginName } from "./login-name.ts";

export interface ImportPlan {
	/** Items the vault does not have yet. */
	add: (Entry & EntryTimes)[];
	/** Logins the vault already has without a name, and the name the file gives them. */
	names: { id: number; name: string }[];
	/** Items left out because the vault or the file already has them. */
	duplicates: number;
}

/** What makes two items the same item. A login's name is left out, so a file can name a login the vault already has. */
function identity(entry: Entry): string {
	const website = entry.website.trim().toLowerCase();
	if (entry.kind === "login") return JSON.stringify([entry.kind, website, entry.username, entry.password]);
	return JSON.stringify([entry.kind, website, entry.username, entry.password, entry.message, entry.data]);
}

/**
 * Decides what importing a file changes, so importing the same file twice does not double the vault. Items the
 * vault already has are left out. When the file names a login the vault has without a name, that login gets the
 * name instead of a copy, but only if `withNames` says the server keeps names.
 */
export function planImport(existing: readonly StoredEntry[], incoming: readonly (Entry & EntryTimes)[], withNames: boolean): ImportPlan {
	const known = new Map<string, StoredEntry | null>();
	for (const entry of existing) if (!known.has(identity(entry))) known.set(identity(entry), entry);

	const plan: ImportPlan = { add: [], names: [], duplicates: 0 };
	const named = new Set<number>();

	for (const entry of incoming) {
		const key = identity(entry);
		if (!known.has(key)) {
			known.set(key, null);
			plan.add.push(entry);
			continue;
		}

		const match = known.get(key);
		const name = loginName(entry);
		if (withNames && match && name && !loginName(match) && !named.has(match.id)) {
			named.add(match.id);
			plan.names.push({ id: match.id, name });
		} else plan.duplicates++;
	}

	return plan;
}
