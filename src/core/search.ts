import type { EntryKind, StoredEntry } from "@rabbit-company/passky-api";
import PasswordEntropy from "@rabbit-company/password-entropy";

import { readNote } from "./cards.ts";
import { customFields } from "./custom-fields.ts";
import { identityContact, identityName, readIdentity } from "./identities.ts";
import { loginEmail } from "./login-email.ts";
import { loginName } from "./login-name.ts";
import { isSsoEntry, ssoProvider } from "./sso.ts";

export const WEAK_PASSWORD_BITS = 60;

export type HealthCheck = "weak" | "reused" | "old" | "breached";

export function olderThan(time: string | undefined, months: number, now = Date.now()): boolean {
	if (!time || months <= 0) return false;
	const limit = new Date(now);
	limit.setMonth(limit.getMonth() - months);
	return Date.parse(time) < limit.getTime();
}

/** `breaches` holds how often passwords were seen in data breaches, as {@link Account.breaches} does. */
export function passwordHealth(
	entries: readonly StoredEntry[],
	ageMonths = 0,
	now = Date.now(),
	breaches: ReadonlyMap<string, number> = new Map(),
): Record<HealthCheck, Set<number>> {
	const logins = entries.filter((entry) => entry.kind === "login" && entry.password);
	const owners = new Map<string, number[]>();
	for (const entry of logins) owners.set(entry.password, [...(owners.get(entry.password) ?? []), entry.id]);

	return {
		weak: new Set(logins.filter((entry) => PasswordEntropy.calculate(entry.password) < WEAK_PASSWORD_BITS).map((entry) => entry.id)),
		reused: new Set([...owners.values()].filter((ids) => ids.length > 1).flat()),
		old: new Set(logins.filter((entry) => olderThan(entry.passwordChangedAt, ageMonths, now)).map((entry) => entry.id)),
		breached: new Set(logins.filter((entry) => (breaches.get(entry.password) ?? 0) > 0).map((entry) => entry.id)),
	};
}

export function fold(text: string): string {
	return text
		.normalize("NFD")
		.replace(/\p{Mn}/gu, "")
		.toLowerCase();
}

/** What can be searched in the data of an item. Numbers of documents and cards are left out. */
function contentOf(entry: StoredEntry): string {
	const added = customFields(entry.data).map(({ name, value, hidden }) => (hidden ? name : `${name} ${value}`));
	return [ownContent(entry), ...added].join(" ");
}

function ownContent(entry: StoredEntry): string {
	if (isSsoEntry(entry)) return ssoProvider(entry.data);
	if (entry.kind === "note") return readNote(entry.data);
	if (entry.kind !== "identity") return "";
	const identity = readIdentity(entry.data);
	return [identityName(identity), ...identityContact.map((field) => identity[field])].join(" ");
}

function score(entry: StoredEntry, terms: string[]): number {
	const website = fold(entry.website);
	const name = fold(loginName(entry));
	const username = fold(`${entry.username} ${loginEmail(entry)}`);
	const message = fold(`${entry.message} ${contentOf(entry)}`);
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
	| { kind: "check"; check: HealthCheck; months?: number }
	/** The items in Recently deleted. The vault passes those instead of the items in use. */
	| { kind: "deleted" };

export function filterEntries(entries: readonly StoredEntry[], filter: VaultFilter, breaches?: ReadonlyMap<string, number>): StoredEntry[] {
	if (filter.kind === "favorites") return entries.filter((entry) => entry.favorite);
	if (filter.kind === "unfiled") return entries.filter((entry) => !entry.folder);
	if (filter.kind === "folder") return entries.filter((entry) => entry.folder === filter.name);
	if (filter.kind === "type") return entries.filter((entry) => entry.kind === filter.type && (filter.type !== "note" || !isSsoEntry(entry)));
	if (filter.kind === "check") {
		const flagged = passwordHealth(entries, filter.months ?? 0, Date.now(), breaches)[filter.check];
		return entries.filter((entry) => flagged.has(entry.id));
	}

	return [...entries];
}
