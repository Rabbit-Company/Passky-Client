import { MAX_ENTRY_DATA } from "@rabbit-company/passky-api";

/** How many earlier passwords a login keeps. Each change replaces the oldest one, so a login never grows past this. */
export const PASSWORD_HISTORY_MAX = 10;

/** How long a deleted item waits in Recently deleted before it is removed for good. */
export const DELETED_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;

/** A password a login had before, and when it was replaced. */
export interface OldPassword {
	password: string;
	/** ISO 8601 time. */
	replacedAt: string;
}

/** The JSON object in `data`, an empty one for empty `data`, or null when `data` holds something else. */
function objectOf(data: string): Record<string, unknown> | null {
	if (data === "") return {};
	try {
		const value = JSON.parse(data) as unknown;
		return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

const textOf = (value: Record<string, unknown>): string => (Object.keys(value).length > 0 ? JSON.stringify(value) : "");

const validTime = (value: unknown): value is string => typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));

export function passwordHistory(data: string): OldPassword[] {
	const list = objectOf(data)?.passwordHistory;
	if (!Array.isArray(list)) return [];
	return list
		.flatMap((item: unknown) => {
			const old = item as Partial<Record<keyof OldPassword, unknown>> | null;
			return typeof old?.password === "string" && old.password !== "" && validTime(old.replacedAt)
				? [{ password: old.password, replacedAt: old.replacedAt }]
				: [];
		})
		.slice(0, PASSWORD_HISTORY_MAX);
}

/**
 * The `data` with this history, newest first, instead of the one it had. Everything else in it is kept. The oldest
 * passwords are left out when the item would grow past what the server takes. Returns `data` unchanged when it holds
 * no JSON object.
 */
export function withPasswordHistory(data: string, history: readonly OldPassword[]): string {
	const value = objectOf(data);
	if (!value) return data;
	const { passwordHistory: _old, ...rest } = value;
	const kept = history.slice(0, PASSWORD_HISTORY_MAX).map(({ password, replacedAt }) => ({ password, replacedAt }));
	for (;;) {
		const text = textOf(kept.length > 0 ? { ...rest, passwordHistory: kept } : rest);
		if (text.length <= MAX_ENTRY_DATA || kept.length === 0) return text;
		kept.pop();
	}
}

/**
 * The `data` of a login whose password changes from `previous` to `next`: the history it had, with `previous` added as
 * the newest. Passwords equal to the new one are left out, so going back to an old password does not list it twice.
 */
export function rememberPassword(data: string, history: readonly OldPassword[], previous: string, next: string, now = Date.now()): string {
	const replaced = previous !== "" && previous !== next ? [{ password: previous, replacedAt: new Date(now).toISOString() }] : [];
	return withPasswordHistory(
		data,
		[...replaced, ...history].filter((old) => old.password !== next),
	);
}

/** When the item was moved to Recently deleted, in milliseconds since 1970, or null when it was not. */
export function deletedAt(data: string): number | null {
	const value = objectOf(data)?.deletedAt;
	return validTime(value) ? Date.parse(value) : null;
}

/** The `data` of the item in Recently deleted, or null when its `data` has no room for the mark. */
export function markDeleted(data: string, now = Date.now()): string | null {
	const value = objectOf(data);
	if (!value) return null;
	const text = JSON.stringify({ ...value, deletedAt: new Date(now).toISOString() });
	return text.length <= MAX_ENTRY_DATA ? text : null;
}

/** The `data` of the item taken back out of Recently deleted. */
export function unmarkDeleted(data: string): string {
	const value = objectOf(data);
	if (!value || !("deletedAt" in value)) return data;
	const { deletedAt: _, ...rest } = value;
	return textOf(rest);
}

/**
 * The `data` of a copy that leaves the personal vault, as when an item is shared: without what belongs to its owner
 * alone, which is the earlier passwords and the mark of Recently deleted.
 */
export function withoutOwnersData(data: string): string {
	const value = objectOf(data);
	if (!value) return data;
	const { passwordHistory: _history, deletedAt: _deleted, ...rest } = value;
	return textOf(rest);
}

/** When an item deleted at `at` is removed for good. */
export const removedForGoodAt = (at: number): number => at + DELETED_DAYS * DAY;

/** Whole days until an item deleted at `at` is removed for good, from 0 to {@link DELETED_DAYS} even when a clock was wrong. */
export const daysLeft = (at: number, now = Date.now()): number => Math.min(DELETED_DAYS, Math.max(0, Math.ceil((removedForGoodAt(at) - now) / DAY)));
