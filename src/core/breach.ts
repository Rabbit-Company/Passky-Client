/**
 * Checks saved passwords against the passwords Have I Been Pwned knows from data breaches, with k-anonymity: only the
 * first 5 characters of the SHA-1 hash of a password leave the device. The service answers with every hash it knows
 * that starts with them, padded with fake ones so the size of the answer tells nothing, and the match is found here.
 * Every 5 character start is shared by hundreds of thousands of possible passwords, so the service can not tell which
 * one was checked.
 *
 * The service is free, needs no key and has no request limit, but Passky still asks one start at a time and waits
 * when the service asks it to. Results stay in memory with the open vault and are never saved.
 */

export const BREACH_RANGE_URL = "https://api.pwnedpasswords.com/range/";

/** Asks the service for the hashes that start with `prefix`. */
export type BreachLookup = (prefix: string, signal: AbortSignal) => Promise<Response>;

export const breachLookup: BreachLookup = (prefix, signal) =>
	fetch(BREACH_RANGE_URL + prefix, {
		headers: { "Add-Padding": "true" },
		signal,
		credentials: "omit",
		referrerPolicy: "no-referrer",
		// Nothing about the checked passwords is kept on disk, not even in the browser cache.
		cache: "no-store",
	});

/** How long to wait between two questions to the service, in milliseconds. */
export const BREACH_PAUSE = 100;
/** How many times the service may ask Passky to wait before the check stops for now. */
export const BREACH_RETRIES = 4;
/** The longest wait the service may ask for, in milliseconds. */
const LONGEST_WAIT = 60_000;

const HEX = "0123456789ABCDEF";

export async function sha1Hex(text: string): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text)));
	return Array.from(digest, (byte) => HEX[byte >> 4]! + HEX[byte & 15]!).join("");
}

/** The hash ends in an answer of the service, with how often each was seen. The padding, seen 0 times, is left out. */
export function readRange(text: string): Map<string, number> {
	const counts = new Map<string, number>();
	for (const line of text.split("\n")) {
		const match = /^([0-9A-Fa-f]{35}):(\d+)\s*$/.exec(line);
		const count = match ? Number(match[2]) : 0;
		if (match && count > 0) counts.set(match[1]!.toUpperCase(), count);
	}
	return counts;
}

export class BreachCheckError extends Error {}

export interface BreachCheckOptions {
	lookup: BreachLookup;
	signal: AbortSignal;
	/** Whether to stop before the next question, such as when the vault locked. No result is saved after that. */
	stopped?: () => boolean;
	/** Called after the results of one hash start are saved. */
	changed?: () => void;
	wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
	pause?: number;
}

export function sleep(milliseconds: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted) return resolve();
		const timer = setTimeout(done, milliseconds);
		signal.addEventListener("abort", done, { once: true });
		function done() {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		}
	});
}

function retryDelay(response: Response, attempt: number): number {
	const seconds = Number(response.headers.get("Retry-After"));
	const asked = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 2000 * 2 ** attempt;
	return Math.min(asked, LONGEST_WAIT);
}

/**
 * Checks the passwords that have no result yet, one hash start at a time, and saves how often each was seen in
 * breaches into `results` (0 when never). Throws {@link BreachCheckError} when the service can not be reached, so the
 * caller can try again later. The passwords checked so far keep their results.
 */
export async function checkPasswords(passwords: Iterable<string>, results: Map<string, number>, options: BreachCheckOptions): Promise<void> {
	const { lookup, signal, stopped = () => false, changed, wait = sleep, pause = BREACH_PAUSE } = options;
	const groups = new Map<string, { password: string; suffix: string }[]>();
	for (const password of new Set(passwords)) {
		if (!password || results.has(password)) continue;
		const hash = await sha1Hex(password);
		const prefix = hash.slice(0, 5);
		groups.set(prefix, [...(groups.get(prefix) ?? []), { password, suffix: hash.slice(5) }]);
	}

	let first = true;
	for (const [prefix, group] of groups) {
		if (!first) await wait(pause, signal);
		first = false;
		if (signal.aborted || stopped()) return;

		let counts: Map<string, number> | null = null;
		for (let attempt = 0; counts === null; attempt++) {
			let response: Response;
			try {
				response = await lookup(prefix, signal);
			} catch (caught) {
				if (signal.aborted) return;
				throw new BreachCheckError("The breach check service could not be reached", { cause: caught });
			}
			if (response.ok) {
				counts = readRange(await response.text());
			} else if ((response.status === 429 || response.status === 503) && attempt < BREACH_RETRIES) {
				await wait(retryDelay(response, attempt), signal);
				if (signal.aborted || stopped()) return;
			} else {
				throw new BreachCheckError(`The breach check service answered ${response.status}`);
			}
		}

		if (signal.aborted || stopped()) return;
		for (const { password, suffix } of group) results.set(password, counts.get(suffix) ?? 0);
		changed?.();
	}
}
