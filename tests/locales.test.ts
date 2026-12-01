import { afterEach, describe, expect, test } from "bun:test";
import { ErrorCode, PasskyApiError } from "@rabbit-company/passky-api";

import { apiErrors, catalogs, describeError, en, errors, languages, passwordCount, resolveLanguage, setLanguage, systemLanguage, t } from "../src/ui/i18n.ts";

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
const errorNames = Object.keys(errors).map((code) => ErrorCode[Number(code) as ErrorCode]);

afterEach(() => setLanguage("en"));

describe.each(Object.entries(catalogs))("the %s translation", (_language, catalog) => {
	test("has every message and nothing else", () => {
		expect(Object.keys(catalog.messages).sort()).toEqual(Object.keys(en).sort());
	});

	test("has every error message and nothing else", () => {
		expect(Object.keys(catalog.errors).sort()).toEqual([...errorNames].sort());
		expect(Object.keys(catalog.apiErrors).sort()).toEqual(Object.keys(apiErrors).sort());
	});

	test("keeps every placeholder", () => {
		for (const [key, text] of Object.entries(catalog.messages)) expect([key, placeholders(text!)]).toEqual([key, placeholders(en[key as keyof typeof en])]);
	});

	test("has no empty texts", () => {
		for (const section of [catalog.messages, catalog.errors, catalog.apiErrors])
			for (const [key, text] of Object.entries(section)) expect([key, text!.trim().length > 0]).toEqual([key, true]);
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
