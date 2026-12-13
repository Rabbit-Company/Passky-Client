import type { AccountSnapshot } from "./snapshot.ts";

export function snapshotKeys(snapshot: AccountSnapshot): unknown {
	return snapshot.kind === "rest" ? snapshot.session.keys : snapshot.keys;
}

/** Whether `keys` are the ones that opened this account. A locked account has no keys, so nothing matches it. */
export function matchesSnapshotKeys(snapshot: AccountSnapshot, keys: unknown): boolean {
	const current = (snapshotKeys(snapshot) as { authenticationHash?: unknown } | null)?.authenticationHash;
	return typeof current === "string" && current !== "" && (keys as { authenticationHash?: unknown } | null)?.authenticationHash === current;
}

export function lockedSnapshot(snapshot: AccountSnapshot): AccountSnapshot {
	if (snapshot.kind === "rest") return { ...snapshot, session: { ...snapshot.session, keys: null } };
	return { ...snapshot, keys: null };
}
