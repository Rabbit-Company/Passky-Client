import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";
import { isSsoEntry, ssoProvider } from "../../src/core/sso.ts";

import type { Account } from "../../src/core/account.ts";
import { cardData, readCard } from "../../src/core/cards.ts";
import { defaultGeneratorOptions } from "../../src/core/generator.ts";
import { register } from "../../src/core/connect.ts";
import { loginAccount } from "../../src/core/login-email.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

let server: Awaited<ReturnType<typeof startServer>>;
let counter = 0;
let root: HTMLElement;
let context: Context;
let account: Account;

const fast = { memory: 19_456, iterations: 2, parallelism: 1 };

async function until(check: () => boolean, timeout = 5000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

const chips = () => [...root.querySelectorAll<HTMLButtonElement>("[role=tab]")];
const chip = (name: string) => chips().find((candidate) => candidate.textContent?.startsWith(name))!;
const buttonNamed = (scope: ParentNode, name: string) =>
	[...scope.querySelectorAll<HTMLButtonElement>("button")].find(
		(candidate) => candidate.textContent?.trim() === name || candidate.getAttribute("aria-label") === name,
	)!;
const openDialog = () => document.querySelector<HTMLDialogElement>("dialog[open]")!;
const chooseFromMenu = (label: string) =>
	[...document.querySelectorAll<HTMLButtonElement>("[role=menu] [role=menuitem]")].find((item) => item.textContent?.trim() === label)!.click();

function drag(from: Element, to: Element): void {
	const transfer = new DataTransfer();
	from.dispatchEvent(
		Object.assign(new Event("dragstart", { bubbles: true }), {
			dataTransfer: transfer,
		}),
	);
	to.dispatchEvent(
		Object.assign(new Event("dragover", { bubbles: true, cancelable: true }), {
			dataTransfer: transfer,
		}),
	);
	to.dispatchEvent(
		Object.assign(new Event("drop", { bubbles: true, cancelable: true }), {
			dataTransfer: transfer,
		}),
	);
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
	root = document.createElement("div");
	document.body.replaceChildren(root);
	context = await startApp(root, testPlatform(), "10.0.0");

	counter += 1;
	account = await register(
		server.url,
		`vaultuser${counter}`,
		`vault${counter}@example.com`,
		"correct horse battery staple",
		{ pins: new KdfPins(memoryStore()), securityKeys: null },
		fast,
	);
	await account.import([
		emptyEntry({
			website: "burrowgate.org",
			username: "octocat",
			password: "Secret-1",
			folder: "Work",
		}),
		emptyEntry({
			website: "mail.rabbit-company.com",
			username: "me",
			password: "Secret-2",
		}),
	]);
	context.setAccount(account);
	context.show({ name: "main", section: "vault" });
});

