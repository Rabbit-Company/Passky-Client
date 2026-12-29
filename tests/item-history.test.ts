import { describe, expect, test } from "bun:test";
import { MAX_ENTRY_DATA } from "@rabbit-company/passky-api";

import {
	DELETED_DAYS,
	PASSWORD_HISTORY_MAX,
	daysLeft,
	deletedAt,
	markDeleted,
	passwordHistory,
	rememberPassword,
	removedForGoodAt,
	unmarkDeleted,
	withPasswordHistory,
	withoutOwnersData,
} from "../src/core/item-history.ts";

const DAY = 24 * 60 * 60 * 1000;
const now = Date.parse("2026-03-01T10:00:00.000Z");

describe("password history", () => {
	test("adds the replaced password as the newest and keeps everything else in the data", () => {
		const data = JSON.stringify({ name: "Work", fields: [{ name: "PIN", value: "1234" }] });
		const once = rememberPassword(data, [], "First-1", "Second-2", now);

		expect(passwordHistory(once)).toEqual([{ password: "First-1", replacedAt: "2026-03-01T10:00:00.000Z" }]);
		expect(JSON.parse(once)).toMatchObject({ name: "Work", fields: [{ name: "PIN", value: "1234" }] });

		const twice = rememberPassword(once, passwordHistory(once), "Second-2", "Third-3", now + 1000);
		expect(passwordHistory(twice).map((old) => old.password)).toEqual(["Second-2", "First-1"]);
	});

	test("starts from empty data and leaves it alone when nothing changed", () => {
		expect(passwordHistory(rememberPassword("", [], "Old-1", "New-2", now)).map((old) => old.password)).toEqual(["Old-1"]);
		expect(rememberPassword("", [], "Same-1", "Same-1", now)).toBe("");
		expect(rememberPassword("", [], "", "First-1", now)).toBe("");
	});

	test("keeps at most ten, dropping the oldest", () => {
		let data = "";
		for (let index = 0; index < PASSWORD_HISTORY_MAX + 5; index += 1)
			data = rememberPassword(data, passwordHistory(data), `Password-${index}`, `Password-${index + 1}`, now + index);

		const kept = passwordHistory(data).map((old) => old.password);
		expect(kept).toHaveLength(PASSWORD_HISTORY_MAX);
		expect(kept[0]).toBe(`Password-${PASSWORD_HISTORY_MAX + 4}`);
		expect(kept.at(-1)).toBe("Password-5");
	});

	test("does not list the new password again when going back to an old one", () => {
		const data = withPasswordHistory("", [
			{ password: "B", replacedAt: new Date(now).toISOString() },
			{ password: "A", replacedAt: new Date(now - DAY).toISOString() },
		]);

		expect(passwordHistory(rememberPassword(data, passwordHistory(data), "C", "A", now + 1)).map((old) => old.password)).toEqual(["C", "B"]);
	});

	test("never makes an item larger than the server takes", () => {
		const big = "x".repeat(6000);
		const history = Array.from({ length: PASSWORD_HISTORY_MAX }, (_, index) => ({ password: `${big}${index}`, replacedAt: new Date(now).toISOString() }));
		const data = withPasswordHistory(JSON.stringify({ text: "y".repeat(MAX_ENTRY_DATA - 20_000) }), history);

		expect(data.length).toBeLessThanOrEqual(MAX_ENTRY_DATA);
		expect(passwordHistory(data).length).toBeLessThan(PASSWORD_HISTORY_MAX);
		expect(passwordHistory(data)[0]!.password).toBe(`${big}0`);
	});

	test("ignores broken records and data that is not a JSON object", () => {
		const data = JSON.stringify({
			passwordHistory: [
				{ password: "Good-1", replacedAt: "2026-01-01T00:00:00.000Z" },
				{ password: 5 },
				{ password: "", replacedAt: "2026-01-01" },
				null,
				"text",
			],
		});

		expect(passwordHistory(data).map((old) => old.password)).toEqual(["Good-1"]);
		expect(passwordHistory("not json")).toEqual([]);
		expect(rememberPassword("not json", [], "Old", "New", now)).toBe("not json");
		expect(withPasswordHistory("[1,2]", [{ password: "x", replacedAt: new Date(now).toISOString() }])).toBe("[1,2]");
	});

	test("can be cleared, which keeps the rest of the data", () => {
		const data = rememberPassword(JSON.stringify({ name: "Home" }), [], "Old-1", "New-2", now);

		expect(withPasswordHistory(data, [])).toBe(JSON.stringify({ name: "Home" }));
		expect(withPasswordHistory(rememberPassword("", [], "Old-1", "New-2", now), [])).toBe("");
	});

	test("stays with its owner when a copy of the item leaves the personal vault", () => {
		const data = markDeleted(rememberPassword(JSON.stringify({ name: "Home", fields: [{ label: "PIN", value: "4417" }] }), [], "Old-1", "New-2", now), now)!;
		expect(passwordHistory(data)).toHaveLength(1);
		expect(deletedAt(data)).toBe(now);

		const shared = withoutOwnersData(data);
		expect(JSON.parse(shared)).toEqual({ name: "Home", fields: [{ label: "PIN", value: "4417" }] });
		expect(shared).not.toContain("Old-1");

		expect(withoutOwnersData(rememberPassword("", [], "Old-1", "New-2", now))).toBe("");
		expect(withoutOwnersData("")).toBe("");
		expect(withoutOwnersData("[1,2]")).toBe("[1,2]");
	});
});

describe("Recently deleted", () => {
	test("marks an item and takes the mark away again without touching the rest", () => {
		const data = JSON.stringify({ text: "My note" });
		const marked = markDeleted(data, now)!;

		expect(deletedAt(marked)).toBe(now);
		expect(JSON.parse(marked).text).toBe("My note");
		expect(unmarkDeleted(marked)).toBe(data);
		expect(deletedAt(unmarkDeleted(marked))).toBeNull();
	});

	test("marks items with empty data, and leaves them empty when restored", () => {
		const marked = markDeleted("", now)!;

		expect(deletedAt(marked)).toBe(now);
		expect(unmarkDeleted(marked)).toBe("");
	});

	test("can not mark data that is not a JSON object, or that would grow too large", () => {
		expect(markDeleted("plain text", now)).toBeNull();
		expect(markDeleted("[]", now)).toBeNull();
		expect(markDeleted(JSON.stringify({ text: "z".repeat(MAX_ENTRY_DATA - 12) }), now)).toBeNull();
	});

	test("reads only a valid time as the mark", () => {
		expect(deletedAt("")).toBeNull();
		expect(deletedAt(JSON.stringify({ deletedAt: "yesterday" }))).toBeNull();
		expect(deletedAt(JSON.stringify({ deletedAt: 5 }))).toBeNull();
		expect(unmarkDeleted("not json")).toBe("not json");
	});

	test("counts the days until an item is removed for good, even with a wrong clock", () => {
		expect(removedForGoodAt(now)).toBe(now + DELETED_DAYS * DAY);
		expect(daysLeft(now, now)).toBe(DELETED_DAYS);
		expect(daysLeft(now, now + 1)).toBe(DELETED_DAYS);
		expect(daysLeft(now, now + 29.5 * DAY)).toBe(1);
		expect(daysLeft(now, now + 40 * DAY)).toBe(0);
		expect(daysLeft(now + 90 * DAY, now)).toBe(DELETED_DAYS);
	});
});
