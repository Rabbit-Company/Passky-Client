import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { emptyEntry, type StoredEntry } from "@rabbit-company/passky-api";

import { register } from "../src/core/connect.ts";
import { planImport } from "../src/core/import-plan.ts";
import { KdfPins } from "../src/core/kdf-pins.ts";
import { loginApps, withLoginApps } from "../src/core/login-apps.ts";
import { loginName, withLoginName } from "../src/core/login-name.ts";
import { iconHost } from "../src/core/website.ts";
import { memoryStore } from "../src/platform/storage.ts";
import { serverMissing, startServer } from "./support/server.ts";

const login = (website: string, username: string, password: string, name = "") => emptyEntry({ website, username, password, data: withLoginName("", name) });
const stored = (id: number, entry: ReturnType<typeof login>): StoredEntry => ({ ...entry, id });

describe("planning an import", () => {
	const vault = [stored(1, login("10.0.0.1", "admin", "Secret-1")), stored(2, login("passky.org", "me", "Secret-2", "Passky work"))];

	test("leaves out what the vault already has and adds the rest", () => {
		const plan = planImport(vault, [login("passky.org", "me", "Secret-2"), login("Passky.org", "me", "Secret-2"), login("passky.org", "me", "Changed")], true);

		expect(plan.add.map((entry) => entry.password)).toEqual(["Changed"]);
		expect(plan.names).toEqual([]);
		expect(plan.duplicates).toBe(2);
	});

	test("names a login the vault has without a name instead of copying it", () => {
		const plan = planImport(vault, [login("10.0.0.1", "admin", "Secret-1", "Router"), login("10.0.0.1", "admin", "Secret-1", "Other router")], true);

		expect(plan).toEqual({ add: [], names: [{ id: 1, name: "Router" }], duplicates: 1 });
	});

	test("keeps the name a login already has", () => {
		expect(planImport(vault, [login("passky.org", "me", "Secret-2", "Something else")], true)).toEqual({ add: [], names: [], duplicates: 1 });
	});

	test("does not name logins on servers that can not keep names", () => {
		expect(planImport(vault, [login("10.0.0.1", "admin", "Secret-1", "Router")], false)).toEqual({ add: [], names: [], duplicates: 1 });
	});

	test("leaves out an item the file holds twice", () => {
		const plan = planImport([], [login("a.example", "me", "x"), login("a.example", "me", "x")], true);

		expect(plan.add).toHaveLength(1);
		expect(plan.duplicates).toBe(1);
	});

	test("tells other items apart by their content", () => {
		const note = (text: string) => emptyEntry({ website: "Alarm", kind: "note", data: JSON.stringify({ text }) });
		const plan = planImport([stored(3, note("1234"))], [note("1234"), note("5678")], true);

		expect(plan.add.map((entry) => entry.data)).toEqual([JSON.stringify({ text: "5678" })]);
		expect(plan.duplicates).toBe(1);
	});
});

describe("icons", () => {
	test.each(["passky.org", "https://vault.passky.org/signin", "router.example.com"])("are looked up for %s", (website) => {
		expect(iconHost(website)).not.toBeNull();
	});

	test.each(["125.100.10.1:3333", "http://10.0.0.1/admin", "nas.local", "router.lan", "printer.home.arpa", "git.internal", "Home NAS"])(
		"are never looked up for %s",
		(website) => {
			expect(iconHost(website)).toBeNull();
		},
	);
});

let server: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
	if (!serverMissing) server = await startServer();
});

afterAll(async () => {
	if (!serverMissing) await server.stop();
});

describe.skipIf(serverMissing)("naming logins in the vault", () => {
	test("sets the name and keeps the rest of the login", async () => {
		const account = await register(
			server.url,
			"namer1",
			"namer1@example.com",
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		await account.import([{ ...login("10.0.0.1", "admin", "Secret-1"), data: withLoginApps("", ["com.example.app"]) }]);
		const [entry] = account.entries;

		await account.nameLogins([{ id: entry!.id, name: "Router" }]);

		const [named] = account.entries;
		expect(loginName(named!)).toBe("Router");
		expect(loginApps(named!.data)).toEqual(["com.example.app"]);
		expect(named).toMatchObject({ website: "10.0.0.1", username: "admin", password: "Secret-1" });
	});
});
