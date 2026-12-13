import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { emptyEntry, type Entry } from "@rabbit-company/passky-api";

import type { Account } from "../../src/core/account.ts";
import { cardData, noteData, readCard } from "../../src/core/cards.ts";
import { register } from "../../src/core/connect.ts";
import { customFields, withCustomFields } from "../../src/core/custom-fields.ts";
import { identityData } from "../../src/core/identities.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { generateSshKey } from "../../src/core/ssh.ts";
import { ssoData } from "../../src/core/sso.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { formatDate } from "../../src/ui/dates.ts";
import { editCard } from "../../src/ui/views/note-card.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

setDefaultTimeout(30_000);

let server: Awaited<ReturnType<typeof startServer>>;
let counter = 0;
let root: HTMLElement;
let account: Account;
let context: Context;

async function until(check: () => boolean): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > 10_000) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

const dialog = () => document.querySelector<HTMLDialogElement>("dialog[open]")!;
const buttonNamed = (scope: ParentNode, name: string) =>
	[...scope.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === name || item.getAttribute("aria-label") === name)!;
const rows = () => [...dialog().querySelectorAll<HTMLElement>("[role=group][aria-label='Custom field']")];
const part = (row: HTMLElement, name: string) => row.querySelector<HTMLInputElement>(`[name=${name}]`)!;

function addField(name: string, value: string, hidden: boolean): void {
	buttonNamed(dialog(), "Add field").click();
	const row = rows().at(-1)!;
	part(row, "field-name").value = name;
	part(row, "field-value").value = value;
	if (hidden) part(row, "field-hidden").click();
}

