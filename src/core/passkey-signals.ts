import type { Entry, StoredEntry } from "@rabbit-company/passky-api";

import type { Account } from "./account.ts";
import { readPasskey, rpIdFor } from "./passkey.ts";

/**
 * What a website can tell Passky about its own passkeys, from the WebAuthn Signal API. Passky never deletes a passkey
 * because of one. It marks the passkey instead, so a website with a bug can not destroy a passkey someone still needs.
 */
export type PasskeySignal =
	/** The website does not know this passkey, for example because the person removed it there. */
	| { type: "unknown"; credentialId: string }
	/** Every passkey the website still accepts for this account. */
	| { type: "accepted"; userId: string; credentialIds: string[] }
	/** The account's current name on the website. */
	| { type: "user"; userId: string; name: string; displayName: string };

const BASE64URL = /^[A-Za-z0-9_-]+$/;
const isId = (value: unknown, max: number): value is string => typeof value === "string" && value.length > 0 && value.length <= max && BASE64URL.test(value);
const isName = (value: unknown): value is string => typeof value === "string" && value.length <= 255;

/** A credential ID is at most 1023 bytes and a user handle at most 64, here as base64url. */
export const CREDENTIAL_ID_MAX = 1364;
export const USER_ID_MAX = 86;
const ACCEPTED_MAX = 1000;

/** The signal, when it is well formed. */
export function readSignal(value: unknown): PasskeySignal | null {
	const signal = value as Record<string, unknown> | null;
	if (signal?.type === "unknown") return isId(signal.credentialId, CREDENTIAL_ID_MAX) ? { type: "unknown", credentialId: signal.credentialId } : null;
	if (signal?.type === "accepted") {
		const ids = signal.credentialIds;
		if (!isId(signal.userId, USER_ID_MAX) || !Array.isArray(ids) || ids.length > ACCEPTED_MAX || !ids.every((id) => isId(id, CREDENTIAL_ID_MAX))) return null;
		return { type: "accepted", userId: signal.userId, credentialIds: [...ids] };
	}
	if (signal?.type === "user") {
		if (!isId(signal.userId, USER_ID_MAX) || !isName(signal.name) || !isName(signal.displayName)) return null;
		return { type: "user", userId: signal.userId, name: signal.name.trim(), displayName: signal.displayName.trim() };
	}
	return null;
}

/** The changed passkeys of the website `rpId`, ready to save. Passkeys of other websites are never touched. */
export function applySignal(entries: readonly StoredEntry[], rpId: string, signal: PasskeySignal, now = Date.now()): { id: number; entry: Entry }[] {
	return entries.flatMap((stored) => {
		if (stored.kind !== "passkey") return [];
		const passkey = readPasskey(stored.data);
		if (!passkey || passkey.rpId !== rpId) return [];
		const raw = JSON.parse(stored.data) as Record<string, unknown>;
		const { id, createdAt: _created, updatedAt: _updated, passwordChangedAt: _changed, ...entry } = stored;
		const save = (data: Record<string, unknown>, changes: Partial<Entry> = {}) => [{ id, entry: { ...entry, ...changes, data: JSON.stringify(data) } }];
		const removed = (gone: boolean) => {
			if (gone === !!passkey.siteRemovedAt) return [];
			if (!gone) {
				const { siteRemovedAt: _, ...rest } = raw;
				return save(rest);
			}
			return save({ ...raw, siteRemovedAt: new Date(now).toISOString() });
		};

		if (signal.type === "unknown") return passkey.credentialId === signal.credentialId ? removed(true) : [];
		if (passkey.userHandle !== signal.userId) return [];
		if (signal.type === "accepted") return removed(!signal.credentialIds.includes(passkey.credentialId));

		const name = signal.name || passkey.userName;
		const displayName = signal.displayName || passkey.userDisplayName;
		if (name === passkey.userName && displayName === passkey.userDisplayName && name === stored.username) return [];
		return save({ ...raw, userName: name, userDisplayName: displayName }, { username: name });
	});
}

