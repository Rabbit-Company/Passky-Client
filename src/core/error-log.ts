const limit = 20;
const entries: string[] = [];
let watching = false;

function text(reason: unknown): string {
	if (reason instanceof Error) return reason.name === "Error" ? reason.message : `${reason.name}: ${reason.message}`;
	return String(reason);
}

export function recordError(reason: unknown, now = new Date()): void {
	entries.push(`${now.toISOString()} ${text(reason).slice(0, 300)}`);
	if (entries.length > limit) entries.shift();
}

/** Keeps the last uncaught errors so the diagnostics report can include them. */
export function watchErrors(target: Window = window): void {
	if (watching) return;
	watching = true;
	target.addEventListener("error", (event) => recordError(event.error ?? event.message));
	target.addEventListener("unhandledrejection", (event) => recordError(event.reason));
}

export function recentErrors(): string[] {
	return [...entries];
}
