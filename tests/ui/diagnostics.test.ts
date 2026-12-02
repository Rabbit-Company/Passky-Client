import { beforeEach, expect, setDefaultTimeout, test } from "bun:test";

import { register } from "../../src/core/connect.ts";
import { clearErrors, recordError } from "../../src/core/error-log.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

setDefaultTimeout(30_000);

const dialog = () => document.querySelector<HTMLDialogElement>("dialog[open]");
const buttonIn = (scope: ParentNode, label: string) =>
	[...scope.querySelectorAll<HTMLButtonElement>("button")].find((element) => element.textContent?.trim() === label) ?? null;
const logo = (root: HTMLElement) => root.querySelector<HTMLImageElement>("img[src='assets/logo.svg']")!;

async function until(check: () => boolean): Promise<void> {
	for (let wait = 0; wait < 1000 && !check(); wait += 1) await Bun.sleep(10);
	expect(check()).toBe(true);
}

async function start() {
	const platform = testPlatform();
	const root = document.createElement("div");
	document.body.replaceChildren(root);
	const context = await startApp(root, platform, "10.0.0");
	return { platform, root, context };
}

beforeEach(() => {
	for (const open of document.querySelectorAll("dialog")) open.remove();
});

test("shows the version on the sign in and register pages", async () => {
	const { root, context } = await start();
	expect(root.querySelector("[data-version]")?.textContent).toBe("Version 10.0.0");

	context.show({ name: "register" });
	expect(root.querySelector("[data-version]")?.textContent).toBe("Version 10.0.0");
});

test("opens diagnostics after five clicks on the logo and copies the report", async () => {
	const { root, platform } = await start();

	for (let click = 0; click < 4; click++) logo(root).click();
	expect(dialog()).toBeNull();

	logo(root).click();
	const opened = dialog()!;
	expect(opened.querySelector("h2")?.textContent).toBe("Diagnostics");
	const rows = [...opened.querySelectorAll<HTMLElement>("[data-check]")];
	expect(rows.length).toBeGreaterThan(10);

	const copy = buttonIn(opened, "Copy report")!;
	await until(() => !copy.disabled);
	expect(rows.filter((row) => !["pass", "fail", "skip"].includes(row.dataset.status!))).toEqual([]);
	expect(rows.find((row) => row.dataset.check === "Vault items")?.dataset.status).toBe("pass");

	copy.click();
	await until(() => platform.copied.length === 1);
	expect(platform.copied[0]).toStartWith("Passky diagnostics\n");
	expect(platform.copied[0]).toContain("Passky version: 10.0.0\n");
	expect(platform.copied[0]).toContain("[PASS] Libraries | Account keys (");

	for (let click = 0; click < 5; click++) logo(root).click();
	expect(document.querySelectorAll("dialog[open]")).toHaveLength(1);
});

test.skipIf(serverMissing)("opens the error log after five clicks on the logo once signed in", async () => {
	const server = await startServer();
	try {
		const { root, platform, context } = await start();
		const account = await register(
			server.url,
			"erroruser",
			"errors@example.com",
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		context.setAccount(account);
		context.show({ name: "main", section: "vault" });

		await clearErrors();
		recordError(new TypeError("first"), { where: "Loading the vault" });
		recordError(new RangeError("second"));

		for (let click = 0; click < 5; click++) logo(root).click();
		const opened = dialog()!;
		expect(opened.querySelector("h2")?.textContent).toBe("Recent errors");
		await until(() => opened.querySelectorAll("[data-error]").length === 2);
		expect([...opened.querySelectorAll("[data-error]")].map((row) => row.textContent)).toEqual([
			expect.stringContaining("RangeError: second"),
			expect.stringContaining("Loading the vaultTypeError: first"),
		]);

		buttonIn(opened, "Copy errors")!.click();
		await until(() => platform.copied.length === 1);
		expect(platform.copied[0]).toMatch(/^Passky 10\.0\.0 \| \w+\n.+ Loading the vault: TypeError: first\n.+ RangeError: second$/);

		buttonIn(opened, "Clear")!.click();
		await until(() => opened.querySelectorAll("[data-error]").length === 0);
		expect(opened.textContent).toContain("No errors since Passky was opened.");
		expect(buttonIn(opened, "Copy errors")!.disabled).toBe(true);
	} finally {
		await server.stop();
	}
});
