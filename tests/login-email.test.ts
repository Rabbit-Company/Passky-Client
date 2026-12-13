import { describe, expect, test } from "bun:test";
import { emptyEntry, type StoredEntry } from "@rabbit-company/passky-api";

import { loginApps } from "../src/core/login-apps.ts";
import { accountNamesOf, loginAccount, withLoginAccount } from "../src/core/login-email.ts";
import { loginName, withLoginName } from "../src/core/login-name.ts";
import { searchEntries } from "../src/core/search.ts";

const login = (username: string, email: string, data = "") =>
	emptyEntry({ website: "passky.org", password: "Secret-1", ...withLoginAccount(data, { username, email }) });

describe("the username and email of a login", () => {
	test("keep a lone value in the username, so older apps and exports still find it", () => {
		expect(login("alice", "")).toMatchObject({ username: "alice", data: "" });
		expect(login("", "alice@example.com")).toMatchObject({ username: "alice@example.com", data: "" });
		expect(login("alice@example.com", "alice@example.com")).toMatchObject({ username: "alice@example.com", data: "" });
		expect(login("alice", " alice@example.com ")).toMatchObject({ username: "alice", data: JSON.stringify({ email: "alice@example.com" }) });
		expect(login("", "").username).toBe("");
	});

	test("show an email saved before there was an email field as the email", () => {
		expect(loginAccount(emptyEntry({ username: "alice@example.com" }))).toEqual({ username: "", email: "alice@example.com" });
		expect(loginAccount(emptyEntry({ username: "alice" }))).toEqual({ username: "alice", email: "" });
		expect(loginAccount(emptyEntry({ username: "@alice" }))).toEqual({ username: "@alice", email: "" });
		expect(loginAccount(login("alice", "alice@example.com"))).toEqual({ username: "alice", email: "alice@example.com" });
		expect(loginAccount(login("work@example.com", "alice@example.com"))).toEqual({ username: "work@example.com", email: "alice@example.com" });
		expect(loginAccount(emptyEntry({ username: "alice", data: JSON.stringify({ email: 5 }) }))).toEqual({ username: "alice", email: "" });
	});

	test("leave the name and the apps of the login alone", () => {
		const data = withLoginName(JSON.stringify({ apps: ["com.example.app"] }), "Shop");
		const entry = login("alice", "alice@example.com", data);
		expect([loginName(entry), loginApps(entry.data)]).toEqual(["Shop", ["com.example.app"]]);
		expect(login("alice", "", entry.data).data).toBe(data);
	});

	test("both find the login", () => {
		const entry = { ...login("alice", "mail@rabbitpay.net"), id: 1 } as StoredEntry;
		expect(accountNamesOf(entry)).toEqual(["alice", "mail@rabbitpay.net"]);
		for (const query of ["alice", "rabbitpay"]) expect(searchEntries([entry], query)).toEqual([entry]);
		expect(searchEntries([entry], "bob")).toEqual([]);
	});
});
