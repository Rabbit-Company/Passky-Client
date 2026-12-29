import type { StoredEntry } from "@rabbit-company/passky-api";

import type { Account } from "../core/account.ts";
import { BreachCheckError, checkPasswords } from "../core/breach.ts";
import { recordError } from "../core/error-log.ts";
import type { Context } from "./context.ts";

/** How long to wait before asking again after the breach check service could not be reached. */
export const BREACH_RETRY_AFTER = 10 * 60_000;

interface Scan {
	/**
	 * Whether each item was seen in breaches, by item ID with the time the item last changed, so a vault that locks
	 * and opens again is not checked all over. It is kept while locked, so it holds nothing about the passwords: not
	 * even how often one was seen, a number that can point to one password among the published ones.
	 */
	seen: Map<number, { changedAt: string; breached: boolean }>;
	running: boolean;
	retryAt: number;
	controller: AbortController | null;
	listeners: Set<() => void>;
}

const scans = new WeakMap<Account, Scan>();

function scanOf(account: Account): Scan {
	let scan = scans.get(account);
	if (!scan) scans.set(account, (scan = { seen: new Map(), running: false, retryAt: 0, controller: null, listeners: new Set() }));
	return scan;
}

function notify(scan: Scan): void {
	for (const listener of [...scan.listeners]) listener();
}

/** Whether saved passwords are checked against data breaches here. */
export function breachCheckOn(context: Context): boolean {
	return context.settings.breachCheck && context.platform.breachLookup !== null;
}

export function breachScanRunning(account: Account): boolean {
	return scans.get(account)?.running ?? false;
}

/** Calls `listener` while a check runs and when it ends. Returns how to stop listening. */
export function watchBreaches(account: Account, listener: () => void): () => void {
	const scan = scanOf(account);
	scan.listeners.add(listener);
	return () => scan.listeners.delete(listener);
}

/**
 * Checks the saved passwords that have no result yet in the background. Does nothing while a check runs, a while
 * after the service could not be reached, or when the check is off.
 */
export function scanBreaches(context: Context, now = Date.now()): void {
	const account = context.account;
	const lookup = context.platform.breachLookup;
	if (!account || account.locked || !lookup || !context.settings.breachCheck) return;
	const scan = scanOf(account);
	if (scan.running || now < scan.retryAt) return;

	const logins = account.entries.filter((entry) => entry.kind === "login" && entry.password);
	const changedAt = (entry: StoredEntry) => entry.updatedAt ?? entry.passwordChangedAt;
	let restored = false;
	for (const entry of logins) {
		const known = scan.seen.get(entry.id);
		if (!known || known.changedAt !== changedAt(entry) || account.breaches.has(entry.password)) continue;
		account.breaches.set(entry.password, known.breached ? 1 : 0);
		restored = true;
	}
	const remember = () => {
		for (const entry of logins) {
			const count = account.breaches.get(entry.password);
			const time = changedAt(entry);
			if (count !== undefined && time) scan.seen.set(entry.id, { changedAt: time, breached: count > 0 });
		}
	};
	remember();
	const passwords = logins.filter((entry) => !account.breaches.has(entry.password));
	if (passwords.length === 0) return void (restored && notify(scan));

	const controller = new AbortController();
	// A lock ends the check at once, so the passwords it still holds are let go without waiting for the service.
	const stopOnLock = account.onLock(() => controller.abort());
	scan.running = true;
	scan.controller = controller;
	notify(scan);
	void checkPasswords(
		passwords.map((entry) => entry.password),
		account.breaches,
		{
			lookup,
			signal: controller.signal,
			stopped: () => account.locked || context.account !== account || !context.settings.breachCheck,
			changed: () => {
				remember();
				notify(scan);
			},
		},
	)
		.catch((caught) => {
			scan.retryAt = Date.now() + BREACH_RETRY_AFTER;
			if (!(caught instanceof BreachCheckError)) recordError(caught, { where: "Checking passwords against data breaches" });
		})
		.finally(() => {
			stopOnLock();
			scan.running = false;
			scan.controller = null;
			notify(scan);
		});
}

/** Stops a running check and forgets the results, such as when the check is turned off. */
export function forgetBreaches(account: Account): void {
	const scan = scans.get(account);
	scan?.controller?.abort();
	account.breaches.clear();
	if (scan) {
		scan.seen.clear();
		scan.retryAt = 0;
	}
}