async function open(name: string): Promise<HTMLElement> {
	[...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")].find((item) => item.textContent?.includes(name))!.click();
	await until(() => root.querySelector("article") !== null);
	return root.querySelector("article")!;
}

/** Cards and keys ask who is there first. */
async function editor(): Promise<HTMLDialogElement> {
	await until(() => !!dialog());
	const prompt = dialog();
	const secret = prompt.querySelector<HTMLInputElement>("input[name=password]");
	if (!secret || buttonNamed(prompt, "Add field")) return prompt;
	secret.value = "correct horse battery staple";
	prompt.querySelector("form")!.requestSubmit();
	await until(() => !!dialog() && !!buttonNamed(dialog(), "Add field"));
	return dialog();
}

async function save(check: () => boolean): Promise<void> {
	dialog().querySelector("form")!.requestSubmit();
	await until(() => check() && !dialog());
}

beforeAll(async () => {
	if (!serverMissing) server = await startServer();
});

afterAll(async () => {
	if (!serverMissing) await server.stop();
});

beforeEach(async () => {
	if (serverMissing) return;
	for (const item of document.querySelectorAll("dialog")) item.remove();
	counter += 1;
	account = await register(
		server.url,
		`fields${counter}`,
		`fields${counter}@example.com`,
		"correct horse battery staple",
		{ pins: new KdfPins(memoryStore()), securityKeys: null },
		{ memory: 19_456, iterations: 2, parallelism: 1 },
	);
	root = document.createElement("div");
	document.body.replaceChildren(root);
	context = await startApp(root, testPlatform(), "10.0.0");
	context.setAccount(account);
});

const items: [string, Partial<Entry> & { website: string }][] = [
	["login", { website: "passky.org", username: "ana", password: "Secret-1", data: '{"name":"Item"}' }],
	["SSO login", { website: "Item", kind: "note", data: ssoData("Google") }],
	["note", { website: "Item", kind: "note", data: noteData("Text") }],
	["card", { website: "Item", kind: "card", data: cardData({ ...readCard(""), number: "4242424242424242" }) }],
	["identity", { website: "Item", kind: "identity", data: identityData({ firstName: "Ana" }) }],
	["SSH key", { website: "Item", kind: "ssh-key", data: JSON.stringify({ publicKey: "", privateKey: "" }) }],
];

describe.skipIf(serverMissing)("custom fields", () => {
	test.each(items)("are added to a %s, shown, changed and removed", async (kind, item) => {
		if (kind === "SSH key") {
			const { publicKey, privateKey } = await generateSshKey("test", "ecdsa-p384");
			item = { ...item, data: JSON.stringify({ publicKey, privateKey }) };
		}
		await account.add(emptyEntry(item));
		const before = JSON.parse(account.entries[0]!.data) as object;
		const edit = kind === "login" ? "Edit password" : kind === "SSO login" ? "Edit SSO login" : "Edit item";
		const read = () => customFields(account.entries[0]!.data);
		context.show({ name: "main", section: "vault" });

		await open("Item");
		buttonNamed(root, edit).click();
		await editor();
		expect(rows()).toHaveLength(0);
		addField("Member number", "M-4821", false);
		addField("Door code", "7395", true);
		expect(part(rows()[0]!, "field-value").type).toBe("text");
		expect(part(rows()[1]!, "field-value").type).toBe("password");
		// An empty one is not saved.
		buttonNamed(dialog(), "Add field").click();
		await save(() => read().length === 2);
		expect(read()).toEqual([
			{ name: "Member number", value: "M-4821", hidden: false },
			{ name: "Door code", value: "7395", hidden: true },
		]);
		expect(JSON.parse(account.entries[0]!.data)).toMatchObject(before);

		await until(() => root.querySelector("article")?.textContent?.includes("M-4821") === true);
		const article = root.querySelector("article")!;
		expect(article.textContent).toContain("Door code");
		expect(article.textContent).not.toContain("7395");

		buttonNamed(root, edit).click();
		await editor();
		expect(rows()).toHaveLength(2);
		part(rows()[1]!, "field-value").value = "1234";
		buttonNamed(rows()[0]!, "Remove field").click();
		await save(() => read().length === 1);
		expect(read()).toEqual([{ name: "Door code", value: "1234", hidden: true }]);
	});

	test("with several lines keep them in the editor", async () => {
		await account.add(
			emptyEntry({ website: "Item", kind: "note", data: withCustomFields(noteData("Text"), [{ name: "Codes", value: "one\ntwo", hidden: false }]) }),
		);
		context.show({ name: "main", section: "vault" });
		await open("Item");
		buttonNamed(root, "Edit item").click();
		await editor();
		part(rows()[0]!, "field-name").value = "Backup codes";
		await save(() => customFields(account.entries[0]!.data)[0]!.name === "Backup codes");
		expect(customFields(account.entries[0]!.data)[0]!.value).toBe("one\ntwo");
	});

	test("can be dates and text with several lines, and changing the type back loses nothing", async () => {
		await account.add(emptyEntry({ website: "Item", kind: "note", data: noteData("Text") }));
		context.show({ name: "main", section: "vault" });
		await open("Item");
		buttonNamed(root, "Edit item").click();
		await editor();
		const choose = (index: number, type: string) => {
			const select = rows()[index]!.querySelector<HTMLSelectElement>("[name=field-type]")!;
			select.value = type;
			select.dispatchEvent(new Event("change", { bubbles: true }));
		};
		const value = (index: number) => part(rows()[index]!, "field-value");

		addField("Codes", "", false);
		choose(0, "multiline");
		expect(value(0).tagName).toBe("TEXTAREA");
		value(0).value = "one\ntwo";
		choose(0, "text");
		expect(value(0).value).toBe("one two");
		choose(0, "date");
		expect(value(0).value).toBe("");
		choose(0, "multiline");
		expect(value(0).value).toBe("one\ntwo");

		addField("Renewal", "", true);
		choose(1, "date");
		expect(value(1).type).toBe("date");
		value(1).value = "2030-01-31";

		await save(() => customFields(account.entries[0]!.data).length === 2);
		expect(customFields(account.entries[0]!.data)).toEqual([
			{ name: "Codes", value: "one\ntwo", hidden: false, type: "multiline" },
			{ name: "Renewal", value: "2030-01-31", hidden: true, type: "date" },
		]);
		await until(() => root.querySelector("article")?.textContent?.includes("Renewal") === true);
		const article = root.querySelector("article")!;
		expect(article.textContent).not.toContain(formatDate("2030-01-31"));
		buttonNamed(article, "Show").click();
		expect(article.textContent).toContain(formatDate("2030-01-31"));
	});

	test("keeps hidden multiline values masked while editing", async () => {
		await account.add(
			emptyEntry({ website: "Item", kind: "note", data: withCustomFields(noteData("Text"), [{ name: "Recovery codes", value: "alpha\nbeta", hidden: true }]) }),
		);
		context.show({ name: "main", section: "vault" });
		await open("Item");
		buttonNamed(root, "Edit item").click();
		await editor();
		const row = rows()[0]!;
		const value = row.querySelector<HTMLTextAreaElement>("textarea[name=field-value]")!;
		expect(value.hidden).toBe(true);
		expect(value.style.display).toBe("none");
		buttonNamed(row, "Show").click();
		expect(value.hidden).toBe(false);
		expect(value.value).toBe("alpha\nbeta");
		value.value = "gamma\ndelta";
		buttonNamed(row, "Hide").click();
		expect(value.hidden).toBe(true);
		part(row, "field-hidden").click();
		expect(value.hidden).toBe(false);
		part(row, "field-hidden").click();
		expect(value.hidden).toBe(true);
		await save(() => customFields(account.entries[0]!.data)[0]!.value === "gamma\ndelta");
		expect(customFields(account.entries[0]!.data)[0]!.hidden).toBe(true);
	});

	test("keeps a hidden date masked and hidden after saving", async () => {
		await account.add(
			emptyEntry({ website: "Item", kind: "note", data: withCustomFields(noteData("Text"), [{ name: "Private date", value: "2030-01-31", hidden: true }]) }),
		);
		context.show({ name: "main", section: "vault" });
		await open("Item");
		buttonNamed(root, "Edit item").click();
		await editor();
		const row = rows()[0]!;
		const kind = row.querySelector<HTMLSelectElement>("[name=field-type]")!;
		kind.value = "date";
		kind.dispatchEvent(new Event("change", { bubbles: true }));
		const value = row.querySelector<HTMLInputElement>("input[name=field-value]")!;
		expect(value.type).toBe("date");
		expect(value.hidden).toBe(true);
		buttonNamed(row, "Show").click();
		expect(value.value).toBe("2030-01-31");
		value.blur();
		expect(value.hidden).toBe(true);
		await save(() => customFields(account.entries[0]!.data)[0]?.type === "date");
		expect(customFields(account.entries[0]!.data)[0]).toEqual({ name: "Private date", value: "2030-01-31", hidden: true, type: "date" });
	});

	test("masks a new hidden multiline value after editing", async () => {
		await account.add(emptyEntry({ website: "Item", kind: "note", data: noteData("Text") }));
		context.show({ name: "main", section: "vault" });
		await open("Item");
		buttonNamed(root, "Edit item").click();
		await editor();
		buttonNamed(dialog(), "Add field").click();
		const row = rows()[0]!;
		part(row, "field-name").value = "Recovery codes";
		part(row, "field-hidden").click();
		const kind = row.querySelector<HTMLSelectElement>("[name=field-type]")!;
		kind.value = "multiline";
		kind.dispatchEvent(new Event("change", { bubbles: true }));
		const value = row.querySelector<HTMLTextAreaElement>("textarea[name=field-value]")!;
		expect(value.hidden).toBe(false);
		value.focus();
		value.value = "alpha\nbeta";
		value.blur();
		expect(value.hidden).toBe(true);
		await save(() => customFields(account.entries[0]!.data).length === 1);
		expect(customFields(account.entries[0]!.data)[0]).toEqual({ name: "Recovery codes", value: "alpha\nbeta", hidden: true, type: "multiline" });
	});

	test("blocks a CSV export that would show hidden fields in the note", async () => {
		await account.add(
			emptyEntry({ website: "Item", kind: "note", data: withCustomFields(noteData("Text"), [{ name: "Recovery codes", value: "alpha\nbeta", hidden: true }]) }),
		);
		context.show({ name: "main", section: "transfer" });
		buttonNamed(root, "Export as LastPass").click();
		expect(dialog()).toBeFalsy();
		expect(document.body.textContent).toContain("This format cannot preserve every hidden custom field");
	});

	test("stay when a website offers to update the card", async () => {
		const details = { ...readCard(""), number: "4242424242424242", expMonth: "03", expYear: "2028" };
		const fields = [{ name: "Limit", value: "500", hidden: false }];
		await account.add(emptyEntry({ website: "Item", kind: "card", data: withCustomFields(cardData(details), fields) }));
		context.show({ name: "main", section: "vault" });
		const { pin: _, ...offer } = { ...details, expYear: "2031" };
		void editCard(context, account.entries[0]!, () => undefined, "", false, undefined, offer);
		await editor();
		await save(() => readCard(account.entries[0]!.data).expYear === "2031");
		expect(customFields(account.entries[0]!.data)).toEqual(fields);
	});
});
