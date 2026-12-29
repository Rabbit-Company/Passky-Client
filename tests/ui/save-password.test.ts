import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import type { Account } from "../../src/core/account.ts";
import { register } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import { saveChoice, savePasswordView, type SavePasswordRequest } from "../../src/ui/views/save-password.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

setDefaultTimeout(30_000);

let server: Awaited<ReturnType<typeof startServer>>;
let counter = 0;
let root: HTMLElement;
let account: Account;
let events: string[];

async function until(check: () => boolean, timeout = 10_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

const buttonNamed = (name: string) => [...root.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent?.trim() === name);

async function offer(request: SavePasswordRequest): Promise<void> {
	const channel = {
		request,
		saved: async () => void events.push("saved"),
		done: () => void events.push("done"),
		cancel: () => void events.push("cancel"),
	};
	root = document.createElement("div");
	document.body.replaceChildren(root);
	const context = await startApp(root, testPlatform(), "10.0.0", { mainView: (current) => savePasswordView(current, channel) });
	context.setAccount(account);
	context.show({ name: "main", section: "vault" });
}

const login = (fields: Partial<ReturnType<typeof emptyEntry>>) => ({
	...emptyEntry({ website: "github.com", username: "alex", password: "old" }),
	id: 1,
	...fields,
});

describe("what Passky offers for a login the system wants to save", () => {
	const request = { domain: "github.com", username: "alex", password: "new" };

	test("nothing when the login is already in the vault", () => {
		expect(saveChoice([login({ password: "new" }) as never], request)).toEqual({ kind: "saved" });
	});

	test("an update when the account has another password on this website", () => {
		const entry = login({ website: "https://www.github.com/login", username: "Alex" });
		expect(saveChoice([entry as never], request)).toEqual({ kind: "update", entry: entry as never });
	});

	test("a new login for another account or another website", () => {
		expect(saveChoice([login({ username: "sam" }) as never, login({ website: "gitlab.com" }) as never], request)).toEqual({ kind: "new" });
	});
});

beforeAll(async () => {
	if (serverMissing) return;
	server = await startServer();
});

afterAll(async () => {
	if (serverMissing) return;
	await server.stop();
});

beforeEach(async () => {
	if (serverMissing) return;
	events = [];
	counter += 1;
	account = await register(
		server.url,
		`saveuser${counter}`,
		`save${counter}@example.com`,
		"correct horse battery staple",
		{ pins: new KdfPins(memoryStore()), securityKeys: null },
		{ memory: 19_456, iterations: 2, parallelism: 1 },
	);
});

describe.skipIf(serverMissing)("saving a login from iOS AutoFill", () => {
	test("saves a new login and tells the system", async () => {
		await offer({ domain: "github.com", username: "alex", password: "Tr0ub4dor&3xyz" });
		await until(() => root.textContent?.includes("Save this login?") === true);
		expect(root.textContent).toContain("Keep the login for alex on github.com in Passky.");
		buttonNamed("Save login")!.click();
		await until(() => events.includes("done"));

		expect(events).toEqual(["saved", "done"]);
		expect(account.entries).toHaveLength(1);
		expect(account.entries[0]).toMatchObject({ kind: "login", website: "github.com", username: "alex", password: "Tr0ub4dor&3xyz" });
	});

	test("puts the new password in place of the old one", async () => {
		await account.add(emptyEntry({ website: "github.com", username: "alex", password: "old password" }));
		await offer({ domain: "github.com", username: "alex", password: "new password" });
		await until(() => buttonNamed("Update password") !== undefined);
		expect(root.textContent).toContain("Update the password?");
		buttonNamed("Update password")!.click();
		await until(() => events.includes("done"));

		expect(account.entries).toHaveLength(1);
		expect(account.entries[0]!.password).toBe("new password");
	});

	test("answers at once when the vault has the login already", async () => {
		await account.add(emptyEntry({ website: "github.com", username: "alex", password: "same password" }));
		await offer({ domain: "github.com", username: "alex", password: "same password" });
		await until(() => events.includes("done"));

		expect(events).toEqual(["saved", "done"]);
		expect(buttonNamed("Save login")).toBeUndefined();
		expect(account.entries).toHaveLength(1);
	});

	test("saves nothing when the user says not now", async () => {
		await offer({ domain: "github.com", username: "alex", password: "Tr0ub4dor&3xyz" });
		await until(() => buttonNamed("Not now") !== undefined);
		buttonNamed("Not now")!.click();

		expect(events).toEqual(["cancel"]);
		expect(account.entries).toHaveLength(0);
	});
});
