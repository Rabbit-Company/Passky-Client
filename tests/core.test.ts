import { describe, expect, mock, test } from "bun:test";
import type { StoredEntry } from "@rabbit-company/passky-api";

import { SecretClipboard } from "../src/core/clipboard.ts";
import {
	defaultGeneratorOptions,
	generateForLimit,
	generatedStrength,
	generatePassword,
	generateSecret,
	passphraseLimits,
	type GeneratorOptions,
} from "../src/core/generator.ts";
import { IdleTimer } from "../src/core/idle.ts";
import { KdfPins } from "../src/core/kdf-pins.ts";
import { searchEntries } from "../src/core/search.ts";
import { defaultSettings, readSettings } from "../src/core/settings.ts";
import { memoryStore } from "../src/platform/storage.ts";

const stored = (id: number, website: string, username = "me", message = "", folder = "", favorite = false): StoredEntry => ({
	id,
	website,
	username,
	password: "x",
	message,
	folder,
	favorite,
	otp: "",
	kind: "login",
	data: "",
});

describe("searchEntries", () => {
	const entries = [
		stored(1, "burrowgate.org", "octocat"),
		stored(2, "mail.rabbit-company.com", "me@example.com"),
		stored(3, "Škoda.si", "driver"),
		stored(4, "bank.example", "me", "burrowgate recovery codes"),
	];

	test("returns everything for an empty query", () => {
		expect(searchEntries(entries, "  ").map((entry) => entry.id)).toEqual([1, 2, 3, 4]);
	});

	test("ranks website matches before usernames and notes", () => {
		expect(searchEntries(entries, "burrow").map((entry) => entry.id)).toEqual([1, 4]);
		expect(searchEntries(entries, "rabbit").map((entry) => entry.id)).toEqual([2]);
		expect(searchEntries(entries, "me@example").map((entry) => entry.id)).toEqual([2]);
	});

	test("ignores case and accents", () => {
		expect(searchEntries(entries, "SKODA").map((entry) => entry.id)).toEqual([3]);
	});

	test("needs every term to match", () => {
		expect(searchEntries(entries, "burrowgate octocat").map((entry) => entry.id)).toEqual([1]);
		expect(searchEntries(entries, "burrowgate nobody")).toEqual([]);
	});
});

describe("generatePassword", () => {
	test("has every chosen kind of character, even when short", () => {
		for (let round = 0; round < 500; round += 1) {
			const password = generatePassword({ length: 8, uppercase: true, numbers: true, symbols: true });
			expect([/[a-z]/, /[A-Z]/, /\d/, /[^a-z\d]/i].every((kind) => kind.test(password))).toBe(true);
		}
	});

	test("respects length and character sets", () => {
		const password = generatePassword({
			length: 40,
			uppercase: false,
			numbers: true,
			symbols: false,
		});

		expect(password).toHaveLength(40);
		expect(password).toMatch(/^[a-z0-9]+$/);
	});

	test("keeps the length within limits", () => {
		expect(
			generatePassword({
				length: 2,
				uppercase: true,
				numbers: true,
				symbols: true,
			}),
		).toHaveLength(8);
		expect(
			generatePassword({
				length: 500,
				uppercase: true,
				numbers: true,
				symbols: true,
			}),
		).toHaveLength(100);
	});

	test("does not repeat", () => {
		expect(new Set(Array.from({ length: 200 }, () => generatePassword())).size).toBe(200);
	});
});

