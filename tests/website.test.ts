import { describe, expect, test } from "bun:test";

import { hostname, iconHost, initials, normalizeWebsite, websiteUrl } from "../src/core/website.ts";

describe("normalizeWebsite", () => {
	test.each([
		["https://www.passky.org/", "passky.org"],
		["http://passky.org//", "passky.org"],
		["  WWW.Passky.org/login  ", "Passky.org/login"],
		["android://com.example.app", "com.example.app"],
		["My Bank", "My-Bank"],
	])("%p becomes %p", (input, expected) => {
		expect(normalizeWebsite(input)).toBe(expected);
	});
});

describe("hostname", () => {
	test.each([
		["passky.org", "passky.org"],
		["https://vault.passky.org/signin?x=1", "vault.passky.org"],
		["Example.COM:8443/path", "example.com"],
		["192.168.1.1", "192.168.1.1"],
		["localhost", "localhost"],
		["http://LocalHost:3000/login", "localhost"],
	])("finds the host in %p", (input, expected) => {
		expect(hostname(input)).toBe(expected);
	});

	test.each(["My-Bank", "localhost-dev", "x'onerror='alert(1)'", "<img src=x>", "javascript:alert(1)", ""])("has none for %p", (input) => {
		expect(hostname(input)).toBeNull();
	});
});

describe("websiteUrl", () => {
	test("only builds https links for real hosts", () => {
		expect(websiteUrl("passky.org/login")).toBe("https://passky.org/login");
		expect(websiteUrl("http://example.com:8080/a")).toBe("https://example.com:8080/a");
		expect(websiteUrl("javascript:alert(1)")).toBeNull();
		expect(websiteUrl("My Bank")).toBeNull();
	});

	test("opens sites on this computer without https, as they rarely have a certificate", () => {
		expect(websiteUrl("localhost:3000/login")).toBe("http://localhost:3000/login");
	});
});

describe("initials", () => {
	test("uses the first letter of the name", () => {
		expect(initials("www.passky.org")).toBe("P");
		expect(initials("accounts.passky.org")).toBe("P");
		expect(initials("My-Bank")).toBe("M");
		expect(initials("")).toBe("?");
	});
});

describe("iconHost", () => {
	test.each([
		["https://vault.passky.org/signin", "vault.passky.org"],
		["passky.org", "passky.org"],
		["bbc.co.uk", "bbc.co.uk"],
		["example.office", "example.office"],
		["user.github.io", "user.github.io"],
	])("%p asks about %p", (input, expected) => {
		expect(iconHost(input)).toBe(expected);
	});

	test.each([
		"google",
		"localhost",
		"192.168.1.1",
		"http://[fd00::1]/",
		"nas.lan",
		"printer.router",
		"intranet.corp",
		"server.home",
		"nas.local",
		"router.home.arpa",
		"1.168.192.in-addr.arpa",
		"duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion",
		"app.internal",
		"site.test",
		"www.example",
		"thing.invalid",
		"service.alt",
		"",
	])("%p stays on this device", (input) => {
		expect(iconHost(input)).toBeNull();
	});
});
