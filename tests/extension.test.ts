import { describe, expect, test } from "bun:test";

import { manifest } from "../scripts/build.ts";
import { clearScheduledClipboard, clipboardHash } from "../src/extension/clipboard-clear.ts";
import { CLIPBOARD_ALARM, CLIPBOARD_KEY, ERRORS_KEY, LOCK_ALARM, SESSION_KEY, type ExtensionApi } from "../src/platform/extension-api.ts";
import { extensionPlatform } from "../src/platform/extension.ts";
import { fakeExtension } from "./support/extension.ts";
import { fillCredentials } from "../src/platform/fill.ts";

function fakeApi(
	tab: { id?: number; url?: string } | null = {
		id: 7,
		url: "https://github.com/login",
	},
) {
	return fakeExtension(tab);
}

describe("the extension platform", () => {
	test("keeps the session in session storage and schedules the lock", async () => {
		const fake = fakeApi();
		const platform = extensionPlatform(fake.api);

		expect(await platform.session!.load()).toBeNull();
		await platform.session!.save({ kind: "rest", value: 1 }, 1234);
		expect(await platform.session!.load()).toEqual({
			snapshot: { kind: "rest", value: 1 },
			lockAt: 1234,
		});
		expect(fake.alarms.get(LOCK_ALARM)).toBe(1234);

		await platform.session!.clear();
		expect(await platform.session!.load()).toBeNull();
		expect(fake.alarms.has(LOCK_ALARM)).toBe(false);
	});

	test("ignores damaged session storage", async () => {
		const fake = fakeApi();
		fake.session.set(SESSION_KEY, {
			snapshot: { kind: "rest" },
			lockAt: "soon",
		});

		expect(await extensionPlatform(fake.api).session!.load()).toBeNull();
	});

	test("fills only the active tab with the self contained fill function", async () => {
		const fake = fakeApi();
		const tab = await extensionPlatform(fake.api).currentTab();

		expect(tab!.url).toBe("https://github.com/login");
		expect(await tab!.fill("alice", "s3cret", "github.com")).toBe("filled");
		expect(fake.injected).toEqual([
			{
				target: { tabId: 7 },
				func: fillCredentials,
				args: ["alice", "s3cret", "github.com", ""],
			},
		]);
	});

	test("opens the full vault in a tab from the popup and closes the popup", async () => {
		const fake = fakeApi();
		const popup = extensionPlatform(fake.api);
		const closed: boolean[] = [];
		const close = window.close;
		window.close = () => void closed.push(true);

		try {
			expect(popup.compactOnly).toBe(true);
			await popup.openInTab!();
			expect(fake.opened).toEqual(["chrome-extension://passky-id/index.html?view=tab"]);
			expect(closed).toEqual([true]);
		} finally {
			window.close = close;
		}
	});

	test("the vault tab shares the session but never fills itself", async () => {
		const fake = fakeApi({
			id: 9,
			url: "chrome-extension://passky-id/index.html?view=tab",
		});
		const popup = extensionPlatform(fake.api);
		const tabView = extensionPlatform(fake.api, "tab");

		expect(tabView.compactOnly).toBe(false);
		expect(tabView.openInTab).toBeNull();
		expect(await tabView.currentTab()).toBeNull();

		await popup.session!.save({ kind: "rest", value: 2 }, 99);
		expect(await tabView.session!.load()).toEqual({
			snapshot: { kind: "rest", value: 2 },
			lockAt: 99,
		});
	});

	test("has no tab to fill when the browser gives no page", async () => {
		expect(await extensionPlatform(fakeApi(null).api).currentTab()).toBeNull();
		expect(await extensionPlatform(fakeApi({ id: 3 }).api).currentTab()).toBeNull();
	});

	test("opens links in a new tab and offers no security keys", async () => {
		const fake = fakeApi();
		const platform = extensionPlatform(fake.api);
		await platform.openUrl("https://passky.org");

		expect(fake.opened).toEqual(["https://passky.org"]);
		expect(platform.securityKeys).toBeNull();
		expect(platform.name).toBe("extension");
	});
});