describe("generateSecret", () => {
	const passphrase: GeneratorOptions = { ...defaultGeneratorOptions, kind: "passphrase" };

	test("makes a password by default", () => {
		expect(generateSecret()).toHaveLength(defaultGeneratorOptions.length);
		expect(generatedStrength(defaultGeneratorOptions)).toBeNull();
	});

	test("makes a passphrase from the passphrase choices", () => {
		const value = generateSecret({ ...passphrase, separator: ".", words: 7 });
		const words = value.split(".");
		expect(words).toHaveLength(7);
		expect(words.every((word) => /^[A-Z][a-z-]+\d?$/.test(word))).toBe(true);
		expect(value.replace(/\D/g, "")).toHaveLength(1);
		expect(generateSecret({ ...passphrase, separator: " ", capitalize: false, wordNumber: false })).toMatch(/^[a-z-]+( [a-z-]+){5}$/);
	});

	test("keeps the number of words within what password fields take", () => {
		expect(generateSecret({ ...passphrase, separator: " ", words: 1 }).split(" ")).toHaveLength(passphraseLimits.min);
		expect(generateSecret({ ...passphrase, separator: " ", words: 50 }).split(" ")).toHaveLength(passphraseLimits.max);
		// The longest words, 9 letters each, with separators and the digit.
		expect(passphraseLimits.max * 9 + (passphraseLimits.max - 1) + 1).toBeLessThanOrEqual(100);
	});

	test("knows the exact strength of a passphrase", () => {
		expect(generatedStrength(passphrase)).toBeCloseTo(6 * Math.log2(7776) + Math.log2(60), 6);
		expect(generatedStrength({ ...passphrase, wordNumber: false, words: 8 })).toBeCloseTo(8 * Math.log2(7776), 6);
	});
});

describe("generateForLimit", () => {
	const passphrase: GeneratorOptions = { ...defaultGeneratorOptions, kind: "passphrase", words: 6 };

	test("keeps a passphrase that fits the website", () => {
		const generated = generateForLimit(passphrase, 100);
		expect(generated.passwordInstead).toBe(false);
		expect(generated.value.split("-").length).toBeGreaterThanOrEqual(6);
		expect(generated.strength).toBeCloseTo(generatedStrength(passphrase)!, 6);
	});

	test("makes a password when the passphrase is too long, without drawing again", () => {
		// Six words are at least 6 * 3 + 5 + 1 = 24 characters.
		const generated = generateForLimit(passphrase, 16);
		expect(generated.passwordInstead).toBe(true);
		expect(generated.value).toHaveLength(16);
		expect(generated.strength).toBeNull();
	});

	test("cuts passwords to the limit", () => {
		expect(generateForLimit({ ...defaultGeneratorOptions, length: 40 }, 20).value).toHaveLength(20);
	});
});

describe("readSettings", () => {
	test("keeps valid generator options and replaces damaged ones", () => {
		expect(
			readSettings(
				JSON.stringify({
					generator: {
						length: 16,
						uppercase: true,
						numbers: true,
						symbols: false,
					},
				}),
			).generator,
		).toEqual({ ...defaultGeneratorOptions, length: 16, uppercase: true, numbers: true, symbols: false });
		expect(
			readSettings(
				JSON.stringify({
					generator: { length: 4, uppercase: "yes", numbers: null },
				}),
			).generator,
		).toEqual(defaultSettings.generator);
		expect(readSettings(JSON.stringify({ generator: { length: 101 } })).generator.length).toBe(defaultSettings.generator.length);
		expect(readSettings(JSON.stringify({ generator: { length: 12.5 } })).generator.length).toBe(defaultSettings.generator.length);
		expect(readSettings(JSON.stringify({ generator: "x" })).generator).toEqual(defaultSettings.generator);
	});

	test("keeps valid passphrase options and makes passwords for settings saved before passphrases", () => {
		const passphrase = { kind: "passphrase", words: 8, separator: " ", capitalize: false, wordNumber: false };
		expect(readSettings(JSON.stringify({ generator: passphrase })).generator).toEqual({ ...defaultGeneratorOptions, ...passphrase } as GeneratorOptions);
		expect(readSettings(JSON.stringify({ generator: { length: 30, uppercase: true, numbers: true, symbols: true } })).generator.kind).toBe("password");
		const damaged = readSettings(JSON.stringify({ generator: { kind: "poem", words: 11, separator: "*", capitalize: "yes", wordNumber: 1 } })).generator;
		expect(damaged).toEqual(defaultGeneratorOptions);
		expect(readSettings(JSON.stringify({ generator: { words: 2 } })).generator.words).toBe(defaultGeneratorOptions.words);
	});

	test("falls back to defaults for missing or invalid values", () => {
		expect(readSettings(null)).toEqual(defaultSettings);
		expect(readSettings("not json")).toEqual(defaultSettings);
		expect(readSettings("[]")).toEqual(defaultSettings);
		expect(
			readSettings(
				JSON.stringify({
					theme: "neon",
					dateFormat: "unknown",
					timeFormat: "13-hour",
					autoLockMinutes: 7,
					websiteIcons: "yes",
					stayOnNetworkChange: "yes",
					username: "x".repeat(40),
				}),
			),
		).toEqual(defaultSettings);
	});

	test("keeps valid values", () => {
		const settings = {
			...defaultSettings,
			theme: "dark",
			dateFormat: "year-month-day",
			timeFormat: "24-hour",
			autoLockMinutes: 15,
			clipboardClearSeconds: 60,
			websiteIcons: true,
			stayOnNetworkChange: true,
			server: "https://passky.example.com",
			username: "testuser",
		};

		expect(readSettings(JSON.stringify(settings))).toEqual(settings as typeof defaultSettings);
	});
});

