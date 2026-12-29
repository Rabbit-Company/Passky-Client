/**
 * Milliseconds until the next vault check: a random 15 to 30 seconds, so clients that started together, such as after
 * a server restart, spread out instead of all checking at the same moment.
 */
export function nextPollDelay(random: () => number = Math.random): number {
	return 15_000 + Math.floor(random() * 15_000);
}

/** A check when Passky comes back to the front waits this long after the last one, so quick switches send nothing. */
export const RETURN_CHECK_AFTER = 5_000;

/** A local vault looks at the storage it syncs with this often while Passky is shown. One look is one small request. */
export const STORAGE_CHECK_EVERY = 60_000;

/** Whether coming back to the front should check the vault now. */
export function checkOnReturn(lastCheck: number, now: number = Date.now()): boolean {
	return now - lastCheck >= RETURN_CHECK_AFTER;
}
