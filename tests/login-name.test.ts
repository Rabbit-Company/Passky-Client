import { describe, expect, test } from "bun:test";
import { emptyEntry, type StoredEntry } from "@rabbit-company/passky-api";

import { sortEntries } from "../src/core/account.ts";
import { withLoginApps } from "../src/core/login-apps.ts";
import { cleanLoginName, entryTitle, loginName, nameRepeatsWebsite, withLoginName } from "../src/core/login-name.ts";
import { searchEntries } from "../src/core/search.ts";

const stored = (id: number, website: string, name = "", username = "me"): StoredEntry => ({
	...emptyEntry({ website, username, password: "Secret-1", data: withLoginName("", name) }),
	id,
});

describe("the name of a login", () => {
	test("is read from the login's data and nowhere else", () => {
		expect(loginName(emptyEntry({ data: JSON.stringify({ name: "Home NAS" }) }))).toBe("Home NAS");
		expect(loginName(emptyEntry({ data: "" }))).toBe("");
		expect(loginName(emptyEntry({ data: "not json" }))).toBe("");
		expect(loginName(emptyEntry({ data: JSON.stringify({ name: 5 }) }))).toBe("");
		expect(loginName(emptyEntry({ kind: "note", data: JSON.stringify({ name: "Hidden" }) }))).toBe("");
	});

	test("is kept next to Android apps, and taken away without losing them", () => {
		const data = withLoginName(withLoginApps("", ["com.example.app"]), "  Router ");
		expect(JSON.parse(data)).toEqual({ apps: ["com.example.app"], name: "Router" });
		expect(JSON.parse(withLoginApps(data, []))).toEqual({ name: "Router" });
		expect(withLoginName(data, " ")).toBe(withLoginApps("", ["com.example.app"]));
		expect(withLoginName(withLoginName("", "Router"), "")).toBe("");
	});

	test("stays on one line and within its length", () => {
		expect(cleanLoginName(" Home\n\tNAS\u0000 ")).toBe("Home NAS");
		expect(cleanLoginName("x".repeat(150))).toHaveLength(100);
		expect(cleanLoginName("Pay\u202elap\u2066.com\u2069\u200b\ufeff")).toBe("Paylap.com");
		expect(cleanLoginName("👨\u200d👩\u200d👧 family")).toBe("👨\u200d👩\u200d👧 family");
		expect(loginName(emptyEntry({ data: JSON.stringify({ name: "\u202eevil" }) }))).toBe("evil");
	});

	test("titles the login, with the website when there is none", () => {
		expect(entryTitle(stored(1, "10.0.0.1", "Router"))).toBe("Router");
		expect(entryTitle(stored(2, "passky.org"))).toBe("passky.org");
	});

	test("is left out only when it is the website written again", () => {
		expect(nameRepeatsWebsite("passky.org", "passky.org")).toBe(true);
		expect(nameRepeatsWebsite("https://www.Passky.org/", "passky.org")).toBe(true);
		expect(nameRepeatsWebsite("vault.passky.org", "https://vault.passky.org/login")).toBe(true);
		expect(nameRepeatsWebsite("125.100.10.1:3333", "http://125.100.10.1:3333")).toBe(true);
		expect(nameRepeatsWebsite(" ", "passky.org")).toBe(true);
	});

	test("is kept when it only shares a word with the website", () => {
		expect(nameRepeatsWebsite("Passky", "vault.passky.org")).toBe(false);
		expect(nameRepeatsWebsite("Nextcloud", "https://nextcloud.example.com")).toBe(false);
		expect(nameRepeatsWebsite("Proxmox", "https://proxmox.local:8006")).toBe(false);
		expect(nameRepeatsWebsite("🏠", "http://10.0.0.1")).toBe(false);
		expect(nameRepeatsWebsite("Home NAS", "125.100.10.1:3333")).toBe(false);
	});

	test("is searched and sorted on", () => {
		const entries = [stored(1, "125.100.10.1:3333", "Zabbix"), stored(2, "10.0.0.1", "Router"), stored(3, "passky.org")];

		expect(searchEntries(entries, "rout").map((entry) => entry.id)).toEqual([2]);
		expect(searchEntries(entries, "125.100").map((entry) => entry.id)).toEqual([1]);
		expect(sortEntries([...entries]).map((entry) => entry.id)).toEqual([3, 2, 1]);
	});
});
