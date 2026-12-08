import type { KeyValueStore } from "../platform/storage.ts";
import { defaultGeneratorOptions, generatorLimits, type GeneratorOptions } from "./generator.ts";
import { languages, type Language } from "./languages.ts";

export const themes = ["system", "light", "dark"] as const;
export const languageOptions = ["system", ...(Object.keys(languages) as Language[])] as const;
export const dateFormatOptions = ["localized", "year-month-day", "day-month-year-dots", "day-month-year-slashes", "month-day-year"] as const;
export const timeFormatOptions = ["localized", "24-hour", "12-hour"] as const;
export const autoLockOptions = [1, 5, 15, 30, 60] as const;
export const clipboardClearOptions = [15, 30, 60, 120] as const;
export const passwordAgeOptions = [0, 6, 12, 24] as const;

export interface Settings {
	theme: (typeof themes)[number];
	language: (typeof languageOptions)[number];
	dateFormat: (typeof dateFormatOptions)[number];
	timeFormat: (typeof timeFormatOptions)[number];
	autoLockMinutes: (typeof autoLockOptions)[number];
	clipboardClearSeconds: (typeof clipboardClearOptions)[number];
	websiteIcons: boolean;
	checkForUpdates: boolean;
	passwordAgeMonths: (typeof passwordAgeOptions)[number];
	server: string;
	username: string;
	generator: GeneratorOptions;
}

export const defaultSettings: Settings = {
	theme: "system",
	language: "system",
	dateFormat: "localized",
	timeFormat: "localized",
	autoLockMinutes: 5,
	clipboardClearSeconds: 30,
	websiteIcons: false,
	checkForUpdates: true,
	passwordAgeMonths: 12,
	server: "https://eu.passky.org",
	username: "",
	generator: defaultGeneratorOptions,
};

const key = "settings";

function readGenerator(value: unknown): GeneratorOptions {
	const stored = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
	const length =
		typeof stored.length === "number" && Number.isInteger(stored.length) && stored.length >= generatorLimits.min && stored.length <= generatorLimits.max
			? stored.length
			: defaultGeneratorOptions.length;
	const flag = (name: "uppercase" | "numbers" | "symbols") => (typeof stored[name] === "boolean" ? (stored[name] as boolean) : defaultGeneratorOptions[name]);

	return {
		length,
		uppercase: flag("uppercase"),
		numbers: flag("numbers"),
		symbols: flag("symbols"),
	};
}

function pick<T>(value: unknown, allowed: readonly T[], fallback: T): T {
	return allowed.includes(value as T) ? (value as T) : fallback;
}

export function readSettings(raw: string | null): Settings {
	let stored: Record<string, unknown> = {};

	try {
		const parsed: unknown = raw ? JSON.parse(raw) : {};
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) stored = parsed as Record<string, unknown>;
	} catch {}

	return {
		theme: pick(stored.theme, themes, defaultSettings.theme),
		language: pick(stored.language, languageOptions, defaultSettings.language),
		dateFormat: pick(stored.dateFormat, dateFormatOptions, defaultSettings.dateFormat),
		timeFormat: pick(stored.timeFormat, timeFormatOptions, defaultSettings.timeFormat),
		autoLockMinutes: pick(stored.autoLockMinutes, autoLockOptions, defaultSettings.autoLockMinutes),
		clipboardClearSeconds: pick(stored.clipboardClearSeconds, clipboardClearOptions, defaultSettings.clipboardClearSeconds),
		websiteIcons: typeof stored.websiteIcons === "boolean" ? stored.websiteIcons : defaultSettings.websiteIcons,
		checkForUpdates: typeof stored.checkForUpdates === "boolean" ? stored.checkForUpdates : defaultSettings.checkForUpdates,
		passwordAgeMonths: pick(stored.passwordAgeMonths, passwordAgeOptions, defaultSettings.passwordAgeMonths),
		server: typeof stored.server === "string" && stored.server.length <= 2048 ? stored.server : defaultSettings.server,
		username: typeof stored.username === "string" && stored.username.length <= 30 ? stored.username : defaultSettings.username,
		generator: readGenerator(stored.generator),
	};
}

export async function loadSettings(store: KeyValueStore): Promise<Settings> {
	return readSettings(await store.get(key));
}

export async function saveSettings(store: KeyValueStore, settings: Settings): Promise<void> {
	await store.set(key, JSON.stringify(settings));
}
