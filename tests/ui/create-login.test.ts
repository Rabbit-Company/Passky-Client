import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";

import type { Account } from "../../src/core/account.ts";
import { register } from "../../src/core/connect.ts";
import { defaultGeneratorOptions } from "../../src/core/generator.ts";
import { loginAccount } from "../../src/core/login-email.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import type { CreateLoginRequest } from "../../src/extension/create-login.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { createLoginView } from "../../src/ui/views/create-login.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

setDefaultTimeout(30_000);

let server: Awaited<ReturnType<typeof startServer>>;
let account: Account;
let root: HTMLElement;
let context: Context;
let counter = 0;
let events: string[];
let request: CreateLoginRequest | null;
let outcome: "filled" | "failed";

async function until(check: () => boolean, timeout = 10_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(10);
	}
}

const field = (name: string) => root.querySelector<HTMLInputElement>(`input[name=${name}]`)!;
const submit = () => root.querySelector("form")!.requestSubmit();

beforeAll(async () => {
	if (!serverMissing) server = await startServer();
});

afterAll(async () => {
	if (!serverMissing) await server.stop();
});

beforeEach(async () => {
	if (serverMissing) return;
	counter += 1;
	events = [];
	outcome = "filled";
	request = {
		id: "x",
		host: "shop.example.com",
		website: "example.com",
		username: "alice@example.com",
		email: "",
		asks: ["email"],
		maxLength: 16,
		at: Date.now(),
	};
	account = await register(
		server.url,
		`creator${counter}`,
		`creator${counter}@example.com`,
		"correct horse battery staple",
		{ pins: new KdfPins(memoryStore()), securityKeys: null },
		{ memory: 19_456, iterations: 2, parallelism: 1 },
	);
	root = document.createElement("div");
	document.body.replaceChildren(root);
	const view = createLoginView({
		load: async () => request,
		saved: async (id) => void events.push(`saved ${id}`),
		fill: async (username, email, password) => (
			events.push(`fill ${[username, email].filter(Boolean).join("+")} ${password} ${account.entries.length}`),
			outcome
		),
		close: () => void events.push("close"),
	});
	context = await startApp(root, testPlatform(), "10.0.0", { mainView: view });
	context.setAccount(account);
	context.show({ name: "main", section: "vault" });
});

describe.skipIf(serverMissing)("creating a login for a sign-up", () => {
	test("saves first and fills the website after that", async () => {
		await until(() => field("entry-password") !== null);
		const password = field("entry-password").value;
		expect(password).toHaveLength(16);
		expect(field("entry-email").value).toBe("alice@example.com");

		submit();
		await until(() => events.includes("close"));
		const entry = account.entries[0]!;
		expect(entry).toMatchObject({ website: "example.com", username: "alice@example.com", password });
		expect(events).toEqual([`saved ${entry.id}`, `fill alice@example.com ${password} 1`, "close"]);
	});

	test("uses a passphrase when it fits the website and says why it made a password when not", async () => {
		await context.updateSettings({ generator: { ...defaultGeneratorOptions, kind: "passphrase" } });
		const show = (maxLength: number) => {
			request = { ...request!, maxLength };
			const view = createLoginView({ load: async () => request, saved: async () => undefined, fill: async () => "filled", close: () => undefined });
			root.replaceChildren(view(context));
		};
		const note = () => [...root.querySelectorAll("p")].find((p) => p.textContent?.includes("made a password instead"));

		show(16);
		await until(() => field("entry-password") !== null);
		expect(field("entry-password").value).toHaveLength(16);
		expect(note()?.hidden).toBe(false);
		expect(note()?.textContent).toContain("at most 16 characters");

		show(100);
		await until(() => field("entry-password") !== null);
		expect(field("entry-password").value).toMatch(/^[A-Z][a-z-]*\d?(-[A-Z][a-z-]*\d?)+$/);
		expect(note()?.hidden).toBe(true);
		await context.updateSettings({ generator: defaultGeneratorOptions });
	});

	test("keeps what was typed when the vault refreshes", async () => {
		await until(() => field("entry-email") !== null);
		field("entry-email").value = "bob";
		const password = field("entry-password").value;
		context.show({ name: "main", section: "vault" });
		expect(field("entry-email").value).toBe("bob");
		expect(field("entry-password").value).toBe(password);
	});

	test("keeps a username and an email when the website asks for both", async () => {
		request = { ...request!, username: "alice", asks: ["username", "email"], email: "alice@example.com" };
		const view = createLoginView({
			load: async () => request,
			saved: async () => undefined,
			fill: async (...values) => (events.push(values.slice(0, 2).join(" ")), "filled"),
			close: () => void events.push("close"),
		});
		root.replaceChildren(view(context));
		await until(() => field("entry-email") !== null);
		expect(field("entry-username").value).toBe("alice");
		submit();
		await until(() => events.includes("close"));
		expect(loginAccount(account.entries[0]!)).toEqual({ username: "alice", email: "alice@example.com" });
		expect(events).toEqual(["alice alice@example.com", "close"]);
	});

	test("fills nothing when saving fails", async () => {
		await until(() => field("entry-email") !== null);
		account.add = async () => {
			throw new Error("offline");
		};
		submit();
		await until(() => root.querySelector("[role=alert]:not([hidden])")?.textContent !== "");
		await Bun.sleep(30);
		expect(events).toEqual([]);
		expect(root.querySelector<HTMLButtonElement>("[type=submit]")!.disabled).toBe(false);
	});

	test("lets the password be copied when the website could not be filled", async () => {
		await until(() => field("entry-email") !== null);
		outcome = "failed";
		const password = field("entry-password").value;
		submit();
		await until(() => root.textContent?.includes("Your login is saved") === true);
		expect(events).not.toContain("close");
		const copied: string[] = [];
		context.copySecret = async (text) => (copied.push(text), true);
		[...root.querySelectorAll("button")].find((button) => button.textContent === "Copy password")!.click();
		expect(copied).toEqual([password]);
	});
});