describe.skipIf(serverMissing)("folders in the vault", () => {
	test("show a chip for every folder and a button for a new one", () => {
		expect(chips().map((candidate) => candidate.textContent)).toEqual(["All2", "Work1", "No folder1"]);
		expect(buttonNamed(root, "New folder")).toBeDefined();
	});

	test("create a folder and add new passwords to it", async () => {
		buttonNamed(root, "New folder").click();
		const dialog = openDialog();
		const input = dialog.querySelector<HTMLInputElement>("input[name=new-folder]")!;
		input.value = "Banking";
		dialog.querySelector("form")!.requestSubmit();

		await until(() => chip("Banking")?.getAttribute("aria-selected") === "true");
		expect(chip("Banking").textContent).toBe("Banking0");
		expect(root.querySelector("button[aria-label='Add password to Banking']")).not.toBeNull();

		root.querySelector<HTMLButtonElement>("button[aria-label='Add password to Banking']")!.click();
		chooseFromMenu("Login");
		expect(openDialog().querySelector<HTMLSelectElement>("select[name=folder-choice]")!.value).toBe("Banking");
	});

	test("move a password by dropping it on a folder", async () => {
		const row = [...root.querySelectorAll("ul[role=list] > li")].find((item) => item.textContent?.includes("mail.rabbit-company.com"))!;

		drag(row, chip("Work"));

		await until(() => account.entries.find((entry) => entry.website === "mail.rabbit-company.com")?.folder === "Work");
		await until(() => chip("Work")?.textContent === "Work2");
	});

	test("mark a favorite by dropping it on Favorites and take it out of a folder by dropping it on All", async () => {
		await account.setFavorite(account.entries.find((entry) => entry.website === "burrowgate.org")!.id, true);
		context.show({ name: "main", section: "vault" });

		const mail = () => [...root.querySelectorAll("ul[role=list] > li")].find((item) => item.textContent?.includes("mail.rabbit-company.com"))!;
		drag(mail(), chip("Favorites"));
		await until(() => account.entries.find((entry) => entry.website === "mail.rabbit-company.com")?.favorite === true);

		const github = () => [...root.querySelectorAll("ul[role=list] > li")].find((item) => item.textContent?.includes("burrowgate.org"))!;
		drag(github(), chip("All"));
		await until(() => account.entries.find((entry) => entry.website === "burrowgate.org")?.folder === "");
	});

	test("ignore drops that are not passwords", () => {
		const transfer = new DataTransfer();
		transfer.setData("text/plain", "1");
		const event = Object.assign(new Event("drop", { bubbles: true, cancelable: true }), { dataTransfer: transfer });

		chip("Work").dispatchEvent(event);

		expect(event.defaultPrevented).toBe(false);
	});

	test("move a password with the move to folder dialog", async () => {
		[...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")]
			.find((candidate) => candidate.textContent?.includes("mail.rabbit-company.com"))!
			.click();
		root.querySelector<HTMLButtonElement>("button[aria-label='Move to folder']")!.click();

		const dialog = openDialog();
		const select = dialog.querySelector<HTMLSelectElement>("select[name=folder-choice]")!;
		select.value = "\u0000new";
		select.dispatchEvent(new Event("change"));
		dialog.querySelector<HTMLInputElement>("input[name=folder]")!.value = "Personal";
		dialog.querySelector("form")!.requestSubmit();

		await until(() => account.entries.find((entry) => entry.website === "mail.rabbit-company.com")?.folder === "Personal");
	});
});

describe.skipIf(serverMissing)("SSO login reminders", () => {
	test("opens a detected sign-in as a prefilled reminder", async () => {
		const offered = await startApp(root, testPlatform(), "10.0.0", { ssoOffer: { website: "example.net", provider: "Apple" } });
		offered.setAccount(account);
		offered.show({ name: "main", section: "vault" });
		await Bun.sleep(0);
		const dialog = openDialog();
		expect(dialog.querySelector<HTMLInputElement>("input[name=sso-website]")!.value).toBe("example.net");
		expect(dialog.querySelector<HTMLSelectElement>("select[name=sso-provider]")!.value).toBe("Apple");
		dialog.querySelector("form")!.requestSubmit();
		await until(() => account.entries.some((entry) => entry.website === "example.net"));
		expect(ssoProvider(account.entries.find((entry) => entry.website === "example.net")!.data)).toBe("Apple");
	});

	test("save and edit a passwordless provider reminder", async () => {
		buttonNamed(root, "Add password").click();
		chooseFromMenu("SSO login");
		const dialog = openDialog();
		expect([...dialog.querySelectorAll<HTMLOptionElement>('select[name="sso-provider"] option')].map((option) => option.value)).toContain("LinkedIn");
		dialog.querySelector<HTMLInputElement>("input[name=sso-website]")!.value = "example.com";
		dialog.querySelector<HTMLInputElement>("input[name=sso-account]")!.value = "me@example.com";
		dialog.querySelector("form")!.requestSubmit();

		await until(() => account.entries.some((entry) => entry.website === "example.com"));
		const saved = account.entries.find((entry) => entry.website === "example.com")!;
		expect(isSsoEntry(saved)).toBe(true);
		expect(saved.password).toBe("");
		expect(ssoProvider(saved.data)).toBe("Google");
		await account.refresh();
		expect(ssoProvider(account.entries.find((entry) => entry.id === saved.id)!.data)).toBe("Google");

		const row = [...root.querySelectorAll("ul[role=list] > li")].find((item) => item.textContent?.includes("example.com"))!;
		expect(row.textContent).toContain("Sign in with Google");
		row.querySelector<HTMLButtonElement>("button")!.click();
		expect(root.textContent).toContain("Sign in with Google");
		expect(buttonNamed(root, "Fill")).toBeUndefined();

		buttonNamed(root, "Edit SSO login").click();
		const editing = openDialog();
		const provider = editing.querySelector<HTMLSelectElement>("select[name=sso-provider]")!;
		provider.value = "other";
		provider.dispatchEvent(new Event("change"));
		editing.querySelector<HTMLInputElement>("input[name=sso-provider-name]")!.value = "My identity provider";
		editing.querySelector("form")!.requestSubmit();
		await until(() => ssoProvider(account.entries.find((entry) => entry.id === saved.id)!.data) === "My identity provider");
		expect(account.entries.find((entry) => entry.id === saved.id)?.username).toBe("me@example.com");
	});
});

describe.skipIf(serverMissing)("captured login offers", () => {
	test("opens a captured login for review before saving", async () => {
		const offered = await startApp(root, testPlatform(), "10.0.0", { loginOffer: { website: "example.net", username: "alice", password: "New-Secret-1" } });
		offered.setAccount(account);
		offered.show({ name: "main", section: "vault" });
		await Bun.sleep(0);
		const dialog = openDialog();
		expect(dialog.querySelector<HTMLInputElement>("input[name=website]")!.value).toBe("example.net");
		expect(dialog.querySelector<HTMLInputElement>("input[name=entry-username]")!.value).toBe("alice");
		expect(dialog.querySelector<HTMLInputElement>("input[name=entry-password]")!.value).toBe("New-Secret-1");
		dialog.querySelector("form")!.requestSubmit();
		await until(() => account.entries.some((entry) => entry.website === "example.net"));
		expect(account.entries.find((entry) => entry.website === "example.net")?.password).toBe("New-Secret-1");
	});

	test("updates the saved login when the website got another password", async () => {
		await account.add(emptyEntry({ website: "example.net", username: "alice", password: "Old-Secret-1", message: "Keep this" }));
		const id = account.entries.find((entry) => entry.website === "example.net")!.id;
		const count = account.entries.length;
		const offered = await startApp(root, testPlatform(), "10.0.0", {
			loginOffer: { website: "example.net", username: "alice", password: "New-Secret-2", entryId: id },
		});
		offered.setAccount(account);
		offered.show({ name: "main", section: "vault" });
		await until(() => openDialog() !== null);
		openDialog().querySelector("form")!.requestSubmit();
		await until(() => account.entries.find((entry) => entry.id === id)?.password === "New-Secret-2");
		expect(account.entries).toHaveLength(count);
		expect(account.entries.find((entry) => entry.id === id)).toMatchObject({ username: "alice", message: "Keep this" });
	});
});

describe.skipIf(serverMissing)("captured card offers", () => {
	const offer = { cardholder: "ANA NOVAK", number: "4242424242424242", expMonth: "03", expYear: "2035", cvv: "456", at: Date.now() };
	const open = async (cardOffer: typeof offer & { entryId?: number }) => {
		const offered = await startApp(root, testPlatform(), "10.0.0", { cardOffer });
		offered.setAccount(account);
		offered.show({ name: "main", section: "vault" });
		await until(() => openDialog() !== null);
		return openDialog();
	};
	const value = (dialog: HTMLElement, name: string) => dialog.querySelector<HTMLInputElement>(`input[name=${name}]`)!.value;
	const card = () => account.entries.find((entry) => entry.kind === "card" && readCard(entry.data).number === offer.number)!;

	test("open for review and update the saved card without losing its PIN", async () => {
		const dialog = await open(offer);
		expect(["cardholder", "card-number", "card-expiry", "card-cvv"].map((name) => value(dialog, name))).toEqual([
			"ANA NOVAK",
			"4242 4242 4242 4242",
			"03/35",
			"456",
		]);
		dialog.querySelector("form")!.requestSubmit();
		await until(() => card() !== undefined);
		const id = card().id;
		await account.update(id, { ...card(), data: cardData({ ...readCard(card().data), cardholder: "Ana Novak", expYear: "2031", pin: "9999" }) });

		const confirm = await open({ ...offer, entryId: id });
		confirm.querySelector<HTMLInputElement>("input[type=password]")!.value = "correct horse battery staple";
		confirm.querySelector("form")!.requestSubmit();
		await until(() => openDialog()?.querySelector("input[name=card-expiry]") != null);
		expect(value(openDialog(), "card-expiry")).toBe("03/35");
		openDialog().querySelector("form")!.requestSubmit();
		await until(() => readCard(card().data).expYear === "2035");
		expect(card().id).toBe(id);
		expect(readCard(card().data)).toMatchObject({ cardholder: "Ana Novak", pin: "9999", cvv: "456" });
	});
});

describe.skipIf(serverMissing)("the password form", () => {
	test("keeps a username and an email, and needs at least one of them", async () => {
		root.querySelector<HTMLButtonElement>("button[aria-label='Add password']")!.click();
		chooseFromMenu("Login");
		const add = openDialog();
		const type = (dialog: HTMLElement, name: string, value: string) => void (dialog.querySelector<HTMLInputElement>(`input[name=${name}]`)!.value = value);
		type(add, "website", "example.net");
		type(add, "entry-password", "Secret-12");
		add.querySelector("form")!.requestSubmit();
		expect(add.textContent).toContain("Enter a username or an email.");
		type(add, "entry-email", "alice@example.net");
		add.querySelector("form")!.requestSubmit();
		const saved = () => account.entries.find((entry) => entry.website === "example.net");
		await until(() => saved() !== undefined);
		expect(saved()).toMatchObject({ username: "alice@example.net", data: "" });

		const offered = await startApp(root, testPlatform(), "10.0.0", {
			loginOffer: { website: "example.net", username: "alice", email: "alice@example.net", password: "Secret-12", entryId: saved()!.id },
		});
		offered.setAccount(account);
		offered.show({ name: "main", section: "vault" });
		await until(() => openDialog() !== null);
		const edit = openDialog();
		expect(["entry-username", "entry-email"].map((name) => edit.querySelector<HTMLInputElement>(`input[name=${name}]`)!.value)).toEqual([
			"alice",
			"alice@example.net",
		]);
		edit.querySelector("form")!.requestSubmit();
		await until(() => saved()?.username === "alice");
		expect(loginAccount(saved()!)).toEqual({ username: "alice", email: "alice@example.net" });
	});

	test("offers existing folders instead of typing", async () => {
		root.querySelector<HTMLButtonElement>("button[aria-label='Add password']")!.click();
		chooseFromMenu("Login");
		const dialog = openDialog();
		const options = [...dialog.querySelectorAll<HTMLOptionElement>("select[name=folder-choice] option")].map((option) => option.textContent);

		expect(options).toEqual(["No folder", "Work", "New folder..."]);

		dialog.querySelector<HTMLInputElement>("input[name=website]")!.value = "uptime-monitor.org";
		dialog.querySelector<HTMLInputElement>("input[name=entry-username]")!.value = "ziga";
		dialog.querySelector<HTMLInputElement>("input[name=entry-password]")!.value = "Bank-Secret-1";
		const select = dialog.querySelector<HTMLSelectElement>("select[name=folder-choice]")!;
		select.value = "Work";
		select.dispatchEvent(new Event("change"));
		dialog.querySelector("form")!.requestSubmit();

		await until(() => account.entries.some((entry) => entry.website === "uptime-monitor.org"));
		expect(account.entries.find((entry) => entry.website === "uptime-monitor.org")?.folder).toBe("Work");
	});

	test("explains a password that is too long once encrypted and saves one that fits", async () => {
		root.querySelector<HTMLButtonElement>("button[aria-label='Add password']")!.click();
		chooseFromMenu("Login");
		const dialog = openDialog();
		const password = dialog.querySelector<HTMLInputElement>("input[name=entry-password]")!;
		dialog.querySelector<HTMLInputElement>("input[name=website]")!.value = "yandex.ru";
		dialog.querySelector<HTMLInputElement>("input[name=entry-username]")!.value = "ivan";
		password.value = "ж".repeat(80);
		dialog.querySelector("form")!.requestSubmit();

		await until(() => dialog.textContent?.includes("Password must be between 2 and 100 characters long, fewer with accented letters") ?? false);
		expect(account.entries.some((entry) => entry.website === "yandex.ru")).toBe(false);

		password.value = "ж".repeat(74);
		dialog.querySelector("form")!.requestSubmit();

		await until(() => account.entries.some((entry) => entry.website === "yandex.ru"));
		expect(account.entries.find((entry) => entry.website === "yandex.ru")?.password).toBe("ж".repeat(74));
	});

	test("explains when an image has no QR code", async () => {
		root.querySelector<HTMLButtonElement>("button[aria-label='Add password']")!.click();
		chooseFromMenu("Login");
		const dialog = openDialog();
		const input = dialog.querySelector<HTMLInputElement>("input[name=qr-image]")!;
		const transfer = new DataTransfer();
		transfer.items.add(new File([new Uint8Array([1, 2, 3])], "photo.png", { type: "image/png" }));
		Object.defineProperty(input, "files", { value: transfer.files });

		input.dispatchEvent(new Event("change"));

		await until(() => dialog.textContent?.includes("No QR code was found in this image.") ?? false);
		expect(dialog.querySelector<HTMLInputElement>("input[name=otp]")!.value).toBe("");
	});
});

describe.skipIf(serverMissing)("the password generator", () => {
	const slide = (scope: ParentNode, length: number) => {
		const slider = scope.querySelector<HTMLInputElement>("input[name=generator-length]")!;
		slider.value = String(length);
		slider.dispatchEvent(new Event("input", { bubbles: true }));
	};
	const chipNamed = (scope: ParentNode, name: string) => scope.querySelector<HTMLButtonElement>(`button[aria-label="${name}"][aria-pressed]`)!;
	const shownPassword = () => root.querySelector("p[aria-live=polite].font-mono")!.textContent ?? "";

	test("follows the options and remembers them", async () => {
		context.show({ name: "main", section: "generator" });
		expect(shownPassword()).toHaveLength(context.settings.generator.length);

		slide(root, 12);
		chipNamed(root, "Symbols").click();
		expect(chipNamed(root, "Symbols").getAttribute("aria-pressed")).toBe("false");
		expect(shownPassword()).toHaveLength(12);
		expect(shownPassword()).toMatch(/^[A-Za-z0-9]{12}$/);
		expect(context.settings.generator).toEqual({ ...defaultGeneratorOptions, length: 12, symbols: false });

		const before = shownPassword();
		buttonNamed(root, "Regenerate").click();
		expect(shownPassword()).not.toBe(before);

		context.show({ name: "main", section: "vault" });
		context.show({ name: "main", section: "generator" });
		expect(shownPassword()).toMatch(/^[A-Za-z0-9]{12}$/);
		await context.updateSettings({ generator: defaultGeneratorOptions });
	});

	test("makes passphrases and rates them by their exact strength", async () => {
		context.show({ name: "main", section: "generator" });
		root.querySelector<HTMLButtonElement>('button[role=radio][aria-label="Passphrase"]')!.click();
		const words = shownPassword().split("-");
		expect(words.length).toBeGreaterThanOrEqual(6);
		expect(shownPassword()).toMatch(/^[A-Z][a-z-]*\d?(-[A-Z][a-z-]*\d?)+$/);
		// About 83 bits. An estimate from the characters alone would call 30 or more letters very strong.
		expect(root.textContent).toContain("Strong");
		expect(root.textContent).not.toContain("Very strong");
		expect(context.settings.generator.kind).toBe("passphrase");

		context.show({ name: "main", section: "vault" });
		context.show({ name: "main", section: "generator" });
		expect(root.querySelector('button[role=radio][aria-label="Passphrase"]')!.getAttribute("aria-checked")).toBe("true");
		await context.updateSettings({ generator: defaultGeneratorOptions });
	});

	test("colors digits and symbols and offers to save the password", () => {
		context.show({ name: "main", section: "generator" });
		const characters = [...root.querySelectorAll("p[aria-live=polite].font-mono span")];
		expect(characters.map((span) => span.textContent).join("")).toBe(shownPassword());
		for (const span of characters) {
			if (/\d/.test(span.textContent!)) expect(span.className).toContain("text-indigo-600");
			else if (!/[a-z]/i.test(span.textContent!)) expect(span.className).toContain("text-rose-600");
		}

		const password = shownPassword();
		buttonNamed(root, "Save to vault").click();
		expect(openDialog().querySelector<HTMLInputElement>("input[name=entry-password]")!.value).toBe(password);
	});

	test("can be tuned while adding a password", async () => {
		context.show({ name: "main", section: "vault" });
		buttonNamed(root, "Add password").click();
		chooseFromMenu("Login");
		const dialog = openDialog();
		const field = dialog.querySelector<HTMLInputElement>("input[name=entry-password]")!;
		const panel = dialog.querySelector<HTMLElement>("[aria-label='Generator options']")!;
		expect(panel.hidden).toBe(true);

		buttonNamed(dialog, "Generate")!.click();
		expect(panel.hidden).toBe(false);
		expect(field.value).toHaveLength(24);
		expect(field.type).toBe("text");

		slide(dialog, 16);
		chipNamed(dialog, "Symbols").click();
		expect(field.value).toMatch(/^[A-Za-z0-9]{16}$/);
		chipNamed(dialog, "Uppercase letters").click();
		chipNamed(dialog, "Numbers").click();
		expect(field.value).toMatch(/^[a-z]{16}$/);
		expect(context.settings.generator).toEqual({ ...defaultGeneratorOptions, length: 16, uppercase: false, numbers: false, symbols: false });

		buttonNamed(panel, "Close generator options")!.click();
		expect(panel.hidden).toBe(true);
		await context.updateSettings({ generator: defaultGeneratorOptions });
	});
});

describe.skipIf(serverMissing)("a vault that does not match its index", () => {
	test("shows a notice, restores the hidden item from this device and protects the vault again", async () => {
		const hidden = account.entries.find((item) => item.website === "mail.rabbit-company.com")!;
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const response = await originalFetch(input, init);
			const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
			if ((init?.method ?? "GET") !== "GET" || !url.pathname.endsWith("/api/v1/passwords") || !response.ok) return response;
			const body = (await response.json()) as { passwords: { id: number }[] };
			return Response.json({ ...body, passwords: body.passwords.filter((row) => row.id !== hidden.id) });
		}) as typeof fetch;

		try {
			await account.refresh();
			context.show({ name: "main", section: "vault" });

			const notice = root.querySelector<HTMLElement>("[data-vault-problem]")!;
			expect(notice.getAttribute("role")).toBe("alert");
			expect(notice.textContent).toContain("Items missing on the server: 1.");
			expect(buttonNamed(notice, "Keep the server's version")).toBeTruthy();

			buttonNamed(notice, "Restore from this device (1)").click();
			openDialog().querySelector<HTMLButtonElement>("[type=submit]")!.click();
			await until(() => root.querySelector("[data-vault-problem]") === null);
			expect(account.vaultProblem).toBeNull();
			expect(account.entries.map((item) => item.website)).toEqual(["burrowgate.org", "mail.rabbit-company.com"]);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});
