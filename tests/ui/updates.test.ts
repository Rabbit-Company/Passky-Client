import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";

import { register } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import type { AppUpdate, UpdateProgress, Updater } from "../../src/platform/platform.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import { releasesPage } from "../../src/ui/components/update-prompt.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

setDefaultTimeout(30_000);

const update: AppUpdate = {
	version: "10.1.0",
	current: "10.0.0",
	notes: "Faster unlock.\nFixed the vault search.",
	installable: true,
};

function fakeUpdater(found: AppUpdate | null, install: (onProgress: (progress: UpdateProgress) => void) => Promise<void> = async () => undefined) {
	const calls = { checks: 0, installs: 0 };
	const updater: Updater = {
		check: async () => {
			calls.checks += 1;
			return found;
		},
		install: async (onProgress) => {
			calls.installs += 1;
			await install(onProgress);
		},
	};
	return { updater, calls };
}

async function until(check: () => boolean): Promise<void> {
	for (let wait = 0; wait < 200 && !check(); wait += 1) await Bun.sleep(10);
	expect(check()).toBe(true);
}

const dialog = () => document.querySelector<HTMLDialogElement>("dialog[open]");
const buttonIn = (scope: ParentNode, label: string) =>
	[...scope.querySelectorAll<HTMLButtonElement>("button")].find((element) => element.textContent?.trim() === label) ?? null;

async function start(overrides: Parameters<typeof testPlatform>[0], stored: Record<string, unknown> = {}) {
	const platform = testPlatform({ name: "app", ...overrides });
	if (Object.keys(stored).length) await platform.store.set("settings", JSON.stringify(stored));
	const root = document.createElement("div");
	document.body.replaceChildren(root);
	const context = await startApp(root, platform, "10.0.0");
	return { platform, root, context };
}

beforeEach(() => {
	for (const open of document.querySelectorAll("dialog")) open.remove();
});

test("offers a new version at startup and installs it with progress", async () => {
	let report: ((progress: UpdateProgress) => void) | null = null;
	let finish = () => {};
	const { updater, calls } = fakeUpdater(update, (onProgress) => {
		report = onProgress;
		return new Promise<void>((resolve) => (finish = resolve));
	});
	await start({ updater });

	await until(() => dialog()?.textContent?.includes("Update available") === true);
	expect(dialog()!.textContent).toContain("Passky 10.1.0 is available. You have version 10.0.0.");
	expect(dialog()!.textContent).toContain("Fixed the vault search.");

	buttonIn(dialog()!, "Install and restart")!.click();
	await until(() => report !== null);
	report!({ downloaded: 50, total: 200 });
	expect(dialog()!.textContent).toContain("Downloading the update... 25%");
	report!({ downloaded: 200, total: 200 });
	expect(dialog()!.textContent).toContain("Installing the update...");
	finish();
	expect(calls).toEqual({ checks: 1, installs: 1 });
});

test("a failed install says so and points to the releases page", async () => {
	const { updater } = fakeUpdater(update, async () => {
		throw new Error("signature mismatch");
	});
	const { platform } = await start({ updater });

	await until(() => buttonIn(dialog() ?? document, "Install and restart") !== null);
	buttonIn(dialog()!, "Install and restart")!.click();
	await until(() => dialog()?.textContent?.includes("could not be installed") === true);

	buttonIn(dialog()!, "Open the releases page")!.click();
	expect(platform.opened).toEqual([releasesPage]);
});

test("a copy that can not replace itself offers the download instead", async () => {
	const { updater, calls } = fakeUpdater({ ...update, installable: false, notes: null });
	const { platform } = await start({ updater });

	await until(() => dialog()?.textContent?.includes("install it the same way") === true);
	expect(buttonIn(dialog()!, "Install and restart")).toBeNull();
	buttonIn(dialog()!, "Download")!.click();
	await until(() => platform.opened.length === 1);
	expect(platform.opened).toEqual([releasesPage]);
	expect(calls.installs).toBe(0);
});

test("later closes the prompt without installing", async () => {
	const { updater, calls } = fakeUpdater(update);
	await start({ updater });

	await until(() => dialog() !== null);
	buttonIn(dialog()!, "Later")!.click();
	expect(dialog()).toBeNull();
	expect(calls.installs).toBe(0);
});

test("does not look for updates when that is turned off", async () => {
	const { updater, calls } = fakeUpdater(update);
	await start({ updater }, { checkForUpdates: false });

	await Bun.sleep(50);
	expect(calls.checks).toBe(0);
	expect(dialog()).toBeNull();
});

test("stays quiet when Passky is up to date", async () => {
	const { updater, calls } = fakeUpdater(null);
	await start({ updater });

	await until(() => calls.checks === 1);
	await Bun.sleep(20);
	expect(dialog()).toBeNull();
});

describe("the updates section in settings", () => {
	let server: Awaited<ReturnType<typeof startServer>>;
	let counter = 0;

	beforeAll(async () => {
		if (serverMissing) return;
		server = await startServer();
	});

	afterAll(async () => {
		if (serverMissing) return;
		await server.stop();
	});

	async function settings(overrides: Parameters<typeof testPlatform>[0]) {
		counter += 1;
		const username = `updaterow${counter}`;
		const account = await register(
			server.url,
			username,
			`${username}@example.com`,
			"4d7f2a9c1e8b",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		const { root, context, platform } = await start(overrides, { checkForUpdates: false });
		context.setAccount(account);
		context.show({ name: "main", section: "settings" });
		return { root, context, platform };
	}

	const toggleIn = (root: HTMLElement) => root.querySelector<HTMLButtonElement>("button[aria-label='Check for updates automatically']");

	test.skipIf(serverMissing)("settings can check now and turn automatic checks back on", async () => {
		const { updater, calls } = fakeUpdater(null);
		const { root, context, platform } = await settings({ updater });

		expect(root.textContent).toContain("Updates");
		buttonIn(root, "Check now")!.click();
		await until(() => document.body.textContent!.includes("Passky is up to date."));
		expect(calls.checks).toBe(1);

		expect(toggleIn(root)!.getAttribute("aria-checked")).toBe("false");
		toggleIn(root)!.click();
		await until(() => context.settings.checkForUpdates);
		expect(JSON.parse((await platform.store.get("settings"))!).checkForUpdates).toBe(true);
	});

	test.skipIf(serverMissing)("check now opens the prompt when a version is waiting", async () => {
		const { updater } = fakeUpdater(update);
		const { root } = await settings({ updater });

		buttonIn(root, "Check now")!.click();
		await until(() => dialog()?.textContent?.includes("Passky 10.1.0 is available.") === true);
	});

	test.skipIf(serverMissing)("check now explains a failed check", async () => {
		const { root } = await settings({
			updater: {
				check: async () => Promise.reject(new Error("offline")),
				install: async () => undefined,
			},
		});

		buttonIn(root, "Check now")!.click();
		await until(() => document.body.textContent!.includes("Could not check for updates."));
	});

	test.skipIf(serverMissing)("there is no updates section without an updater", async () => {
		const { root } = await settings({});
		expect(toggleIn(root)).toBeNull();
		expect(buttonIn(root, "Check now")).toBeNull();
	});
});