describe("the background script", () => {
	test("locks the saved session when the alarm fires and keeps everything else", async () => {
		const fake = fakeApi();
		(globalThis as { chrome?: ExtensionApi }).chrome = fake.api;
		await import(`../src/extension/background.ts?${Date.now()}`);

		const snapshot = {
			kind: "rest",
			server: "https://eu.passky.org",
			session: {
				token: "t",
				keys: {
					authenticationHash: "a",
					vaultKey: { format: "xchacha20poly1305", key: "k" },
				},
			},
			stored: [],
		};
		fake.session.set(SESSION_KEY, { snapshot, lockAt: Date.now() + 60_000 });
		await fake.fire(LOCK_ALARM);
		expect((fake.session.get(SESSION_KEY) as { snapshot: typeof snapshot }).snapshot.session.keys).not.toBeNull();
		expect(fake.alarms.get(LOCK_ALARM)).toBeGreaterThan(Date.now());

		fake.session.set(SESSION_KEY, { snapshot, lockAt: Date.now() - 1 });
		await fake.fire("something-else");
		expect((fake.session.get(SESSION_KEY) as { snapshot: typeof snapshot }).snapshot.session.keys).not.toBeNull();

		await fake.fire(LOCK_ALARM);
		const locked = fake.session.get(SESSION_KEY) as {
			snapshot: typeof snapshot;
		};
		expect(locked.snapshot.session.keys).toBeNull();
		expect(locked.snapshot.session.token).toBe("t");

		fake.session.set(SESSION_KEY, {
			snapshot: { kind: "legacy", keys: { x: 1 }, token: "t" },
			lockAt: 0,
		});
		await fake.fire(LOCK_ALARM);
		expect((fake.session.get(SESSION_KEY) as { snapshot: { keys: unknown } }).snapshot.keys).toBeNull();

		delete (globalThis as { chrome?: ExtensionApi }).chrome;
	});
});

describe("the manifests", () => {
	test("have their name and description in every language", async () => {
		const locales = ["en", "de", "fr", "sl"];
		for (const browser of ["chromium", "firefox"] as const) {
			const built = manifest(browser, "10.0.0");
			const keys = JSON.stringify(built)
				.match(/__MSG_(\w+)__/g)!
				.map((placeholder) => placeholder.slice(6, -2));
			expect(built.default_locale).toBe("en");
			expect(keys.sort()).toEqual(["description", "name"]);
			for (const locale of locales) {
				const messages = (await Bun.file(new URL(`../src/extension/_locales/${locale}/messages.json`, import.meta.url)).json()) as Record<
					string,
					{ message: string }
				>;
				expect(Object.keys(messages).sort()).toEqual(keys);
				expect(messages.name!.message.length).toBeLessThanOrEqual(75);
				expect(messages.description!.message.length).toBeLessThanOrEqual(132);
			}
		}
	});

	test("ask only for what the extension uses", () => {
		for (const browser of ["chromium", "firefox"] as const) {
			const built = manifest(browser, "10.0.0");

			expect(built.manifest_version).toBe(3);
			expect(built.version).toBe("10.0.0");
			expect(built.permissions).toEqual(["storage", "alarms", "activeTab", "scripting", "clipboardWrite", ...(browser === "chromium" ? ["offscreen"] : [])]);
			expect(built.optional_permissions).toContain("clipboardRead");
			expect(built).not.toHaveProperty("host_permissions");
			expect(built).not.toHaveProperty("content_scripts");
			expect(built).not.toHaveProperty("web_accessible_resources");
			expect((built.content_security_policy as { extension_pages: string }).extension_pages).toBe(
				"script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
			);
		}
	});

	test("use the right background script for each browser and keep the Firefox id", () => {
		expect(manifest("chromium", "10.0.0").background).toEqual({
			service_worker: "background.js",
		});
		expect(manifest("firefox", "10.0.0").background).toEqual({
			scripts: ["background.js"],
		});
		expect(manifest("firefox", "10.0.0").browser_specific_settings).toEqual({
			gecko: {
				id: "{c27461c5-20e7-47b4-9e82-9f48e8d5e005}",
				strict_min_version: "128.0",
			},
		});
		for (const browser of ["chromium", "firefox"] as const) {
			expect(manifest(browser, "10.0.0").optional_host_permissions).toEqual(["https://*/*", "http://localhost/*"]);
			expect(manifest(browser, "10.0.0").permissions).not.toContain("<all_urls>");
		}
		expect(manifest("firefox", "10.0.0").optional_permissions).toEqual(["clipboardRead", "https://*/*", "http://localhost/*"]);
		expect(manifest("chromium", "10.0.0").optional_permissions).toEqual(["clipboardRead"]);
	});
});