describe("KdfPins", () => {
	test("stores parameters per server and username", async () => {
		const pins = new KdfPins(memoryStore());
		const kdf = "$argon2id$v=19$m=65536,t=3,p=4$c29tZXJhbmRvbXNhbHQxMg";

		await pins.set("https://EU.passky.org/", "TestUser", kdf);

		expect(await pins.get("https://eu.passky.org", "testuser")).toBe(kdf);
		expect(await pins.get("https://us.passky.org", "testuser")).toBeNull();
		await pins.forget("https://eu.passky.org", "testuser");
		expect(await pins.get("https://eu.passky.org", "testuser")).toBeNull();
	});

	test("ignores stored values that are not valid parameters", async () => {
		const pins = new KdfPins(
			memoryStore({
				"kdf:https://eu.passky.org:testuser": "$argon2id$v=19$m=8,t=1,p=1$x",
			}),
		);

		expect(await pins.get("https://eu.passky.org", "testuser")).toBeNull();
	});
});

describe("SecretClipboard", () => {
	test("clears what it copied after the delay and only once", async () => {
		const platform = {
			copy: mock(async () => {}),
			clearClipboard: mock(async () => {}),
		};
		const clipboard = new SecretClipboard(platform);

		await clipboard.copy("secret", 0.02);
		await Bun.sleep(60);

		// The platform learns that this is a secret and for how long, so the system can treat it as one.
		expect(platform.copy).toHaveBeenCalledWith("secret", 0.02);
		expect(platform.clearClipboard).toHaveBeenCalledTimes(1);
		expect(platform.clearClipboard).toHaveBeenCalledWith("secret");

		await clipboard.clear();
		expect(platform.clearClipboard).toHaveBeenCalledTimes(1);
	});

	test("asks the platform to clear later as well, for when the page closes first", async () => {
		const platform = {
			copy: mock(async () => {}),
			clearClipboard: mock(async () => {}),
			backgroundClipboard: {
				enabled: async () => true,
				enable: async () => true,
				disable: async () => {},
				schedule: mock(async () => {}),
			},
		};
		await new SecretClipboard(platform).copy("secret", 30);

		expect(platform.backgroundClipboard.schedule).toHaveBeenCalledWith("secret", 30);
	});

	test("a new copy replaces the pending clear", async () => {
		const platform = {
			copy: mock(async () => {}),
			clearClipboard: mock(async () => {}),
		};
		const clipboard = new SecretClipboard(platform);

		await clipboard.copy("first", 0.02);
		await clipboard.copy("second", 0.04);
		await Bun.sleep(80);

		expect(platform.clearClipboard).toHaveBeenCalledTimes(1);
		expect(platform.clearClipboard).toHaveBeenCalledWith("second");
	});
});

describe("IdleTimer", () => {
	test("fires after inactivity and restarts on activity", async () => {
		const target = new EventTarget();
		const onIdle = mock(() => {});
		const timer = new IdleTimer(0.001, onIdle, target);

		await Bun.sleep(40);
		target.dispatchEvent(new Event("keydown"));
		expect(onIdle).toHaveBeenCalledTimes(0);
		await Bun.sleep(100);

		expect(onIdle).toHaveBeenCalledTimes(1);
		timer.stop();
	});
});
