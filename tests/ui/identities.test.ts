import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import type { Account } from "../../src/core/account.ts";
import { register } from "../../src/core/connect.ts";
import { identityData, readIdentity } from "../../src/core/identities.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import type { IdentityFill } from "../../src/platform/fill-identity.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

setDefaultTimeout(30_000);

let server: Awaited<ReturnType<typeof startServer>>;
let counter = 0;
let root: HTMLElement;
let account: Account;

async function until(check: () => boolean): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > 10_000) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

const buttonNamed = (name: string) =>
	[...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === name || item.getAttribute("aria-label") === name)!;
const dialog = () => document.querySelector<HTMLDialogElement>("dialog[open]")!;
const row = (name: string) => [...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")].find((item) => item.textContent?.includes(name))!;
const set = (name: string, value: string) => {
	const field = dialog().querySelector<HTMLInputElement | HTMLSelectElement>(`[name=${name}]`)!;
	field.value = value;
	field.dispatchEvent(new Event("change", { bubbles: true }));
};

async function start(overrides: Parameters<typeof testPlatform>[0] = {}): Promise<void> {
	root = document.createElement("div");
	document.body.replaceChildren(root);
	const context = await startApp(root, testPlatform(overrides), "10.0.0");
	context.setAccount(account);
	context.show({ name: "main", section: "vault" });
}

beforeAll(async () => {
	if (!serverMissing) server = await startServer();
});

afterAll(async () => {
	if (!serverMissing) await server.stop();
});

beforeEach(async () => {
	if (serverMissing) return;
	for (const open of document.querySelectorAll("dialog")) open.remove();
	document.querySelector("[data-menu]")?.remove();
	counter += 1;
	account = await register(
		server.url,
		`identity${counter}`,
		`identity${counter}@example.com`,
		"correct horse battery staple",
		{ pins: new KdfPins(memoryStore()), securityKeys: null },
		{ memory: 19_456, iterations: 2, parallelism: 1 },
	);
});

describe.skipIf(serverMissing)("identities in the vault", () => {
	test("are added, shown with hidden document numbers, and edited", async () => {
		await start();
		buttonNamed("Add password").click();
		[...document.querySelectorAll<HTMLButtonElement>("[role=menuitem]")].find((item) => item.textContent?.trim() === "Identity")!.click();
		dialog().querySelector("form")!.requestSubmit();
		await until(() => dialog().textContent?.includes("Enter at least a name or an address.") === true);

		set("firstName", "Ana");
		set("lastName", "Novak");
		set("address1", "Slovenska cesta 12a");
		set("city", "Ljubljana");
		set("postalCode", "1000");
		set("country", "SI");
		set("passport", "PB1234567");
		dialog().querySelector("form")!.requestSubmit();
		await until(() => account.entries.length === 1);
		expect(account.entries[0]).toMatchObject({ kind: "identity", website: "Ana Novak" });

		await until(() => row("Ana Novak") !== undefined);
		expect(row("Ana Novak").textContent).toContain("Slovenska cesta 12a, Ljubljana");
		row("Ana Novak").click();
		await until(() => root.querySelector("article") !== null);
		const detail = root.querySelector("article")!;
		expect(detail.textContent).toContain("Slovenska cesta 12a\n1000 Ljubljana\nSlovenia");
		expect(detail.textContent).toContain("Passport number");
		expect(detail.textContent).not.toContain("PB1234567");

		buttonNamed("Edit item").click();
		await until(() => dialog() !== null);
		expect(dialog().querySelector<HTMLSelectElement>("[name=country]")!.value).toBe("SI");
		const passport = dialog().querySelector<HTMLInputElement>("[name=passport]")!;
		expect(passport.type).toBe("password");
		expect(passport.autocomplete).toBe("off");
		expect(passport.value).toBe("PB1234567");
		passport.parentElement!.querySelector("button")!.click();
		expect(passport.type).toBe("text");
		passport.parentElement!.querySelector("button")!.click();
		expect(passport.type).toBe("password");
		set("identity-name", "Home");
		set("city", "Maribor");
		dialog().querySelector("form")!.requestSubmit();
		await until(() => account.entries[0]!.website === "Home");
		expect(readIdentity(account.entries[0]!.data)).toMatchObject({ city: "Maribor", country: "SI", passport: "PB1234567" });
	});

	test("of a type from a newer Passky are shown without being changed", async () => {
		await account.add(emptyEntry({ website: "Home Wi-Fi", kind: "wifi-network", data: "{}" }));
		await start();
		expect(row("Home Wi-Fi").textContent).toContain("Item from a newer Passky");
		row("Home Wi-Fi").click();
		await until(() => root.textContent?.includes("Update Passky to see it.") === true);
		expect(root.querySelector("article [aria-label='Edit item']")).toBeNull();
		expect(root.querySelector("article [aria-label='Delete']")).not.toBeNull();
	});

	test("are filled from the popup on pages that ask for one", async () => {
		await account.add(emptyEntry({ website: "Home", kind: "identity", data: identityData({ firstName: "Ana", country: "SI", passport: "PB1234567" }) }));
		const filled: { identity: IdentityFill; host: string }[] = [];
		const close = window.close;
		window.close = () => undefined;
		try {
			await start({
				name: "extension",
				currentTab: async () => ({
					url: "https://shop.example.com/checkout",
					fill: async () => "filled" as const,
					hasIdentityFields: async () => true,
					fillIdentity: async (identity: IdentityFill, host: string) => (filled.push({ identity, host }), "filled" as const),
				}),
			});
			await until(() => root.querySelector("section[aria-label='Fill an identity on shop.example.com']") !== null);
			buttonNamed("Fill Home").click();
			await until(() => filled.length === 1);
			expect(filled[0]).toMatchObject({ host: "shop.example.com", identity: { firstName: "Ana", country: "SI", countryNames: ["SVN"] } });
			expect(JSON.stringify(filled)).not.toContain("PB1234567");
			const suggestion = root.querySelector("section[aria-label='Fill an identity on shop.example.com']")!;
			const identityRow = suggestion.querySelector<HTMLButtonElement>("li > button")!;
			expect(identityRow.textContent).toContain("Home");
			identityRow.click();
			await until(() => root.querySelector("article h2")?.textContent === "Home");
			expect(filled).toHaveLength(1);
		} finally {
			window.close = close;
		}
	});
});
