import { afterEach, describe, expect, test } from "bun:test";
import { ErrorCode, PasskyApiError } from "@rabbit-company/passky-api";

import {
	apiErrors,
	catalogs,
	describeError,
	en,
	errors,
	languages,
	passwordCount,
	resolveLanguage,
	setLanguage,
	systemLanguage,
	t,
	type PluralForms,
} from "../src/ui/i18n.ts";

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
const variants = (value: string | PluralForms) => (typeof value === "string" ? [value] : Object.values(value));
const countedKeys = ["entries", "minutes", "agentRunning", "pgpYears"];
const errorNames = Object.keys(errors).map((code) => ErrorCode[Number(code) as ErrorCode]);

afterEach(() => setLanguage("en"));

describe.each(Object.entries(catalogs))("the %s translation", (language, catalog) => {
	test("has every message and nothing else", () => {
		expect(Object.keys(catalog.messages).sort()).toEqual(Object.keys(en).sort());
	});

	test("has every error message and nothing else", () => {
		expect(Object.keys(catalog.errors).sort()).toEqual([...errorNames].sort());
		expect(Object.keys(catalog.apiErrors).sort()).toEqual(Object.keys(apiErrors).sort());
	});

	test("keeps every placeholder", () => {
		for (const [key, value] of Object.entries(catalog.messages))
			for (const text of variants(value!)) expect([key, placeholders(text)]).toEqual([key, placeholders(en[key as keyof typeof en])]);
	});

	test("gives every plural form its language needs, and only to counted texts", () => {
		const needed = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
		for (const [key, value] of Object.entries(catalog.messages)) {
			if (typeof value === "string") continue;
			expect([key, countedKeys.includes(key)]).toEqual([key, true]);
			expect([key, Object.keys(value!).sort()]).toEqual([key, [...needed].sort()]);
		}
	});

	test("has no empty texts", () => {
		for (const section of [catalog.messages, catalog.errors, catalog.apiErrors])
			for (const [key, value] of Object.entries(section)) for (const text of variants(value!)) expect([key, text.trim().length > 0]).toEqual([key, true]);
	});
});

describe("choosing the language", () => {
	test("offers a translation for every listed language", () => {
		expect(
			Object.keys(languages)
				.filter((language) => language !== "en")
				.sort(),
		).toEqual(Object.keys(catalogs).sort());
	});

	test("follows the first supported system language", () => {
		expect(systemLanguage(["fr-CA", "en-US"])).toBe("fr");
		expect(systemLanguage(["it-IT", "fr-FR"])).toBe("fr");
		expect(systemLanguage(["de-CH", "fr-CH"])).toBe("de");
		expect(systemLanguage(["it-IT"])).toBe("en");
		expect(systemLanguage([])).toBe("en");
	});

	test("uses the chosen language before the system one", () => {
		expect(resolveLanguage("fr")).toBe("fr");
		expect(resolveLanguage("en")).toBe("en");
	});
});

describe("French", () => {
	test("translates messages with their values", () => {
		setLanguage("fr");
		expect(t("lockedSubtitle", { username: "ana.novak", server: "eu.passky.org" })).toBe("ana.novak sur eu.passky.org");
		expect(document.documentElement.lang).toBe("fr");
	});

	test("counts 0 and 1 as singular like French does", () => {
		setLanguage("fr");
		expect(passwordCount(0)).toBe("0 élément");
		expect(passwordCount(1)).toBe("1 élément");
		expect(passwordCount(2)).toBe("2 éléments");
		setLanguage("en");
		expect(passwordCount(0)).toBe("0 items");
		expect(passwordCount(1)).toBe("1 item");
	});

	test("translates errors from the server and from the library", () => {
		setLanguage("fr");
		expect(describeError(new PasskyApiError("INVALID_CREDENTIALS", "Invalid credentials.", 401))).toBe(
			"Le nom d'utilisateur ou le mot de passe principal est incorrect.",
		);
		expect(describeError({ code: ErrorCode.USERNAME_TAKEN })).toBe("Ce nom d'utilisateur est déjà pris.");
		expect(describeError({ code: "SOMETHING_NEW" })).toBe("Un problème est survenu. Veuillez réessayer.");
	});
});

describe("Slovenian", () => {
	test("uses the singular, dual, few and plural forms", () => {
		setLanguage("sl");
		expect([0, 1, 2, 3, 4, 5, 101, 102, 103].map(passwordCount)).toEqual([
			"0 elementov",
			"1 element",
			"2 elementa",
			"3 elementi",
			"4 elementi",
			"5 elementov",
			"101 element",
			"102 elementa",
			"103 elementi",
		]);
	});
});

describe("missing things", () => {
	test("never fall back to the generic error", () => {
		for (const language of Object.keys(languages) as (keyof typeof languages)[]) {
			setLanguage(language);
			expect([language, describeError(new PasskyApiError("NOT_FOUND", "Not found.", 404))]).not.toEqual([language, t("errorGeneric")]);
		}
	});
});
