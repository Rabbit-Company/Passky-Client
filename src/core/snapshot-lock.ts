import type { AccountSnapshot } from "./snapshot.ts";

export function snapshotKeys(snapshot: AccountSnapshot): unknown {
	return snapshot.kind === "rest" ? snapshot.session.keys : snapshot.keys;
}

/** Whether `keys` are the ones that opened this account. A locked account has no keys, so nothing matches it. */
export function matchesSnapshotKeys(snapshot: AccountSnapshot, keys: unknown): boolean {
	// A local vault has nothing to sign in with, so its vault key tells it apart.
	const field = snapshot.kind === "local" ? "vaultKey" : "authenticationHash";
	const current = (snapshotKeys(snapshot) as Record<string, unknown> | null)?.[field];
	return typeof current === "string" && current !== "" && (keys as Record<string, unknown> | null)?.[field] === current;
}

export function lockedSnapshot(snapshot: AccountSnapshot): AccountSnapshot {
	if (snapshot.kind === "rest") return { ...snapshot, session: { ...snapshot.session, keys: null } };
	return { ...snapshot, keys: null };
}
