import { describe, expect, test } from "bun:test";

import { withLoginAccount } from "../src/core/login-email.ts";
import { passkeyLinks } from "../src/core/login-passkeys.ts";

let next = 1;
const login = (website: string, username: string, email = "") => ({
	id: next++,
	kind: "login" as const,
	website,
	...withLoginAccount("", { username, email }),
});
const passkey = (website: string, username: string) => ({ id: next++, kind: "passkey" as const, website, username, data: "" });

describe("logins and their passkeys", () => {
	test("belong together on the same site with the same account name", () => {
		const github = login("https://github.com/login", "octocat");
		const key = passkey("github.com", "OctoCat");
		const other = login("github.com", "someone");
		const links = passkeyLinks([github, key, other]);
		expect(links.passkeysOf(github.id)).toEqual([key.id]);
		expect(links.loginsOf(key.id)).toEqual([github.id]);
		expect(links.passkeysOf(other.id)).toEqual([]);
	});

	test("match the email of a login that has both a username and an email", () => {
		const shop = login("shop.example.com", "alice", "alice@example.com");
		const key = passkey("example.com", "alice@example.com");
		expect(passkeyLinks([shop, key]).passkeysOf(shop.id)).toEqual([key.id]);
	});

	test("pair the only login and the only passkey of a site even when the names differ", () => {
		const bank = login("www.bank.example", "user-1234");
		const key = passkey("bank.example", "Alice Example");
		expect(passkeyLinks([bank, key]).loginsOf(key.id)).toEqual([bank.id]);

		const second = login("bank.example", "user-5678");
		expect(passkeyLinks([bank, second, key]).loginsOf(key.id)).toEqual([]);
	});

	test("never connect different sites or items that are not logins", () => {
		const github = login("github.com", "octocat");
		const elsewhere = passkey("gitlab.com", "octocat");
		const shared = passkey("github.io", "octocat");
		const page = login("octocat.github.io", "octocat");
		const note = { id: next++, kind: "note" as const, website: "github.com", username: "octocat", data: "" };
		const links = passkeyLinks([github, elsewhere, shared, page, note]);
		expect(links.passkeysOf(github.id)).toEqual([]);
		expect(links.passkeysOf(page.id)).toEqual([]);
		expect(links.loginsOf(note.id)).toEqual([]);
	});

	test("ignore items without a usable website", () => {
		const nameless = login("", "octocat");
		const key = passkey("", "octocat");
		expect(passkeyLinks([nameless, key]).passkeysOf(nameless.id)).toEqual([]);
	});
});
