import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import type { Account } from "../../src/core/account.ts";
import { register } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import type { CardFill } from "../../src/platform/fill-card.ts";
import type { FillOutcome } from "../../src/platform/fill.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

const fast = { memory: 19_456, iterations: 2, parallelism: 1 };
const password = "correct horse battery staple";

setDefaultTimeout(30_000);

let server: Awaited<ReturnType<typeof startServer>>;
let counter = 0;
let root: HTMLElement;
let context: Context;
let account: Account;

async function until(check: () => boolean, timeout = 10_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

const buttonNamed = (scope: ParentNode, name: string) =>
	[...scope.querySelectorAll<HTMLButtonElement>("button")].find(
		(candidate) => candidate.textContent?.trim() === name || candidate.getAttribute("aria-label") === name,
	);
const menuItem = (label: string) =>
	[...document.querySelectorAll<HTMLButtonElement>("[role=menu] [role=menuitem]")].find((item) => item.textContent?.trim() === label);
const openDialog = () => document.querySelector<HTMLDialogElement>("dialog[open]")!;
const rowNamed = (name: string) =>
	[...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")].find((button) => button.textContent?.includes(name));

function set(scope: ParentNode, selector: string, value: string): void {
	const input = scope.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
	input.value = value;
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function confirmPassword(secret = password): Promise<void> {
	await until(() => openDialog()?.querySelector("input[name=password]") !== null);
	const prompt = openDialog();
	set(prompt, "input[name=password]", secret);
	prompt.querySelector("form")!.requestSubmit();
}

async function start(overrides: Parameters<typeof testPlatform>[0] = {}): Promise<void> {
	root = document.createElement("div");
	document.body.replaceChildren(root);
	context = await startApp(root, testPlatform(overrides), "10.0.0");
	context.setAccount(account);
	context.show({ name: "main", section: "vault" });
}

beforeAll(async () => {
	if (serverMissing) return;
	server = await startServer();
});

afterAll(async () => {
	if (serverMissing) return;
	await server.stop();
});

beforeEach(async () => {
	for (const dialog of document.querySelectorAll("dialog")) dialog.remove();
	document.querySelector("[data-menu]")?.remove();
	counter += 1;
	account = await register(
		server.url,
		`notecard${counter}`,
		`notecard${counter}@example.com`,
		password,
		{ pins: new KdfPins(memoryStore()), securityKeys: null },
		fast,
	);
});

describe.skipIf(serverMissing)("secure notes", () => {
	test("are written, saved and found by their text", async () => {
		await start();
		buttonNamed(root, "Add password")!.click();
		menuItem("Secure note")!.click();
		const dialog = openDialog();
		set(dialog, "[name=note-title]", "Home");
		set(dialog, "[name=note-text]", "Wi-Fi: correct-horse\nAlarm code: 4821");
		dialog.querySelector("form")!.requestSubmit();

		await until(() => account.entries.length === 1);
		expect(account.entries[0]).toMatchObject({ website: "Home", kind: "note" });

		const search = root.querySelector<HTMLInputElement>("input[type=search]")!;
		search.value = "alarm code";
		search.dispatchEvent(new Event("input", { bubbles: true }));
		await until(() => rowNamed("Home") !== undefined);
		rowNamed("Home")!.click();
		await until(() => root.querySelector("article")?.textContent?.includes("Alarm code: 4821") === true);
	});
});

describe.skipIf(serverMissing)("payment cards", () => {
	test("check the number and save with the brand shown in the list", async () => {
		await start();
		buttonNamed(root, "Add password")!.click();
		menuItem("Payment card")!.click();
		const dialog = openDialog();
		set(dialog, "[name=card-number]", "1234");
		dialog.querySelector("form")!.requestSubmit();
		await until(() => dialog.textContent?.includes("Enter the card number") === true);

		set(dialog, "[name=card-number]", "4242 4242 4242 4241");
		dialog.querySelector("form")!.requestSubmit();
		await until(() => dialog.textContent?.includes("does not look like a valid card number") === true);

		set(dialog, "[name=card-number]", "4242 4242 4242 4242");
		set(dialog, "[name=cardholder]", "Ana Novak");
		set(dialog, "[name=card-expiry]", "03/31");
		set(dialog, "[name=card-cvv]", "123");
		dialog.querySelector("form")!.requestSubmit();

		await until(() => account.entries.length === 1);
		expect(account.entries[0]).toMatchObject({
			website: "Visa •••• 4242",
			kind: "card",
		});
		expect(JSON.parse(account.entries[0]!.data)).toMatchObject({
			number: "4242424242424242",
			expMonth: "03",
			expYear: "2031",
			cvv: "123",
		});
	});

	test("show the number, code and PIN only after the master password", async () => {
		await account.add(
			emptyEntry({
				website: "Travel card",
				kind: "card",
				data: JSON.stringify({
					cardholder: "Ana Novak",
					number: "4242424242424242",
					expMonth: "03",
					expYear: "2031",
					cvv: "321",
					pin: "9876",
				}),
			}),
		);
		await start();
		rowNamed("Travel card")!.click();

		await until(() => root.textContent?.includes("hidden until you confirm it is you") === true);
		expect(root.querySelector("article")!.textContent).toContain("Ana Novak");
		expect(root.innerHTML).not.toContain("4242 4242 4242 4242");

		buttonNamed(root, "Show card details")!.click();
		await confirmPassword("not the master password");
		await until(() => openDialog().textContent?.includes("Master password is incorrect.") === true);
		expect(root.innerHTML).not.toContain("4242 4242 4242 4242");

		await confirmPassword();
		await until(() => root.textContent?.includes("4242 4242 4242 4242") === true);
		expect(root.textContent).toContain("Security code");
		expect(root.textContent).toContain("PIN");
		expect(root.textContent).toContain("321");
		expect(root.textContent).not.toContain("9876");
	});

	test("copy the number without spaces and hide on request or after a minute", async () => {
		await account.add(
			emptyEntry({
				website: "Travel card",
				kind: "card",
				data: JSON.stringify({ cardholder: "", number: "4242424242424242", expMonth: "03", expYear: "2031", cvv: "321", pin: "" }),
			}),
		);
		await start();
		const copied: string[] = [];
		context.copySecret = async (text) => (copied.push(text), true);
		const shown = () => root.textContent?.includes("4242 4242 4242 4242") === true;
		const show = async () => {
			buttonNamed(root, "Show card details")!.click();
			await confirmPassword();
			await until(shown);
		};
		rowNamed("Travel card")!.click();
		await until(() => buttonNamed(root, "Show card details") !== undefined);

		const setTimer = window.setTimeout;
		const minuteTimers: (() => void)[] = [];
		window.setTimeout = ((callback: () => void, delay?: number) => {
			if (delay === 60_000) minuteTimers.push(callback);
			return setTimer(callback, delay);
		}) as typeof window.setTimeout;
		try {
			await show();
			buttonNamed(root, "Copy Card number")!.click();
			await until(() => copied.length === 1);
			expect(copied).toEqual(["4242424242424242"]);

			buttonNamed(root, "Hide card details")!.click();
			expect(shown()).toBe(false);
			expect(root.textContent).not.toContain("321");

			await show();
			minuteTimers.at(-1)!();
			expect(shown()).toBe(false);
			expect(buttonNamed(root, "Show card details")).toBeDefined();
		} finally {
			window.setTimeout = setTimer;
		}
	});

	test("are marked when expired and need the master password to edit", async () => {
		await account.add(
			emptyEntry({
				website: "Old card",
				kind: "card",
				data: JSON.stringify({
					cardholder: "",
					number: "4242424242424242",
					expMonth: "01",
					expYear: "2020",
					cvv: "",
					pin: "",
				}),
			}),
		);
		await start();
		rowNamed("Old card")!.click();
		await until(() => root.textContent?.includes("This card has expired.") === true);

		buttonNamed(root, "Edit item")!.click();
		await confirmPassword();
		await until(() => openDialog()?.querySelector<HTMLInputElement>("[name=card-number]")?.value === "4242 4242 4242 4242");
	});
});

describe.skipIf(serverMissing)("filling a card from the popup", () => {
	test("is offered on pages with card fields and asks for the master password first", async () => {
		await account.add(
			emptyEntry({
				website: "Travel card",
				kind: "card",
				data: JSON.stringify({
					cardholder: "Ana Novak",
					number: "4242424242424242",
					expMonth: "03",
					expYear: "2031",
					cvv: "321",
					pin: "",
				}),
			}),
		);
		const filled: { card: CardFill; host: string }[] = [];
		const tab = {
			url: "https://shop.example.com/checkout",
			fill: async () => "filled" as FillOutcome,
			hasCardFields: async () => true,
			fillCard: async (card: CardFill, host: string) => (filled.push({ card, host }), "filled" as FillOutcome),
		};
		const closed: boolean[] = [];
		const close = window.close;
		window.close = () => void closed.push(true);

		try {
			await start({ name: "extension", currentTab: async () => tab });
			await until(() => root.querySelector("section[aria-label='Fill a card on shop.example.com']") !== null);
			const suggestion = root.querySelector("section[aria-label='Fill a card on shop.example.com']")!;
			const cardRow = suggestion.querySelector<HTMLButtonElement>("li > button")!;
			expect(cardRow.textContent).toContain("Travel card");
			cardRow.click();
			await until(() => root.querySelector("article h2")?.textContent === "Travel card");
			expect(filled).toHaveLength(0);

			buttonNamed(root, "Fill Travel card")!.click();
			await confirmPassword();
			await until(() => filled.length === 1);
			expect(filled[0]).toEqual({
				card: {
					cardholder: "Ana Novak",
					number: "4242424242424242",
					expMonth: "03",
					expYear: "2031",
					cvv: "321",
					types: ["visa", "visacard"],
				},
				host: "shop.example.com",
			});
			expect(closed).toEqual([true]);
		} finally {
			window.close = close;
		}
	});

	test("is not offered on pages without card fields", async () => {
		await account.add(
			emptyEntry({
				website: "Travel card",
				kind: "card",
				data: JSON.stringify({ number: "4242424242424242" }),
			}),
		);
		await start({
			name: "extension",
			currentTab: async () => ({
				url: "https://shop.example.com/",
				fill: async () => "filled" as FillOutcome,
				hasCardFields: async () => false,
			}),
		});
		await Bun.sleep(100);

		expect(root.querySelector("section[aria-label^='Fill a card']")).toBeNull();
	});
});
