import type { AccountSnapshot } from "./snapshot.ts";

export function snapshotKeys(snapshot: AccountSnapshot): unknown {
  return snapshot.kind === "rest" ? snapshot.session.keys : snapshot.keys;
}

export function lockedSnapshot(snapshot: AccountSnapshot): AccountSnapshot {
  if (snapshot.kind === "rest")
    return { ...snapshot, session: { ...snapshot.session, keys: null } };
  return { ...snapshot, keys: null };
}