describe("clearing the clipboard after the popup closed", () => {
	const copied = "4d7f2a9c1e8b";

	function allowed() {
		const fake = fakeApi();
		fake.granted.add("clipboardRead");
		return fake;
	}

	async function scheduled(fake: ReturnType<typeof fakeApi>) {
		await extensionPlatform(fake.api).backgroundClipboard!.schedule(copied, 0);
		await navigator.clipboard.writeText(copied);
	}

	test("remembers only a hash of the copied text and sets an alarm", async () => {
		const fake = allowed();
		const before = Date.now();
		await extensionPlatform(fake.api).backgroundClipboard!.schedule(copied, 30);

		const stored = fake.session.get(CLIPBOARD_KEY) as {
			hash: string;
			clearAt: number;
		};
		expect(stored.hash).toBe(await clipboardHash(copied));
		expect(JSON.stringify(stored)).not.toContain(copied);
		expect(fake.alarms.get(CLIPBOARD_ALARM)).toBe(stored.clearAt);
		expect(stored.clearAt).toBeGreaterThanOrEqual(before + 30_000);
	});

	test("clears the copied text in the background page", async () => {
		const fake = allowed();
		await scheduled(fake);

		await clearScheduledClipboard(fake.api, true);
		expect(await navigator.clipboard.readText()).toBe("");
		expect(fake.session.has(CLIPBOARD_KEY)).toBe(false);
	});

	test("clears through an offscreen document when the background has no page and closes it again", async () => {
		const fake = allowed();
		(globalThis as { chrome?: ExtensionApi }).chrome = fake.api;
		await import(`../src/extension/offscreen-entry.ts?${Date.now()}`);
		await scheduled(fake);

		try {
			await clearScheduledClipboard(fake.api, false);
			expect(await navigator.clipboard.readText()).toBe("");
			expect(fake.offscreen).toEqual({ open: false, created: 1 });
		} finally {
			delete (globalThis as { chrome?: ExtensionApi }).chrome;
		}
	});

	test("keeps whatever was copied afterwards", async () => {
		const fake = allowed();
		await scheduled(fake);
		await navigator.clipboard.writeText("copied later");

		await clearScheduledClipboard(fake.api, true);
		expect(await navigator.clipboard.readText()).toBe("copied later");
	});

	test("waits for a newer copy instead of clearing early", async () => {
		const fake = allowed();
		await extensionPlatform(fake.api).backgroundClipboard!.schedule(copied, 60);
		await navigator.clipboard.writeText(copied);

		await clearScheduledClipboard(fake.api, true);
		expect(await navigator.clipboard.readText()).toBe(copied);
		expect(fake.alarms.get(CLIPBOARD_ALARM)).toBeGreaterThan(Date.now());
	});

	test("the background script clears when its alarm fires", async () => {
		const fake = allowed();
		(globalThis as { chrome?: ExtensionApi }).chrome = fake.api;
		await import(`../src/extension/background.ts?${Date.now()}`);
		await scheduled(fake);

		try {
			await fake.fire(CLIPBOARD_ALARM);
			expect(await navigator.clipboard.readText()).toBe("");
		} finally {
			delete (globalThis as { chrome?: ExtensionApi }).chrome;
		}
	});

	test("does nothing until the permission is turned on in Settings", async () => {
		const fake = fakeApi();
		const clipboard = extensionPlatform(fake.api).backgroundClipboard!;
		expect(await clipboard.enabled()).toBe(false);

		await clipboard.schedule(copied, 0);
		expect(fake.session.has(CLIPBOARD_KEY)).toBe(false);
		expect(fake.alarms.has(CLIPBOARD_ALARM)).toBe(false);

		expect(await clipboard.enable()).toBe(true);
		expect(await clipboard.enabled()).toBe(true);
	});

	test("never clears without the permission, even with a clear already planned", async () => {
		const fake = allowed();
		await scheduled(fake);
		fake.granted.delete("clipboardRead");

		await clearScheduledClipboard(fake.api, true);
		expect(await navigator.clipboard.readText()).toBe(copied);
		expect(fake.session.has(CLIPBOARD_KEY)).toBe(false);
	});

	test("turning it off forgets the planned clear and gives the permission back", async () => {
		const fake = allowed();
		const clipboard = extensionPlatform(fake.api).backgroundClipboard!;
		await clipboard.schedule(copied, 30);

		await clipboard.disable();
		expect(fake.session.has(CLIPBOARD_KEY)).toBe(false);
		expect(fake.alarms.has(CLIPBOARD_ALARM)).toBe(false);
		expect(fake.granted.has("clipboardRead")).toBe(false);
	});

	test("reports a refused permission", async () => {
		const fake = fakeApi();
		fake.denyPermissions();
		expect(await extensionPlatform(fake.api).backgroundClipboard!.enable()).toBe(false);
	});
});

describe("the extension error log", () => {
	test("lives in session storage, shared by the popup and the passkey window", async () => {
		const fake = fakeExtension();
		const entries = [{ time: "2026-12-02T10:00:00.000Z", where: "Saving a passkey", message: "failed" }];
		await extensionPlatform(fake.api, "passkey").errorStore!.write(entries);

		expect(fake.session.get(ERRORS_KEY)).toEqual(entries);
		expect(await extensionPlatform(fake.api, "popup").errorStore!.read()).toEqual(entries);
	});
});
