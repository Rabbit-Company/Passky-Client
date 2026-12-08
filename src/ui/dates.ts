import type { Settings } from "../core/settings.ts";
import { currentLanguage } from "./i18n.ts";

let dateFormat: Settings["dateFormat"] = "localized";
let timeFormat: Settings["timeFormat"] = "localized";

export function setDateFormat(format: Settings["dateFormat"]): void {
	dateFormat = format;
}

export function setTimeFormat(format: Settings["timeFormat"]): void {
	timeFormat = format;
}

function padded(value: number): string {
	return String(value).padStart(2, "0");
}

/** The date in a fixed order, or null for the language's own style. */
function fixedDate(value: Date): string | null {
	const year = String(value.getFullYear()).padStart(4, "0");
	const month = padded(value.getMonth() + 1);
	const day = padded(value.getDate());
	if (dateFormat === "year-month-day") return `${year}-${month}-${day}`;
	if (dateFormat === "day-month-year-dots") return `${day}.${month}.${year}`;
	if (dateFormat === "day-month-year-slashes") return `${day}/${month}/${year}`;
	if (dateFormat === "month-day-year") return `${month}/${day}/${year}`;
	return null;
}

const localDate = { year: "numeric", month: "short", day: "numeric" } as const;

/** The hour cycle the time format asks for, or nothing for the language's own. */
function hourCycle(): Intl.DateTimeFormatOptions {
	if (timeFormat === "24-hour") return { hourCycle: "h23" };
	if (timeFormat === "12-hour") return { hourCycle: "h12" };
	return {};
}

function parseDate(value: string | Date): Date | null {
	if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;

	const calendar = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (calendar) {
		const year = Number(calendar[1]);
		const month = Number(calendar[2]);
		const day = Number(calendar[3]);
		const parsed = new Date(year, month - 1, day, 12);
		return parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === day ? parsed : null;
	}

	const parsed = new Date(value);
	return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function formatDate(value: string | Date): string {
	const parsed = parseDate(value);
	if (!parsed) return typeof value === "string" ? value : "";
	return fixedDate(parsed) ?? parsed.toLocaleDateString(currentLanguage(), localDate);
}

export function formatDateTime(value: string | Date): string {
	if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDate(value);
	const parsed = parseDate(value);
	if (!parsed) return typeof value === "string" ? value : "";
	const time = { hour: "numeric", minute: "2-digit", ...hourCycle() } as const;
	const date = fixedDate(parsed);
	// The language's own date keeps its own joining words, such as "um" in German.
	if (!date) return parsed.toLocaleString(currentLanguage(), { ...localDate, ...time });
	return `${date} ${parsed.toLocaleTimeString(currentLanguage(), time)}`;
}

/** Only the time of day, for the example under the time format. */
export function formatTime(value: Date): string {
	return value.toLocaleTimeString(currentLanguage(), { hour: "numeric", minute: "2-digit", ...hourCycle() });
}