/** Takes away the mark a website put on a passkey, when the person wants to keep using it. */
export function keepPasskey(data: string): string {
	const passkey = readPasskey(data);
	if (!passkey?.siteRemovedAt) return data;
	const { siteRemovedAt: _, ...rest } = JSON.parse(data) as Record<string, unknown>;
	return JSON.stringify(rest);
}

/**
 * Where the iPhone and Android leave the updates websites gave while the vault was closed. Passky on the phone never
 * opens the vault without Face ID or a fingerprint, so the system part of Passky only notes them, and the app applies
 * them the next time the vault opens. The notes hold no secret: a website, IDs and an account name.
 */
export const SIGNAL_QUEUE_KEY = "passkey-signals";
/** The most updates kept waiting. The oldest go first. */
export const SIGNAL_QUEUE_MAX = 200;
/** Updates older than this are dropped, since the website will have sent newer ones. */
const SIGNAL_QUEUE_AGE = 30 * 24 * 60 * 60_000;

export interface QueuedSignal {
	rpId: string;
	signal: PasskeySignal;
}

/** A note as the phone writes it: the WebAuthn options of the update, and the website that sent it when a browser did. */
interface SignalNote {
	type?: unknown;
	options?: Record<string, unknown>;
	origin?: unknown;
	at?: unknown;
}

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** The website the update is about, when the sender may speak for it. iOS and apps on Android were checked already. */
function rpIdOf(note: SignalNote): string | null {
	const rpId = typeof note.options?.rpId === "string" ? note.options.rpId.toLowerCase() : "";
	if (!HOST.test(rpId)) return null;
	try {
		if (note.origin === undefined) return rpIdFor(`https://${rpId}`, rpId);
		return typeof note.origin === "string" && note.origin.startsWith("https://") ? rpIdFor(note.origin, rpId) : null;
	} catch {
		return null;
	}
}

/** The updates in the notes the phone left, oldest first. Broken, foreign and old notes are left out. */
export function readSignalQueue(text: string | null, now = Date.now()): QueuedSignal[] {
	let notes: unknown;
	try {
		notes = JSON.parse(text ?? "[]");
	} catch {
		return [];
	}
	if (!Array.isArray(notes)) return [];
	return notes.slice(-SIGNAL_QUEUE_MAX).flatMap((value): QueuedSignal[] => {
		const note = value as SignalNote | null;
		if (!note || typeof note.at !== "number" || note.at > now + 60_000 || now - note.at > SIGNAL_QUEUE_AGE) return [];
		const rpId = rpIdOf(note);
		const options = note.options ?? {};
		const signal =
			note.type === "unknown"
				? readSignal({ type: "unknown", credentialId: options.credentialId })
				: note.type === "accepted"
					? readSignal({ type: "accepted", userId: options.userId, credentialIds: options.allAcceptedCredentialIds })
					: note.type === "user"
						? readSignal({ type: "user", userId: options.userId, name: options.name ?? "", displayName: options.displayName ?? "" })
						: null;
		return rpId && signal ? [{ rpId, signal }] : [];
	});
}

/**
 * Applies the updates the phone noted, with the rules the browser extension follows: at most
 * {@link SIGNAL_CHANGES_PER_SITE} changed passkeys per website at a time. `take` reads the notes and removes them. It
 * is only called once the vault can take the changes. Returns how many passkeys changed.
 */
export async function applySignalQueue(account: Account, take: () => Promise<string | null>, now = Date.now()): Promise<number> {
	if (account.locked || account.vaultProblem || !account.capabilities.itemTypes) return 0;
	const queued = readSignalQueue(await take(), now);
	const changed = new Map<string, number>();
	let total = 0;
	for (const { rpId, signal } of queued) {
		for (const { id, entry } of applySignal(account.entries, rpId, signal, now)) {
			const count = changed.get(rpId) ?? 0;
			if (count >= SIGNAL_CHANGES_PER_SITE) break;
			changed.set(rpId, count + 1);
			await account.update(id, entry);
			total += 1;
		}
	}
	return total;
}

/** How many passkeys of one website a batch of noted updates may change. */
export const SIGNAL_CHANGES_PER_SITE = 20;
