import { afterEach, expect, test } from "bun:test";

import { STALE_AFTER, syncNote, syncText, timeAgo } from "../../src/ui/components/sync-note.ts";
import { setLanguage } from "../../src/ui/i18n.ts";

const now = Date.parse("2026-12-15T12:00:00Z");
const minute = 60_000;

afterEach(() => setLanguage("en"));

test("says how long ago the vault matched the server, in the language of Passky", () => {
	expect(syncText(now - 20_000, now)).toBe("Up to date with the server");
	expect(syncText(now - 5 * minute, now)).toBe("Last updated from the server 5 minutes ago");
	expect(syncText(now - 3 * 60 * minute, now)).toBe("Last updated from the server 3 hours ago");
	expect(syncText(now - 26 * 60 * minute, now)).toBe("Last updated from the server yesterday");
	expect(syncText(now - 3 * 24 * 60 * minute, now)).toBe("Last updated from the server 3 days ago");
	setLanguage("de");
	expect(timeAgo(now - 3 * 24 * 60 * minute, now)).toBe("vor 3 Tagen");
});

test("stays hidden until the vault came from the server once, and stands out when it is old", () => {
	let syncedAt: number | null = null;
	const note = syncNote(() => syncedAt);
	expect(note.hidden).toBe(true);

	syncedAt = Date.now() - STALE_AFTER - minute;
	const old = syncNote(() => syncedAt);
	expect(old.hidden).toBe(false);
	expect(old.textContent).toBe("Last updated from the server yesterday");
	expect(old.classList.contains("text-amber-700")).toBe(true);

	syncedAt = Date.now();
	const fresh = syncNote(() => syncedAt);
	expect(fresh.textContent).toBe("Up to date with the server");
	expect(fresh.classList.contains("text-gray-500")).toBe(true);
});
