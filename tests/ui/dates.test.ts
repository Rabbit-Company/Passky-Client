import { afterEach, expect, test } from "bun:test";

import { formatDate, formatDateTime, formatTime, setDateFormat, setTimeFormat } from "../../src/ui/dates.ts";
import { setLanguage } from "../../src/ui/i18n.ts";

// Chrome and Bun on Linux and Windows join a date and a time with a comma. WebKit and Bun on macOS use Apple's ICU,
// which writes "at" in English. Both are the local style, so a test takes either.
function dateAndTime(date: string, time: string): RegExp {
	const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`^${escape(date)}(?:,| at) ${escape(time)}$`);
}

afterEach(() => {
	setLanguage("en");
	setDateFormat("localized");
	setTimeFormat("localized");
});

test("calendar dates and event times use the same local date style", () => {
	setLanguage("en");
	expect(formatDate("2026-12-08")).toBe("Dec 8, 2026");
	expect(formatDateTime(new Date(2026, 11, 8, 13, 6, 45))).toMatch(dateAndTime("Dec 8, 2026", "1:06 PM"));
	expect(formatDateTime("2026-12-08")).toBe("Dec 8, 2026");
});

test("dates follow the selected Passky language", () => {
	setLanguage("en");
	const english = formatDate("2026-12-08");
	setLanguage("de");
	expect(formatDate("2026-12-08")).not.toBe(english);
});

test("fixed date orders do not depend on the language", () => {
	const local = new Date(2026, 9, 15, 14, 43, 23);
	setDateFormat("year-month-day");
	expect(formatDate(local)).toBe("2026-10-15");
	expect(formatDate("2026-10-15")).toBe("2026-10-15");
	expect(formatDateTime("2026-10-15")).toBe("2026-10-15");
	setDateFormat("day-month-year-dots");
	expect(formatDate(local)).toBe("15.10.2026");
	setDateFormat("day-month-year-slashes");
	expect(formatDate(local)).toBe("15/10/2026");
	setDateFormat("month-day-year");
	expect(formatDate(local)).toBe("10/15/2026");
	setLanguage("de");
	expect(formatDate(local)).toBe("10/15/2026");
});

test("the time format can drop AM and PM from English, or add them to German", () => {
	const local = new Date(2026, 9, 15, 14, 43, 23);
	setTimeFormat("24-hour");
	expect(formatDateTime(local)).toMatch(dateAndTime("Oct 15, 2026", "14:43"));
	expect(formatTime(local)).toBe("14:43");
	setDateFormat("year-month-day");
	expect(formatDateTime(local)).toBe("2026-10-15 14:43");
	setTimeFormat("12-hour");
	setLanguage("de");
	expect(formatDateTime(local)).toBe("2026-10-15 2:43 PM");
	setTimeFormat("localized");
	expect(formatDateTime(local)).toBe("2026-10-15 14:43");
});

test("invalid calendar dates stay visible without becoming another day", () => {
	expect(formatDate("2026-02-31")).toBe("2026-02-31");
});
