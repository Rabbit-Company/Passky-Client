import { ErrorCode } from "@rabbit-company/passky-api";

const limit = 50;
const longest = 500;
let entries: LoggedError[] = [];
let watching = false;
let shared: ErrorStore | null = null;
let writing: Promise<void> = Promise.resolve();

export interface LoggedError {
	time: Date;
	/** What Passky was doing, such as "Saving a passkey", when the caller knows it. */
	where: string | null;
	message: string;
}

export interface StoredError {
	time: string;
	where: string | null;
	message: string;
}

/**
 * Memory that every window of Passky can reach, such as the extension's session storage, so the
 * error log of one window also shows what failed in another (the passkey window, for example).
 */
export interface ErrorStore {
	read(): Promise<unknown>;
	write(entries: StoredError[]): Promise<void>;
}

function text(reason: unknown): string {
	const parts = [reason instanceof Error ? (reason.name === "Error" ? reason.message : `${reason.name}: ${reason.message}`) : String(reason)];
	if (reason && typeof reason === "object") {
		const { code, status, details } = reason as { code?: unknown; status?: unknown; details?: unknown };
		if (typeof code === "number") parts.push(`code ${ErrorCode[code] ?? code}`);
		else if (typeof code === "string") parts.push(`code ${code}`);
		if (typeof status === "number") parts.push(status === 0 ? "not sent" : `HTTP ${status}`);
		const field = details && typeof details === "object" ? (details as { field?: unknown }).field : undefined;
		if (typeof field === "string") parts.push(`field ${field}`);
	}
	return parts.join(" | ");
}

function stored(value: unknown): LoggedError[] {
	if (!Array.isArray(value)) return [];
	return value.flatMap((item: Partial<StoredError> | null) => {
		if (!item || typeof item.time !== "string" || typeof item.message !== "string") return [];
		const time = new Date(item.time);
		if (Number.isNaN(time.getTime())) return [];
		return [{ time, where: typeof item.where === "string" ? item.where : null, message: item.message }];
	});
}

const toStored = (entry: LoggedError): StoredError => ({ time: entry.time.toISOString(), where: entry.where, message: entry.message });

/** Writes one at a time, so two errors close together do not overwrite each other. */
function update(change: (current: LoggedError[]) => LoggedError[]): Promise<void> {
	const store = shared;
	if (!store) return Promise.resolve();
	writing = writing
		.then(async () =>
			store.write(
				change(stored(await store.read()))
					.slice(-limit)
					.map(toStored),
			),
		)
		.catch(() => undefined);
	return writing;
}

/** Keeps errors in memory that other windows can reach too. Errors recorded before are shared as well. */
export function shareErrors(store: ErrorStore | null): void {
	shared = store;
	const before = [...entries];
	if (before.length) void update((current) => [...current, ...before].sort((a, b) => a.time.getTime() - b.time.getTime()));
}

/** Keeps an error in memory for the error log and the diagnostics report. Nothing is written to disk. */
export function recordError(reason: unknown, options: { where?: string; now?: Date } = {}): void {
	const entry = { time: options.now ?? new Date(), where: options.where ?? null, message: text(reason).slice(0, longest) };
	entries.push(entry);
	if (entries.length > limit) entries.shift();
	void update((current) => [...current, entry]);
}

/** Keeps the last uncaught errors so the error log and the diagnostics report can show them. */
export function watchErrors(target: Window = window): void {
	if (watching) return;
	watching = true;
	target.addEventListener("error", (event) => recordError(event.error ?? event.message));
	target.addEventListener("unhandledrejection", (event) => recordError(event.reason));
}

/** The errors, oldest first: from every window when they are shared, otherwise from this one. */
export async function loggedErrors(): Promise<LoggedError[]> {
	const store = shared;
	if (!store) return [...entries];
	await writing;
	try {
		return stored(await store.read()).slice(-limit);
	} catch {
		return [...entries];
	}
}

/** The errors as lines of text, oldest first, for a report. */
export async function recentErrors(): Promise<string[]> {
	return (await loggedErrors()).map((entry) => `${entry.time.toISOString()} ${entry.where ? `${entry.where}: ` : ""}${entry.message}`);
}

export async function clearErrors(): Promise<void> {
	entries = [];
	await update(() => []);
}
