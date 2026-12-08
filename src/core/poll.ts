/**
 * Milliseconds until the next vault check: a random 30 to 60 seconds, so clients that started together, such as after
 * a server restart, spread out instead of all checking at the same moment.
 */
export function nextPollDelay(random: () => number = Math.random): number {
	return 30_000 + Math.floor(random() * 30_000);
}
