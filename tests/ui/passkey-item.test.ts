import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { register } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { createPasskey } from "../../src/core/passkey.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import { iconPaths } from "../../src/ui/icons.generated.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

setDefaultTimeout(30_000);

let server: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
	if (serverMissing) return;
	server = await startServer();
});

afterAll(async () => {
	if (serverMissing) return;
	await server.stop();
});

const metaParts = (scope: ParentNode) =>
	[...scope.querySelectorAll("p")]
		.map((line) => [...line.querySelectorAll(":scope > span > span > .truncate")].map((part) => part.textContent))
		.filter((parts) => parts.length > 0);

async function until(check: () => boolean, timeout = 10_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

describe.skipIf(serverMissing)("passkey items", () => {
	test("are listed, filtered and shown without their private key", async () => {
		const account = await register(
			server.url,
			"passkeyitems",
			"passkeyitems@example.com",
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		const { passkey } = await createPasskey(
			{
				rp: { id: "burrowgate.org" },
				user: { id: "dXNlcg", name: "octocat" },
				challenge: "Y2hhbGxlbmdlLWNoYWxsZW5nZQ",
			},
			"https://burrowgate.org",
		);
		await account.add(
			emptyEntry({
				website: "burrowgate.org",
				username: "octocat",
				kind: "passkey",
				data: JSON.stringify(passkey),
			}),
		);
		await account.add(
			emptyEntry({
				website: "example.com",
				username: "alice",
				password: "Secret-Password-1!",
			}),
		);

		const root = document.createElement("div");
		document.body.replaceChildren(root);
		const context = await startApp(root, testPlatform(), "10.0.0");
		context.setAccount(account);
		context.show({ name: "main", section: "vault" });

		await until(() => metaParts(root).some((parts) => parts.join("|") === "Passkey|octocat"));
		const chip = [...root.querySelectorAll<HTMLButtonElement>("[role=tab]")].find((tab) => tab.textContent?.startsWith("Passkeys"))!;
		expect(chip.textContent).toContain("1");
		chip.click();
		await until(() => root.querySelectorAll("ul[role=list] > li").length === 1);

		[...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")].find((button) => button.textContent?.includes("burrowgate.org"))!.click();
		await until(() => root.textContent?.includes("The private key stays encrypted in your vault") === true);
		const article = root.querySelector("article")!;
		expect(article.textContent).toContain("octocat");
		expect(article.textContent).toContain("Created");
		expect(article.querySelector("button[aria-label='Edit item']")).toBeNull();
		expect(root.innerHTML).not.toContain(passkey.privateKey);
	});

	test("are shown on their login, and the login on them", async () => {
		const account = await register(
			server.url,
			"passkeylinks",
			"passkeylinks@example.com",
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		const { passkey } = await createPasskey(
			{ rp: { id: "burrowgate.org" }, user: { id: "dXNlcg", name: "octocat" }, challenge: "Y2hhbGxlbmdlLWNoYWxsZW5nZQ" },
			"https://burrowgate.org",
		);
		await account.add(emptyEntry({ website: "burrowgate.org", username: "octocat", kind: "passkey", data: JSON.stringify(passkey) }));
		await account.add(emptyEntry({ website: "https://burrowgate.org/login", username: "octocat", password: "Secret-Password-1!" }));

		const root = document.createElement("div");
		document.body.replaceChildren(root);
		const context = await startApp(root, testPlatform(), "10.0.0");
		context.setAccount(account);
		context.show({ name: "main", section: "vault" });

		const fingerprint = iconPaths["finger-print"][0];
		const hasFingerprint = (scope: Element) => [...scope.querySelectorAll("path")].some((path) => path.getAttribute("d") === fingerprint);
		const rows = () => [...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li > button")];
		const loginRow = () => rows().find((row) => row.textContent?.includes("burrowgate.org/login"));
		await until(() => loginRow() !== undefined);
		expect(hasFingerprint(loginRow()!.querySelector("p")!)).toBe(true);
		const passkeyRow = rows().find((row) => row.textContent?.includes("Passkey"))!;
		expect(hasFingerprint(passkeyRow.querySelector("p")!)).toBe(false);
		loginRow()!.click();

		await until(() => root.textContent?.includes("Passkey for this account") === true);
		const linked = () => [...root.querySelectorAll<HTMLButtonElement>("article li > button")];
		expect(linked()).toHaveLength(1);
		expect(linked()[0]!.textContent).toContain("octocat");
		linked()[0]!.click();

		await until(() => root.textContent?.includes("The private key stays encrypted in your vault") === true);
		expect(root.textContent).toContain("Login for this account");
		expect(linked()).toHaveLength(1);
		expect(linked()[0]!.textContent).toContain("burrowgate.org/login");
		linked()[0]!.click();
		await until(() => root.textContent?.includes("Passkey for this account") === true);
		expect(root.innerHTML).not.toContain(passkey.privateKey);
	});
});

describe.skipIf(serverMissing)("passkeys a website no longer accepts", () => {
	test("say so, and can be kept or deleted", async () => {
		const account = await register(
			server.url,
			"passkeyremoved",
			"passkeyremoved@example.com",
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		const { passkey } = await createPasskey(
			{ rp: { id: "burrowgate.org" }, user: { id: "dXNlcg", name: "octocat" }, challenge: "Y2hhbGxlbmdlLWNoYWxsZW5nZQ" },
			"https://burrowgate.org",
		);
		await account.add(
			emptyEntry({
				website: "burrowgate.org",
				username: "octocat",
				kind: "passkey",
				data: JSON.stringify({ ...passkey, siteRemovedAt: "2026-12-20T00:00:00.000Z" }),
			}),
		);

		const root = document.createElement("div");
		document.body.replaceChildren(root);
		const context = await startApp(root, testPlatform(), "10.0.0");
		context.setAccount(account);
		context.show({ name: "main", section: "vault" });
		const named = (name: string) =>
			[...root.querySelectorAll<HTMLButtonElement>("button")].find((item) => (item.getAttribute("aria-label") ?? item.textContent)?.trim() === name);

		await until(() => root.querySelector('[aria-label="No longer accepted by the website"]') !== null);
		[...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")].find((row) => row.textContent?.includes("burrowgate.org"))!.click();
		await until(() => root.querySelector("[data-site-removed]") !== null);
		expect(root.querySelector("[data-site-removed]")!.textContent).toContain("burrowgate.org says it no longer accepts this passkey");

		named("Keep it")!.click();
		await until(() => root.querySelector("[data-site-removed]") === null);
		expect(JSON.parse(account.entries[0]!.data)).not.toHaveProperty("siteRemovedAt");
		expect(JSON.parse(account.entries[0]!.data).privateKey).toBe(passkey.privateKey);
	});
});
