import type { EntryKind, StoredEntry } from "@rabbit-company/passky-api";
import PasswordEntropy from "@rabbit-company/password-entropy";

import { readNote } from "./cards.ts";
import { loginName } from "./login-name.ts";
import { isSsoEntry, ssoProvider } from "./sso.ts";

export const WEAK_PASSWORD_BITS = 60;

export type HealthCheck = "weak" | "reused" | "old";

export function olderThan(time: string | undefined, months: number, now = Date.now()): boolean {
	if (!time || months <= 0) return false;
	const limit = new Date(now);
	limit.setMonth(limit.getMonth() - months);
	return Date.parse(time) < limit.getTime();
}

export function passwordHealth(entries: readonly StoredEntry[], ageMonths = 0, now = Date.now()): Record<HealthCheck, Set<number>> {
	const logins = entries.filter((entry) => entry.kind === "login" && entry.password);
	const owners = new Map<string, number[]>();
	for (const entry of logins) owners.set(entry.password, [...(owners.get(entry.password) ?? []), entry.id]);

	return {
		weak: new Set(logins.filter((entry) => PasswordEntropy.calculate(entry.password) < WEAK_PASSWORD_BITS).map((entry) => entry.id)),
		reused: new Set([...owners.values()].filter((ids) => ids.length > 1).flat()),
		old: new Set(logins.filter((entry) => olderThan(entry.passwordChangedAt, ageMonths, now)).map((entry) => entry.id)),
	};
}

export function fold(text: string): string {
	return text
		.normalize("NFD")
		.replace(/\p{Mn}/gu, "")
		.toLowerCase();
}

function score(entry: StoredEntry, terms: string[]): number {
	const website = fold(entry.website);
	const name = fold(loginName(entry));
	const username = fold(entry.username);
	const message = fold(
		isSsoEntry(entry) ? `${entry.message} ${ssoProvider(entry.data)}` : entry.kind === "note" ? `${entry.message} ${readNote(entry.data)}` : entry.message,
	);
	const folder = fold(entry.folder);
	let total = 0;

	for (const term of terms) {
		if (website.startsWith(term) || website.includes(`.${term}`) || name.startsWith(term) || name.includes(` ${term}`)) total += 4;
		else if (website.includes(term) || name.includes(term)) total += 3;
		else if (username.includes(term)) total += 2;
		else if (folder.includes(term) || message.includes(term)) total += 1;
		else return 0;
	}

	return total;
}

export function searchEntries(entries: readonly StoredEntry[], query: string): StoredEntry[] {
	const terms = fold(query).split(/\s+/).filter(Boolean);
	if (terms.length === 0) return [...entries];

	return entries
		.map((entry, index) => ({ entry, index, score: score(entry, terms) }))
		.filter((result) => result.score > 0)
		.sort((a, b) => b.score - a.score || a.index - b.index)
		.map((result) => result.entry);
}

export type VaultFilter =
	| { kind: "all" }
	| { kind: "favorites" }
	| { kind: "unfiled" }
	| { kind: "folder"; name: string }
	| { kind: "type"; type: Exclude<EntryKind, "login"> }
	| { kind: "check"; check: HealthCheck; months?: number };

export function filterEntries(entries: readonly StoredEntry[], filter: VaultFilter): StoredEntry[] {
	if (filter.kind === "favorites") return entries.filter((entry) => entry.favorite);
	if (filter.kind === "unfiled") return entries.filter((entry) => !entry.folder);
	if (filter.kind === "folder") return entries.filter((entry) => entry.folder === filter.name);
	if (filter.kind === "type") return entries.filter((entry) => entry.kind === filter.type && (filter.type !== "note" || !isSsoEntry(entry)));
	if (filter.kind === "check") {
		const flagged = passwordHealth(entries, filter.months ?? 0)[filter.check];
		return entries.filter((entry) => flagged.has(entry.id));
	}

	return [...entries];
}
