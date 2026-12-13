import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";

import { register } from "../../src/core/connect.ts";
import { readSettings } from "../../src/core/settings.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { legalUrl } from "../../src/ui/legal.ts";
import { testPlatform } from "./support.ts";

const fast = { memory: 19_456, iterations: 2, parallelism: 1 };

setDefaultTimeout(30_000);

let server: Awaited<ReturnType<typeof startServer>>;
let counter = 0;
let root: HTMLElement;
let context: Context;

async function until(check: () => boolean, timeout = 10_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

const section = (name: string) => root.querySelector<HTMLElement>(`section[aria-label="${name}"]`)!;

beforeAll(async () => {
	if (serverMissing) return;
	server = await startServer();
});

afterAll(async () => {
	if (serverMissing) return;
	await server.stop();
});

beforeEach(async () => {
	root = document.createElement("div");
	document.body.replaceChildren(root);
	context = await startApp(root, testPlatform(), "10.0.0");
	counter += 1;
	const account = await register(
		server.url,
		`settingsuser${counter}`,
		`settings${counter}@example.com`,
		"correct horse battery staple",
		{ pins: new KdfPins(memoryStore()), securityKeys: null },
		fast,
	);
	context.setAccount(account);
	context.show({ name: "main", section: "settings" });
});

describe.skipIf(serverMissing)("changing a preference", () => {
	test("saves the date format and updates its example immediately", async () => {
		const select = root.querySelector<HTMLSelectElement>("select[name=dateFormat]")!;
		select.focus();
		select.value = "year-month-day";
		select.dispatchEvent(new Event("change", { bubbles: true }));

		await until(() => context.settings.dateFormat === "year-month-day" && root.textContent!.includes("Example: 2026-10-15."));
		expect(root.querySelector<HTMLSelectElement>("select[name=dateFormat]")!.value).toBe("year-month-day");
		expect(document.activeElement).toBe(root.querySelector("select[name=dateFormat]"));
		expect(readSettings(await context.platform.store.get("settings")).dateFormat).toBe("year-month-day");
	});

	test("saves the time format and shows a 24 hour example", async () => {
		const select = root.querySelector<HTMLSelectElement>("select[name=timeFormat]")!;
		select.focus();
		select.value = "24-hour";
		select.dispatchEvent(new Event("change", { bubbles: true }));

		await until(() => context.settings.timeFormat === "24-hour" && root.textContent!.includes("Example: 14:43."));
		expect(document.activeElement).toBe(root.querySelector("select[name=timeFormat]"));
		expect(readSettings(await context.platform.store.get("settings")).timeFormat).toBe("24-hour");
	});

	test("redraws only the appearance group and keeps the focus", async () => {
		const security = section("Security");
		const select = root.querySelector<HTMLSelectElement>("select[name=autolock]")!;
		select.focus();
		select.selectedIndex = 0;
		select.dispatchEvent(new Event("change", { bubbles: true }));

		await until(() => context.settings.autoLockMinutes === 1 && root.querySelector("select[name=autolock]") !== select);
		expect(section("Security")).toBe(security);
		expect(root.querySelector<HTMLSelectElement>("select[name=autolock]")!.value).toBe("1");
		expect(document.activeElement).toBe(root.querySelector("select[name=autolock]"));
	});

	test("keeps the focus on the chosen theme", async () => {
		const dark = () => root.querySelector<HTMLButtonElement>("[role=radio][aria-label=Dark]")!;
		const before = dark();
		before.focus();
		before.click();

		await until(() => dark() !== before);
		expect(dark().getAttribute("aria-checked")).toBe("true");
		expect(document.activeElement).toBe(dark());
	});
});

describe.skipIf(serverMissing)("ignored sign-in sites", () => {
	test("shows blocked sites and lets the user allow offers again", async () => {
		let sites = ["rabbitpay.net"];
		let enabled = true;
		const actions = {
			suggestLogins: true,
			suggestIdentities: true,
			suggestSshKeys: true,
			openMenu: false,
			fillCodes: true,
			copyCodes: true,
			suggestPasswords: true,
			saveLogins: true,
			saveSignups: false,
			saveProviders: true,
			saveCards: true,
		};
		context.platform.ssoDetection = {
			enabled: async () => enabled,
			enable: async () => (enabled = true),
			disable: async () => void (enabled = false),
			ignoredSites: async () => sites,
			forgetSite: async (site) => {
				sites = sites.filter((item) => item !== site);
			},
			actions: async () => ({ ...actions }),
			setAction: async (action, on) => void (actions[action] = on),
		};
		context.show({ name: "main", section: "settings" });
		expect(root.textContent).not.toContain("rabbitpay.net");
		root.querySelector<HTMLButtonElement>('[aria-label="Change Website help"]')!.click();
		const dialog = document.querySelector<HTMLDialogElement>("dialog[open]")!;
		await until(() => dialog.textContent?.includes("rabbitpay.net") === true);
		dialog.querySelector<HTMLButtonElement>('[aria-label="Allow offers again rabbitpay.net"]')!.click();
		await until(() => dialog.textContent?.includes("rabbitpay.net") === false);
		expect(sites).toEqual([]);

		const choice = (label: string) => dialog.querySelector<HTMLButtonElement>(`[role=switch][aria-label="${label}"]`)!;
		expect(choice("New accounts when you register").getAttribute("aria-checked")).toBe("false");
		choice("New accounts when you register").click();
		choice("Show saved logins in sign-in fields").click();
		expect(choice("Open the menu as soon as you click a field").getAttribute("aria-checked")).toBe("false");
		choice("Open the menu as soon as you click a field").click();
		expect(actions).toEqual({
			suggestLogins: false,
			suggestIdentities: true,
			suggestSshKeys: true,
			openMenu: true,
			fillCodes: true,
			copyCodes: true,
			suggestPasswords: true,
			saveLogins: true,
			saveSignups: true,
			saveProviders: true,
			saveCards: true,
		});

		choice("Help on websites").click();
		await until(() => choice("New accounts when you register").disabled);
		expect(enabled).toBe(false);
		choice("Help on websites").click();
		await until(() => !choice("New accounts when you register").disabled);
		await until(() => root.querySelector('[aria-label="Security"]')?.textContent?.includes("Website helpOn") === true);
		dialog.close();
	});
});

describe.skipIf(serverMissing)("the legal links", () => {
	const click = (label: string) => [...root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === label)!.click();

	test("open the terms of service and the privacy policy, which Google Play requires inside the app", () => {
		click("Terms of service");
		click("Privacy policy");
		expect((context.platform as ReturnType<typeof testPlatform>).opened).toEqual(["https://passky.org/TermsOfService", "https://passky.org/PrivacyPolicy"]);
	});

	test("point Slovenian users to the Slovenian version", () => {
		expect(legalUrl("PrivacyPolicy", "sl")).toBe("https://passky.org/PrivacyPolicy-sl");
		expect(legalUrl("TermsOfService", "sl")).toBe("https://passky.org/TermsOfService-sl");
		expect(legalUrl("TermsOfService", "de")).toBe("https://passky.org/TermsOfService");
	});
});
