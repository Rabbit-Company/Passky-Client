import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { classicScript, manifest } from "../scripts/build.ts";
import { readBrowserHelp, setBrowserHelp } from "../src/extension/browser-help.ts";
import { clearScheduledClipboard, clipboardHash } from "../src/extension/clipboard-clear.ts";
import { CLIPBOARD_ALARM, CLIPBOARD_KEY, ERRORS_KEY, LOCK_ALARM, SESSION_KEY, type ExtensionApi } from "../src/platform/extension-api.ts";
import { extensionPlatform } from "../src/platform/extension.ts";
import { enableSiteFeature, finishSiteAccess, siteAccessKey, SITE_ACCESS_LIFETIME } from "../src/extension/site-access.ts";
import { fakeExtension } from "./support/extension.ts";
import { FILL_COMMAND, fillShortcut } from "../src/extension/fill-shortcut.ts";
import { fillCredentials } from "../src/platform/fill.ts";
import {
	SSO_CLEAR,
	SSO_EXISTS,
	SSO_IGNORE,
	SSO_IGNORED_KEY,
	SSO_RETURN,
	SSO_SAVE,
	SSO_SCRIPT,
	SSO_START,
	SSO_THEME_KEY,
	installSsoCapture,
	providerFrom,
} from "../src/extension/sso-capture.ts";
import { readSsoOffer, ssoSaveBroker } from "../src/extension/sso-save.ts";
import {
	LOGIN_CREATE,
	LOGIN_CREATE_READY,
	LOGIN_FILL,
	LOGIN_GET,
	LOGIN_OFFER,
	LOGIN_RETURN,
	LOGIN_SHORTCUT,
	LOGIN_SUBMIT,
	IDENTITY_FILL,
	IDENTITY_GET,
	SSH_CREATE,
	SSH_FILL,
	SSH_GET,
	installLoginAssistant,
} from "../src/extension/login-assistant.ts";

const shadowRoots = new WeakMap<Element, ShadowRoot>();
const originalAttachShadow = Element.prototype.attachShadow;

beforeAll(() => {
	Element.prototype.attachShadow = function (init) {
		const root = originalAttachShadow.call(this, init);
		shadowRoots.set(this, root);
		return root;
	};
});

afterAll(() => {
	Element.prototype.attachShadow = originalAttachShadow;
});

function fakeApi(
	tab: { id?: number; url?: string } | null = {
		id: 7,
		url: "https://burrowgate.org/login",
	},
) {
	return fakeExtension(tab);
}

/** Page scripts capture nothing until they know what is turned on. */
const settingsRead = () => Bun.sleep(5);

test("extension scripts find their files without import.meta, which Safari refuses in plain scripts", () => {
	const code = 'A=new URL("argon2id_wasm_bg.wasm",import.meta.url);B=new URL("./worker.js",import.meta.url)';
	expect(classicScript(code)).toBe('A=new URL("argon2id_wasm_bg.wasm",self.location.href);B=new URL("./worker.js",self.location.href)');
});

describe("the extension platform", () => {
	test("keeps rapid changes to different browser help switches", async () => {
		const fake = fakeApi();
		await Promise.all([setBrowserHelp({ ...fake.api }, "suggestLogins", false), setBrowserHelp({ ...fake.api }, "saveCards", false)]);
		expect(await readBrowserHelp(fake.api)).toMatchObject({ suggestLogins: false, saveCards: false });
	});

	test("keeps existing browser help choices when changing one switch", async () => {
		const fake = fakeApi();
		fake.local.set("passky-browser-help", { suggestLogins: false, saveCards: false });
		await setBrowserHelp(fake.api, "saveCards", true);
		expect(await readBrowserHelp(fake.api)).toMatchObject({ suggestLogins: false, saveCards: true });
	});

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

	test("clears captured passwords when the vault locks or signs out", async () => {
		const fake = fakeApi();
		const platform = extensionPlatform(fake.api);
		const key = "passky-login-pending-7";
		fake.session.set(key, { password: "Secret-1" });
		fake.alarms.set(key, Date.now() + 60_000);
		await platform.session!.save({ kind: "rest", session: { keys: null } }, Date.now() + 60_000);
		expect(fake.session.has(key)).toBe(false);
		expect(fake.alarms.has(key)).toBe(false);
		fake.session.set(key, { password: "Secret-2" });
		fake.alarms.set(key, Date.now() + 60_000);
		await platform.session!.clear();
		expect(fake.session.has(key)).toBe(false);
		expect(fake.alarms.has(key)).toBe(false);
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

		expect(tab!.url).toBe("https://burrowgate.org/login");
		expect(await tab!.fill("alice", "s3cret", "burrowgate.org")).toBe("filled");
		expect(fake.injected).toEqual([
			{
				target: { tabId: 7 },
				func: fillCredentials,
				args: ["alice", "s3cret", "burrowgate.org", "", ""],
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
			await popup.openInTab!("transfer");
			expect(fake.opened).toEqual(["chrome-extension://passky-id/index.html?view=tab", "chrome-extension://passky-id/index.html?view=tab&section=transfer"]);
			expect(closed).toEqual([true, true]);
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

describe("SSO detection in the extension", () => {
	test("detects provider sign-in controls and ignores ordinary links", () => {
		const button = document.createElement("button");
		button.textContent = "Continue with Google";
		expect(providerFrom(button)).toBe("Google");
		button.textContent = "Google help";
		expect(providerFrom(button)).toBe("");
		const link = document.createElement("a");
		link.href = "https://github.com/login/oauth/authorize?client_id=abc";
		expect(providerFrom(link)).toBe("GitHub");
		const form = document.createElement("form");
		form.action = "https://auth.rabbitpay.net/auth/github";
		const github = document.createElement("button");
		github.type = "submit";
		github.textContent = "GitHub";
		form.append(github);
		expect(providerFrom(github)).toBe("GitHub");
		form.action = "https://auth.rabbitpay.net/profile";
		expect(providerFrom(github)).toBe("");
		const sso = document.createElement("a");
		sso.href = "https://auth.rabbitpay.net/sso";
		sso.textContent = "Single sign-on";
		expect(providerFrom(sso)).toBe("SSO");
		const linkedin = document.createElement("a");
		linkedin.href = "https://practice.expandtesting.com/notes/app/auth/linkedin";
		linkedin.textContent = "Login with LinkedIn ";
		expect(providerFrom(linkedin)).toBe("LinkedIn");
		linkedin.textContent = "Register with LinkedIn";
		expect(providerFrom(linkedin)).toBe("LinkedIn");
		linkedin.textContent = "LinkedIn";
		expect(providerFrom(linkedin)).toBe("LinkedIn");
		linkedin.href = "https://www.linkedin.com/oauth/v2/authorization?client_id=abc";
		linkedin.textContent = "Continue";
		expect(providerFrom(linkedin)).toBe("LinkedIn");
	});

	test("offers to save after a provider click and opens a prefilled vault item", async () => {
		const fake = fakeApi({ id: 9, url: "https://app.passky.test/login" });
		fake.local.set(SSO_THEME_KEY, "dark");
		fake.setSender({ id: "passky-id", tab: { id: 9, url: "https://app.passky.test/login" } });
		ssoSaveBroker(fake.api);
		const stop = installSsoCapture(fake.api);
		await settingsRead();
		try {
			const button = document.createElement("button");
			button.textContent = "Sign in with Google";
			document.body.append(button);
			button.click();
			window.dispatchEvent(new Event("blur"));
			window.dispatchEvent(new Event("focus"));
			await Bun.sleep(0);
			const prompt = document.documentElement.querySelector<HTMLElement>("div[style*='2147483647']")!;
			expect(prompt.shadowRoot).toBeNull();
			expect(shadowRoots.get(prompt)?.textContent).toContain("Remember sign in with Google?");
			expect(shadowRoots.get(prompt)?.textContent).toContain("without saving a password");
			expect(prompt.dataset.theme).toBe("dark");
			const save = shadowRoots.get(prompt)!.querySelector<HTMLButtonElement>("button.primary")!;
			expect(save.textContent).toBe("Save in Passky");
			save.click();
			await Bun.sleep(20);
			expect(fake.opened).toHaveLength(1);
			const id = new URL(fake.opened[0]!).searchParams.get("sso")!;
			expect(await readSsoOffer(fake.api, id)).toEqual({ website: "app.passky.test", provider: "Google" });
		} finally {
			stop();
			sessionStorage.removeItem("passky-sso-pending");
			document.body.replaceChildren();
		}
	});

	test("does not offer to save an SSO provider already in Passky", async () => {
		const fake = fakeApi();
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			if ((message as { type?: string }).type === SSO_EXISTS) respond(true);
		});
		const stop = installSsoCapture(fake.api);
		await settingsRead();
		try {
			const button = document.createElement("button");
			button.textContent = "Sign in with GitHub";
			document.body.append(button);
			button.click();
			window.dispatchEvent(new Event("blur"));
			window.dispatchEvent(new Event("focus"));
			await Bun.sleep(0);
			expect(document.documentElement.querySelector("div[style*='2147483647']")).toBeNull();
			expect(sessionStorage.getItem("passky-sso-pending")).toBeNull();
		} finally {
			stop();
			sessionStorage.removeItem("passky-sso-pending");
			document.body.replaceChildren();
		}
	});

	test("ignores extension calls from an invalidated content script", async () => {
		const fake = fakeApi();
		fake.api.runtime.sendMessage = () => {
			throw new Error("Extension context invalidated.");
		};
		fake.api.storage.local.get = () => {
			throw new Error("Extension context invalidated.");
		};
		const stop = installSsoCapture(fake.api);
		await settingsRead();
		const stopLogin = installLoginAssistant(fake.api);
		try {
			const button = document.createElement("button");
			button.textContent = "Sign in with GitHub";
			const input = document.createElement("input");
			input.type = "email";
			document.body.append(button, input);
			document.dispatchEvent(new Event("DOMContentLoaded"));
			input.focus();
			button.click();
			window.dispatchEvent(new Event("blur"));
			window.dispatchEvent(new Event("focus"));
			await Bun.sleep(0);
			expect(document.documentElement.querySelector("div[style*='2147483647']")).toBeNull();
		} finally {
			stopLogin();
			stop();
			sessionStorage.removeItem("passky-sso-pending");
			document.body.replaceChildren();
		}
	});

	test("handles rejected extension calls after a login form submits", async () => {
		const fake = fakeApi();
		fake.api.runtime.sendMessage = async () => {
			throw new Error("Extension context invalidated.");
		};
		fake.api.storage.local.get = async () => {
			throw new Error("Extension context invalidated.");
		};
		const stopSso = installSsoCapture(fake.api);
		const stopLogin = installLoginAssistant(fake.api);
		try {
			const form = document.createElement("form");
			form.action = "https://app.passky.test/simpleFormAuth/";
			const email = document.createElement("input");
			email.type = "email";
			email.value = "user@example.com";
			const password = document.createElement("input");
			password.type = "password";
			password.value = "Secret-1";
			form.append(email, password);
			document.body.append(form);
			document.dispatchEvent(new Event("DOMContentLoaded"));
			email.focus();
			form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
			form.remove();
			await Bun.sleep(450);
			expect(document.documentElement.querySelector("div[style*='2147483647']")).toBeNull();
		} finally {
			stopLogin();
			stopSso();
			sessionStorage.removeItem("passky-login-username");
			document.body.replaceChildren();
		}
	});

	test("shares the extension theme with page offers", async () => {
		const fake = fakeApi();
		const old = localStorage.getItem("passky:settings");
		try {
			localStorage.setItem("passky:settings", JSON.stringify({ theme: "dark" }));
			const store = extensionPlatform(fake.api).store;
			await store.get("settings");
			expect(fake.local.get(SSO_THEME_KEY)).toBe("dark");
			await store.set("settings", JSON.stringify({ theme: "light" }));
			expect(fake.local.get(SSO_THEME_KEY)).toBe("light");
		} finally {
			if (old === null) localStorage.removeItem("passky:settings");
			else localStorage.setItem("passky:settings", old);
		}
	});

	test("remembers ignored sites and lets the user allow offers again", async () => {
		const fake = fakeApi();
		fake.setSender({ id: "passky-id", tab: { id: 9, url: "https://auth.rabbitpay.net/sign-in" } });
		ssoSaveBroker(fake.api);
		expect(await fake.api.runtime.sendMessage({ type: SSO_IGNORE })).toBe(true);
		expect(fake.local.get(SSO_IGNORED_KEY)).toEqual(["rabbitpay.net"]);
		const detection = extensionPlatform(fake.api).ssoDetection!;
		expect(await detection.ignoredSites()).toEqual(["rabbitpay.net"]);
		await detection.forgetSite("rabbitpay.net");
		expect(await detection.ignoredSites()).toEqual([]);
	});

	test("does not offer to save on an ignored site", async () => {
		const fake = fakeApi();
		fake.local.set(SSO_IGNORED_KEY, ["passky.test"]);
		const stop = installSsoCapture(fake.api);
		await settingsRead();
		try {
			const button = document.createElement("button");
			button.textContent = "Sign in with Google";
			document.body.append(button);
			button.click();
			window.dispatchEvent(new Event("blur"));
			window.dispatchEvent(new Event("focus"));
			await Bun.sleep(0);
			expect(document.documentElement.querySelector("div[style*='2147483647']")).toBeNull();
		} finally {
			stop();
			sessionStorage.removeItem("passky-sso-pending");
			document.body.replaceChildren();
		}
	});

	test("does not offer to remember a provider when that is turned off", async () => {
		const fake = fakeApi();
		const asked: unknown[] = [];
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			asked.push((message as { type?: string }).type);
			respond(false);
		});
		const help = extensionPlatform(fake.api).ssoDetection!;
		await help.setAction("saveProviders", false);
		const stop = installSsoCapture(fake.api);
		await settingsRead();
		try {
			const button = document.createElement("button");
			button.textContent = "Sign in with Google";
			document.body.append(button);
			button.click();
			expect(sessionStorage.getItem("passky-sso-pending")).toBeNull();
			expect(asked).not.toContain(SSO_START);

			// Turned off after the click, before coming back.
			await help.setAction("saveProviders", true);
			await settingsRead();
			button.click();
			expect(asked).toContain(SSO_START);
			await help.setAction("saveProviders", false);
			window.dispatchEvent(new Event("blur"));
			window.dispatchEvent(new Event("focus"));
			await Bun.sleep(10);
			expect(asked).toContain(SSO_CLEAR);
			expect(asked).not.toContain(SSO_EXISTS);
			expect(sessionStorage.getItem("passky-sso-pending")).toBeNull();
			expect(document.documentElement.querySelector("div[style*='2147483647']")).toBeNull();
		} finally {
			stop();
			sessionStorage.removeItem("passky-sso-pending");
			document.body.replaceChildren();
		}
	});

	test("recognizes a provider return on a sibling site after external authentication", async () => {
		const fake = fakeApi();
		ssoSaveBroker(fake.api);
		fake.setSender({ id: "passky-id", tab: { id: 9, url: "https://auth.rabbitpay.net/sign-in" } });
		expect(await fake.api.runtime.sendMessage({ type: SSO_START, provider: "GitHub" })).toBe(true);
		fake.setSender({ id: "passky-id", tab: { id: 9, url: "https://github.com/login/oauth/authorize" } });
		expect(await fake.api.runtime.sendMessage({ type: SSO_RETURN })).toBeNull();
		fake.setSender({ id: "passky-id", tab: { id: 9, url: "https://app.rabbitpay.net/" } });
		expect(await fake.api.runtime.sendMessage({ type: SSO_RETURN })).toBe("GitHub");
		expect(await fake.api.runtime.sendMessage({ type: SSO_RETURN })).toBeNull();
		expect(await fake.api.runtime.sendMessage({ type: SSO_SAVE, provider: "GitHub" })).toBe(true);
		const id = new URL(fake.opened[0]!).searchParams.get("sso")!;
		expect(await readSsoOffer(fake.api, id)).toEqual({ website: "rabbitpay.net", provider: "GitHub" });
	});

	test("does not treat separate public suffix tenants as one SSO site", async () => {
		const fake = fakeApi();
		ssoSaveBroker(fake.api);
		fake.setSender({ id: "passky-id", tab: { id: 9, url: "https://alice.github.io/login" } });
		expect(await fake.api.runtime.sendMessage({ type: SSO_START, provider: "GitHub" })).toBe(true);
		fake.setSender({ id: "passky-id", tab: { id: 9, url: "https://bob.github.io/" } });
		expect(await fake.api.runtime.sendMessage({ type: SSO_RETURN })).toBeNull();
	});

	test("finishes turning on help on websites in the background when the prompt closed the popup", async () => {
		const fake = fakeApi();
		finishSiteAccess(fake.api);
		fake.closePopupOnPrompt();
		void extensionPlatform(fake.api).ssoDetection!.enable();
		await Bun.sleep(10);
		expect(fake.scripts.has(SSO_SCRIPT)).toBe(true);
		expect(fake.local.has(siteAccessKey("sso"))).toBe(false);

		void extensionPlatform(fake.api).passkeyProvider!.enable();
		await Bun.sleep(10);
		expect(await extensionPlatform(fake.api).passkeyProvider!.enabled()).toBe(true);
	});

	test("turns on only what was asked for recently when website access is given", async () => {
		let now = 1_000_000;
		const fake = fakeApi();
		finishSiteAccess(fake.api, () => now);
		await fake.api.storage.local.set({ [siteAccessKey("sso")]: now });
		now += SITE_ACCESS_LIFETIME + 1;
		await fake.api.permissions.request({ origins: ["https://*/*", "http://localhost/*"] });
		await Bun.sleep(10);
		expect(fake.scripts.size).toBe(0);
		expect(fake.local.has(siteAccessKey("sso"))).toBe(false);
	});

	test("asks for website access before waiting on anything, as Safari requires during the tap", async () => {
		const fake = fakeApi();
		let asked = false;
		const request = fake.api.permissions.request;
		fake.api.permissions.request = (permissions) => {
			asked = true;
			return request(permissions);
		};
		const enabling = enableSiteFeature(fake.api, "passkeys");
		expect(asked).toBe(true);
		expect(await enabling).toBe(true);
	});

	test("keeps website access while either passkeys or SSO detection is enabled", async () => {
		const fake = fakeApi();
		const platform = extensionPlatform(fake.api);
		await platform.ssoDetection!.enable();
		expect(fake.scripts.has(SSO_SCRIPT)).toBe(true);
		await platform.passkeyProvider!.enable();
		await platform.ssoDetection!.disable();
		expect(await platform.passkeyProvider!.enabled()).toBe(true);
		await platform.passkeyProvider!.disable();
		expect(fake.granted.has("https://*/*")).toBe(false);
	});
});

/** What Passky shows over the page: the button inside the field and the menu it opens. */
function overField(roots: WeakMap<Element, ShadowRoot> = shadowRoots) {
	const shadows = [...document.querySelectorAll("[popover=manual]")].map((host) => roots.get(host)!);
	return {
		button: shadows.find((root) => !root.querySelector(".panel"))?.querySelector("button") ?? null,
		menu: shadows.find((root) => root.querySelector(".panel")) ?? null,
	};
}

describe("login suggestions on websites", () => {
	test("does not capture a Passky web vault master password", async () => {
		const fake = fakeApi();
		const captured: unknown[] = [];
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			if ((message as { type?: string }).type === LOGIN_SUBMIT) captured.push(message);
			respond(null);
		});
		const marker = document.createElement("meta");
		marker.name = "passky-vault";
		marker.content = "true";
		document.head.append(marker);
		const previousTitle = document.title;
		const script = document.createElement("script");
		const app = document.createElement("div");
		const stop = installLoginAssistant(fake.api);
		await settingsRead();
		try {
			const form = document.createElement("form");
			const username = document.createElement("input");
			username.type = "text";
			username.name = "username";
			username.value = "alice";
			const password = document.createElement("input");
			password.type = "password";
			password.value = "master password";
			form.append(username, password);
			document.body.append(form);
			form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
			expect(captured).toHaveLength(0);
			expect(await Bun.file(new URL("../src/index.html", import.meta.url)).text()).toContain('name="passky-vault"');
			marker.remove();
			document.title = "Passky";
			script.type = "module";
			script.src = "app.js";
			app.id = "app";
			document.head.append(script);
			document.body.append(app);
			form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
			expect(captured).toHaveLength(0);
		} finally {
			stop();
			marker.remove();
			script.remove();
			document.title = previousTitle;
			document.body.replaceChildren();
		}
	});

	test("suppresses browser autocomplete when the menu opens by itself and Passky has a matching login", async () => {
		const fake = fakeApi();
		await setBrowserHelp(fake.api, "openMenu", true);
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			respond((message as { type?: string }).type === LOGIN_GET ? [{ id: 7, username: "test543", website: "expandtesting.com" }] : null);
		});
		const input = document.createElement("input");
		input.type = "email";
		input.name = "email";
		document.body.append(input);
		const stop = installLoginAssistant(fake.api);
		await settingsRead();
		try {
			document.dispatchEvent(new Event("DOMContentLoaded"));
			await Bun.sleep(5);
			expect(input.autocomplete).toBe("off");
			expect(input.dataset.passkyAutocomplete).toBe("");
			input.focus();
			await Bun.sleep(5);
			expect(overField().menu).not.toBeNull();
			input.value = "t";
			input.dispatchEvent(new Event("input", { bubbles: true }));
			expect(overField().menu).toBeNull();
			expect(input.autocomplete).toBe("off");
			input.click();
			await Bun.sleep(5);
			expect(overField().menu).not.toBeNull();
		} finally {
			stop();
			expect(input.hasAttribute("autocomplete")).toBe(false);
			expect(input.hasAttribute("data-passky-autocomplete")).toBe(false);
			document.body.replaceChildren();
		}
	});

	test("fills the only login for the site when the keyboard shortcut is pressed", async () => {
		const fake = fakeApi();
		const fills: unknown[] = [];
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			const type = (message as { type?: string }).type;
			if (type === LOGIN_GET) return void respond([{ id: 7, username: "ana", website: "burrowgate.org" }]);
			if (type === LOGIN_FILL) {
				fills.push(message);
				return void respond({ filled: true, copyCode: "" });
			}
		});
		const username = document.createElement("input");
		username.type = "email";
		const password = document.createElement("input");
		password.type = "password";
		document.body.append(username, password);
		const stop = installLoginAssistant(fake.api);
		await settingsRead();
		try {
			const handled = await fake.api.runtime.sendMessage({ type: LOGIN_SHORTCUT });
			await Bun.sleep(5);
			expect(handled).toBe(true);
			expect(fills).toEqual([{ type: LOGIN_FILL, id: 7 }]);
			expect(overField().menu).toBeNull();
		} finally {
			stop();
			document.body.replaceChildren();
		}
	});

	test("opens the menu on the login field for the keyboard shortcut when the site has more logins", async () => {
		const fake = fakeApi();
		const fills: unknown[] = [];
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			const type = (message as { type?: string }).type;
			if (type === LOGIN_GET)
				return void respond([
					{ id: 7, username: "ana", website: "burrowgate.org" },
					{ id: 8, username: "ana.work", website: "burrowgate.org" },
				]);
			if (type === LOGIN_FILL) fills.push(message);
			respond(null);
		});
		const search = document.createElement("input");
		search.type = "search";
		const username = document.createElement("input");
		username.type = "email";
		document.body.append(search, username);
		const stop = installLoginAssistant(fake.api);
		await settingsRead();
		try {
			search.focus();
			await fake.api.runtime.sendMessage({ type: LOGIN_SHORTCUT });
			await Bun.sleep(10);
			// The menu opens under the login field and takes the focus, as it does from the Passky button.
			expect(document.activeElement).not.toBe(search);
			expect(overField().menu?.querySelectorAll(".option")).toHaveLength(2);
			expect(fills).toEqual([]);
		} finally {
			stop();
			document.body.replaceChildren();
		}
	});

	test("ignores the keyboard shortcut after it was stopped, and on pages without a login field", async () => {
		const fake = fakeApi();
		const asked: unknown[] = [];
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			if ((message as { type?: string }).type === LOGIN_GET) asked.push(message);
			respond([{ id: 7, username: "ana", website: "burrowgate.org" }]);
		});
		const stop = installLoginAssistant(fake.api);
		await settingsRead();
		try {
			await fake.api.runtime.sendMessage({ type: LOGIN_SHORTCUT });
			await Bun.sleep(5);
			expect(asked).toEqual([]);
		} finally {
			stop();
		}
		const field = document.createElement("input");
		field.type = "password";
		document.body.append(field);
		await fake.api.runtime.sendMessage({ type: LOGIN_SHORTCUT });
		await Bun.sleep(5);
		expect(asked).toEqual([]);
		document.body.replaceChildren();
	});

	test("leaves browser autocomplete alone without a matching Passky login", async () => {
		const fake = fakeApi();
		fake.api.runtime.onMessage.addListener((_message, _sender, respond) => respond([]));
		const input = document.createElement("input");
		input.type = "email";
		input.autocomplete = "email";
		document.body.append(input);
		const stop = installLoginAssistant(fake.api);
		await settingsRead();
		try {
			document.dispatchEvent(new Event("DOMContentLoaded"));
			await Bun.sleep(0);
			expect(input.autocomplete).toBe("email");
			expect(input.hasAttribute("data-passky-autocomplete")).toBe(false);
		} finally {
			stop();
			document.body.replaceChildren();
		}
	});

	test("offers identities in the fields of an address, but not in a sign-in or a newsletter", async () => {
		const fake = fakeApi();
		const filled: { id: number; marked: string | undefined }[] = [];
		const originalRect = HTMLElement.prototype.getBoundingClientRect;
		HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 30, width: 200, height: 30 }) as DOMRect;
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			const request = message as { type?: string; id?: number };
			if (request.type === IDENTITY_FILL) filled.push({ id: request.id!, marked: document.querySelector<HTMLElement>("[data-passky-identity]")?.id });
			respond(request.type === IDENTITY_GET ? [{ id: 4, title: "Home", detail: "Ana Novak, Ljubljana" }] : request.type === LOGIN_GET ? [] : true);
		});
		document.body.innerHTML = `<form><input id="name" name="full_name"><input id="street" name="address1" autocomplete="street-address"></form>
			<form><input id="news" type="email" name="newsletter"></form>`;
		const field = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)!;
		const stop = installLoginAssistant(fake.api);
		await settingsRead();
		try {
			field("news").focus();
			await Bun.sleep(5);
			expect(overField().button).toBeNull();

			field("street").focus();
			await Bun.sleep(5);
			expect(overField().button).not.toBeNull();
			overField().button!.click();
			await Bun.sleep(5);
			expect(overField().menu!.textContent).toContain("Passky identities");
			expect(overField().menu!.textContent).toContain("Ana Novak, Ljubljana");
			expect(field("street").autocomplete).toBe("off");
			overField().menu!.querySelector<HTMLButtonElement>(".option")!.click();
			await Bun.sleep(5);
			expect(filled).toEqual([{ id: 4, marked: "street" }]);
			expect(field("street").autocomplete).toBe("street-address");
			expect(overField().button).toBeNull();
		} finally {
			stop();
			HTMLElement.prototype.getBoundingClientRect = originalRect;
			document.body.replaceChildren();
		}
	});

	test("offers saved SSH keys and creation in a public key textarea", async () => {
		const fake = fakeApi();
		const actions: { type: string; id?: number; marked?: string }[] = [];
		const originalRect = HTMLElement.prototype.getBoundingClientRect;
		HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 60, width: 200, height: 60 }) as DOMRect;
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			const request = message as { type?: string; id?: number; target?: string };
			if (request.type === SSH_FILL || request.type === SSH_CREATE)
				actions.push({ type: request.type, id: request.id, marked: document.querySelector("#ssh-key")?.getAttribute("data-passky-ssh-target") ?? undefined });
			respond(request.type === SSH_GET ? { keys: [{ id: 8, title: "CI key" }], canCreate: true } : true);
		});
		document.body.innerHTML = `<label for="ssh-key">Your SSH Public Key</label><textarea id="ssh-key" name="sshKey" autocomplete="on"></textarea>
			<label for="private">SSH private key</label><textarea id="private"></textarea>`;
		const publicField = document.querySelector<HTMLTextAreaElement>("#ssh-key")!;
		const stop = installLoginAssistant(fake.api);
		await settingsRead();
		try {
			document.querySelector<HTMLTextAreaElement>("#private")!.focus();
			await Bun.sleep(5);
			expect(overField().button).toBeNull();
			publicField.focus();
			await Bun.sleep(5);
			expect(overField().button).not.toBeNull();
			overField().button!.click();
			await Bun.sleep(5);
			expect(publicField.autocomplete).toBe("off");
			const options = [...overField().menu!.querySelectorAll<HTMLButtonElement>(".option")];
			expect(options.map((option) => option.textContent)).toEqual(["CCI keySSH public key›", "+Create a new SSH keyOpen the Passky key editor›"]);
			options[0]!.click();
			await Bun.sleep(5);
			expect(actions[0]).toMatchObject({ type: SSH_FILL, id: 8, marked: expect.any(String) });
			expect(publicField.hasAttribute("data-passky-ssh-target")).toBe(false);
			expect(publicField.autocomplete).toBe("on");

			publicField.blur();
			publicField.focus();
			await Bun.sleep(5);
			overField().button!.click();
			await Bun.sleep(5);
			overField().menu!.querySelectorAll<HTMLButtonElement>(".option")[1]!.click();
			await Bun.sleep(5);
			expect(actions[1]?.type).toBe(SSH_CREATE);
		} finally {
			stop();
			HTMLElement.prototype.getBoundingClientRect = originalRect;
			document.body.replaceChildren();
		}
	});

	test("opens the menu from the button or the down arrow and closes it with Escape or typing", async () => {
		const fake = fakeApi();
		const filled: number[] = [];
		const escapes: string[] = [];
		let logins = [1, 2].map((id) => ({ id, username: `account${id}`, website: "passky.org" }));
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			const request = message as { type?: string; id?: number };
			if (request.type === LOGIN_FILL) filled.push(request.id!);
			respond(request.type === LOGIN_GET ? logins : null);
		});
		document.body.innerHTML = `<form action="/login"><input id="user" type="email" autocomplete="username"><input id="note" type="text"></form>`;
		const input = document.querySelector<HTMLInputElement>("#user")!;
		const note = document.querySelector<HTMLInputElement>("#note")!;
		let blurCount = 0;
		input.addEventListener("blur", () => (blurCount += 1));
		const stop = installLoginAssistant(fake.api);
		await settingsRead();
		const pageKeys = (event: KeyboardEvent) => void escapes.push(event.key);
		document.addEventListener("keydown", pageKeys);
		const press = async (key: string, target: Element = input) => {
			target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
			await Bun.sleep(5);
		};
		const focus = async (field: HTMLInputElement) => {
			field.focus();
			field.click();
			await Bun.sleep(5);
		};
		try {
			await focus(input);
			expect(overField().button?.title).toBe("Open Passky");
			expect(overField().menu).toBeNull();
			expect(input.autocomplete).toBe("username");

			overField().button!.click();
			await Bun.sleep(30);
			expect(overField().menu?.textContent).toContain("account2");
			expect(input.autocomplete).toBe("off");
			expect(blurCount).toBe(1);
			expect(document.activeElement === overField().menu?.host).toBe(true);
			overField().button!.click();
			await Bun.sleep(5);
			expect(overField().menu).toBeNull();
			expect(input.autocomplete).toBe("username");
			expect(document.activeElement).toBe(input);

			await press("ArrowDown");
			expect(overField().menu).not.toBeNull();
			await press("Escape");
			expect(overField().menu).toBeNull();
			expect(overField().button).not.toBeNull();
			expect(escapes).toEqual([]);
			await press("Escape");
			expect(escapes).toEqual(["Escape"]);

			await press("ArrowDown");
			input.value = "a";
			input.dispatchEvent(new Event("input", { bubbles: true }));
			expect(overField().menu).toBeNull();
			expect(overField().button).not.toBeNull();

			await focus(note);
			expect(overField()).toEqual({ button: null, menu: null });

			await focus(input);
			logins = [];
			overField().button!.click();
			await Bun.sleep(5);
			expect(overField()).toEqual({ button: null, menu: null });
			expect(filled).toEqual([]);
		} finally {
			document.removeEventListener("keydown", pageKeys);
			stop();
			document.body.replaceChildren();
		}
	});

	test("shows the button in a field that already has the cursor, inside the dialog of that field", async () => {
		const fake = fakeApi();
		fake.api.runtime.onMessage.addListener((message, _sender, respond) =>
			respond((message as { type?: string }).type === LOGIN_GET ? [{ id: 7, username: "alice", website: "passky.org" }] : null),
		);
		document.body.innerHTML = `<dialog open><input type="email"></dialog>`;
		document.querySelector("input")!.focus();
		const stop = installLoginAssistant(fake.api);
		await settingsRead();
		try {
			await Bun.sleep(5);
			expect(document.querySelector("dialog > [popover=manual]")).not.toBeNull();
			document.querySelector("dialog")!.remove();
			await Bun.sleep(250);
			expect(overField().button).toBeNull();
		} finally {
			stop();
			document.body.replaceChildren();
		}
	});

	test("shows a matching account and copies its MFA code when the page has no field", async () => {
		const fake = fakeApi();
		const filled: number[] = [];
		let password: HTMLInputElement | null = null;
		let focusedDuringFill = false;
		let lookups = 0;
		const roots = new WeakMap<Element, ShadowRoot>();
		const attachShadow = Element.prototype.attachShadow;
		Element.prototype.attachShadow = function (init) {
			const root = attachShadow.call(this, init);
			roots.set(this, root);
			return root;
		};
		await navigator.clipboard.writeText("");
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			const request = message as { type?: string; id?: number };
			if (request.type === LOGIN_GET) {
				lookups += 1;
				respond([7, 8, 9, 10].map((id) => ({ id, username: id === 7 ? "octocat" : `account${id}`, website: "app.passky.test" })));
			}
			if (request.type === LOGIN_FILL) {
				filled.push(request.id!);
				password?.focus();
				focusedDuringFill = document.activeElement === password;
				respond({ filled: true, copyCode: "123456" });
			}
			if (request.type === LOGIN_RETURN) respond(null);
		});
		const stop = installLoginAssistant(fake.api);
		await settingsRead();
		try {
			const input = document.createElement("input");
			input.type = "email";
			password = document.createElement("input");
			password.type = "password";
			document.body.append(input, password);
			input.focus();
			input.click();
			await Bun.sleep(5);
			expect(lookups).toBe(1);
			overField(roots).button!.click();
			await Bun.sleep(5);
			const menu = overField(roots).menu!;
			expect(menu.host.shadowRoot).toBeNull();
			expect(menu.textContent).toContain("octocat");
			expect(menu.querySelectorAll('button[role="option"]')).toHaveLength(4);
			expect(lookups).toBe(2);
			menu.querySelector("button")!.click();
			expect(filled).toEqual([7]);
			await Bun.sleep(0);
			expect(focusedDuringFill).toBe(true);
			expect(document.activeElement).not.toBe(password);
			expect(document.querySelector("[popover=manual]")).toBeNull();
			expect(await navigator.clipboard.readText()).toBe("123456");
		} finally {
			Element.prototype.attachShadow = attachShadow;
			stop();
			await navigator.clipboard.writeText("");
			document.body.replaceChildren();
		}
	});

	test("captures a submitted login and marks a sign-up form", async () => {
		const fake = fakeApi();
		const captured: unknown[] = [];
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			if ((message as { type?: string }).type === LOGIN_SUBMIT) captured.push(message);
			respond(null);
		});
		const stop = installLoginAssistant(fake.api);
		await settingsRead();
		try {
			const form = document.createElement("form");
			form.action = "https://app.passky.test/login";
			const username = document.createElement("input");
			username.type = "email";
			username.value = "alice@example.com";
			const password = document.createElement("input");
			password.type = "password";
			password.value = "Secret-1";
			form.append(username, password);
			document.body.append(form);
			form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
			expect(captured).toEqual([{ type: LOGIN_SUBMIT, username: "alice@example.com", password: "Secret-1" }]);
			form.action = "https://app.passky.test/register";
			form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
			expect(captured.pop()).toEqual({ type: LOGIN_SUBMIT, username: "alice@example.com", password: "Secret-1", signup: true });
			form.action = "https://app.passky.test/login";
			password.remove();
			form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
			username.remove();
			password.value = "Secret-2";
			form.append(password);
			form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
			expect(captured[1]).toEqual({ type: LOGIN_SUBMIT, username: "alice@example.com", password: "Secret-2" });
		} finally {
			stop();
			sessionStorage.removeItem("passky-login-username");
			document.body.replaceChildren();
		}
	});

	test("captures the Expand Testing login form with a new-password hint", async () => {
		const fake = fakeApi();
		const captured: unknown[] = [];
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			if ((message as { type?: string }).type === LOGIN_SUBMIT) captured.push(message);
			respond(null);
		});
		const stop = installLoginAssistant(fake.api);
		await settingsRead();
		try {
			const form = document.createElement("form");
			form.name = "login";
			form.id = "login";
			form.action = "https://practice.expandtesting.com/authenticate";
			const username = document.createElement("input");
			username.type = "text";
			username.name = "username";
			username.autocomplete = "off";
			username.value = "practice";
			const password = document.createElement("input");
			password.type = "password";
			password.name = "password";
			password.autocomplete = "new-password";
			password.value = "SuperSecretPassword!";
			form.append(username, password);
			document.body.append(form);
			form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
			expect(captured).toEqual([{ type: LOGIN_SUBMIT, username: "practice", password: "SuperSecretPassword!" }]);
			form.action = "https://practice.expandtesting.com/register";
			form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
			expect(captured[1]).toEqual({ type: LOGIN_SUBMIT, username: "practice", password: "SuperSecretPassword!", signup: true });
		} finally {
			stop();
			document.body.replaceChildren();
		}
	});

	test("captures a registration but no mistyped, changed or reset password", async () => {
		const fake = fakeApi();
		const captured: unknown[] = [];
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			if ((message as { type?: string }).type === LOGIN_SUBMIT) captured.push(message);
			respond(null);
		});
		const stop = installLoginAssistant(fake.api);
		await settingsRead();
		const submit = (html: string) => {
			document.body.innerHTML = html;
			document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
			return captured.splice(0);
		};
		const email = `<input id="email" type="email" name="email" autocomplete="email" value="alice@example.com">`;
		const repeated = (first: string, second: string) =>
			`<input type="password" name="password" autocomplete="new-password" value="${first}"><input type="password" name="password_confirmation" autocomplete="new-password" value="${second}">`;
		const signup = { type: LOGIN_SUBMIT, username: "alice@example.com", password: "Secret-1", signup: true };
		try {
			expect(submit(`<form method="POST" action="/form/submit">${email}${repeated("Secret-1", "Secret-1")}</form>`)).toEqual([signup]);
			expect(submit(`<form action="/users">${email}<input type="password" autocomplete="new-password" value="Secret-1"></form>`)).toEqual([signup]);
			expect(
				submit(`<form action="/signup">${email}<input name="username" autocomplete="username" value="alice"><input type="password" value="Secret-1"></form>`),
			).toEqual([{ ...signup, username: "alice", email: "alice@example.com", names: ["alice", "alice@example.com"] }]);

			expect(submit(`<form action="/form/submit">${email}${repeated("Secret-1", "Secret-2")}</form>`)).toEqual([]);
			expect(submit(`<form action="/reset-password">${email}${repeated("Secret-1", "Secret-1")}</form>`)).toEqual([]);
			expect(
				submit(
					`<form action="/account">${email}<input type="password" autocomplete="current-password" value="Secret-0">${repeated("Secret-1", "Secret-1")}</form>`,
				),
			).toEqual([]);
			expect(
				submit(
					`<form action="/account">${email}<input type="password" autocomplete="current-password" value="Secret-1"><input type="password" autocomplete="new-password" value="Secret-1"></form>`,
				),
			).toEqual([]);
		} finally {
			stop();
			sessionStorage.removeItem("passky-login-username");
			document.body.replaceChildren();
		}
	});

	test("reads no password or username of a form that is not going to be saved", async () => {
		const fake = fakeApi();
		const captured: unknown[] = [];
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			if ((message as { type?: string }).type === LOGIN_SUBMIT) captured.push(message);
			respond(null);
		});
		await setBrowserHelp(fake.api, "saveLogins", false);
		const stop = installLoginAssistant(fake.api);
		let read = 0;
		const submit = (action: string, withPassword = true) => {
			document.body.innerHTML = `<form action="${action}"><input type="email" value="alice@example.com">${withPassword ? '<input type="password">' : ""}</form>`;
			const password = document.querySelector("input[type=password]");
			if (password) Object.defineProperty(password, "value", { get: () => ((read += 1), "Secret-1") });
			document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
			return captured.splice(0).length;
		};
		try {
			// Before the settings are known.
			expect(submit("/register")).toBe(0);
			await settingsRead();
			expect(submit("/login")).toBe(0);
			expect(submit("/login", false)).toBe(0);
			expect(sessionStorage.getItem("passky-login-username")).toBeNull();
			expect(read).toBe(0);
			expect(submit("/register")).toBe(1);

			await setBrowserHelp(fake.api, "saveSignups", false);
			await setBrowserHelp(fake.api, "saveLogins", true);
			await settingsRead();
			read = 0;
			expect(submit("/register")).toBe(0);
			expect(read).toBe(0);
			expect(submit("/login")).toBe(1);
		} finally {
			stop();
			sessionStorage.removeItem("passky-login-username");
			document.body.replaceChildren();
		}
	});

	test("offers to create a password only for a new account and passes on what the form says", async () => {
		const fake = fakeApi();
		const sent: { type?: string }[] = [];
		let ready = true;
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			const type = (message as { type?: string }).type;
			sent.push(message as { type?: string });
			respond(type === LOGIN_CREATE_READY ? ready : type === LOGIN_GET ? [] : null);
		});
		const stop = installLoginAssistant(fake.api);
		await settingsRead();
		const menu = () => overField().menu;
		const button = () => overField().button;
		const focus = async (html: string) => {
			(document.activeElement as HTMLElement | null)?.blur();
			document.body.innerHTML = html;
			const field = document.querySelector<HTMLInputElement>("[data-here]")!;
			field.focus();
			await Bun.sleep(5);
			return field;
		};
		const signup = `<form action="/form/submit"><input type="email" name="email" value="alice@example.com"><input data-here type="password" maxlength="20" autocomplete="section-signup new-password"><input type="password" maxlength="16" autocomplete="section-signup new-password"></form>`;
		try {
			const field = await focus(signup);
			button()!.click();
			await Bun.sleep(5);
			expect(menu()?.textContent).toContain("Create a strong password");
			menu()!.querySelector<HTMLButtonElement>("button[role=option]")!.click();
			expect(sent.at(-1)).toEqual({ type: LOGIN_CREATE, username: "", email: "alice@example.com", asks: ["email"], maxLength: 16 } as object);
			expect(field.dataset.passkyCreate).toBe("");
			expect(button()).toBeNull();

			const typing = await focus(signup);
			for (const value of ["M", "", "N"]) {
				typing.value = value;
				typing.dispatchEvent(new Event("input", { bubbles: true }));
				await Bun.sleep(5);
				expect(button() === null).toBe(value !== "");
			}

			await focus(`<form action="/login"><input type="email"><input data-here type="password"></form>`);
			expect(button()).toBeNull();
			await focus(
				`<form action="/reset-password"><input data-here type="password" autocomplete="new-password"><input type="password" autocomplete="new-password"></form>`,
			);
			expect(button()).toBeNull();
			await focus(
				`<form action="/account"><input type="password" autocomplete="current-password"><input data-here type="password" autocomplete="new-password"></form>`,
			);
			expect(button()).toBeNull();
			ready = false;
			await focus(signup);
			expect(button()).toBeNull();
		} finally {
			stop();
			document.body.replaceChildren();
		}
	});

	test("offers a captured login with a clear review action", async () => {
		const fake = fakeApi();
		const sent: string[] = [];
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			const type = (message as { type?: string }).type ?? "";
			sent.push(type);
			respond(type === LOGIN_RETURN ? { website: "passky.test", username: "alice@example.com" } : true);
		});
		const stop = installLoginAssistant(fake.api);
		await settingsRead();
		try {
			document.dispatchEvent(new Event("DOMContentLoaded"));
			await Bun.sleep(0);
			const prompt = document.documentElement.querySelector<HTMLElement>("div[style*='2147483647']")!;
			expect(prompt.shadowRoot).toBeNull();
			expect(shadowRoots.get(prompt)?.textContent).toContain("Save login for passky.test?");
			expect(shadowRoots.get(prompt)?.textContent).toContain("alice@example.com");
			const save = shadowRoots.get(prompt)!.querySelector<HTMLButtonElement>("button.primary")!;
			expect(save.textContent).toBe("Review and save");
			save.click();
			await Bun.sleep(0);
			expect(sent).toContain(LOGIN_OFFER);
		} finally {
			stop();
			document.body.replaceChildren();
		}
	});

	test("rechecks for a submitted login after the next page loads", async () => {
		const fake = fakeApi();
		let returns = 0;
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			if ((message as { type?: string }).type === LOGIN_RETURN) respond(++returns === 1 ? null : { website: "passky.test", username: "alice@example.com" });
			else respond(null);
		});
		const stop = installLoginAssistant(fake.api);
		await settingsRead();
		try {
			document.dispatchEvent(new Event("DOMContentLoaded"));
			await Bun.sleep(650);
			const prompt = document.documentElement.querySelector<HTMLElement>("div[style*='2147483647']");
			expect(returns).toBe(2);
			expect(prompt ? shadowRoots.get(prompt)?.textContent : null).toContain("Save login for passky.test?");
		} finally {
			stop();
			document.body.replaceChildren();
		}
	});

	test("offers a login when a single-page sign-in removes its form", async () => {
		const fake = fakeApi();
		let submitted = false;
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			const type = (message as { type?: string }).type;
			if (type === LOGIN_SUBMIT) submitted = true;
			respond(type === LOGIN_RETURN && submitted ? { website: "passky.test", username: "alice@example.com" } : true);
		});
		const stop = installLoginAssistant(fake.api);
		await settingsRead();
		try {
			const form = document.createElement("form");
			const username = document.createElement("input");
			username.type = "email";
			username.value = "alice@example.com";
			const password = document.createElement("input");
			password.type = "password";
			password.value = "Secret-1";
			form.append(username, password);
			document.body.append(form);
			form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
			form.remove();
			await Bun.sleep(450);
			const prompt = document.documentElement.querySelector<HTMLElement>("div[style*='2147483647']");
			expect(submitted).toBe(true);
			expect(prompt ? shadowRoots.get(prompt)?.textContent : null).toContain("Save login for passky.test?");
		} finally {
			stop();
			document.body.replaceChildren();
		}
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
		const pendingKey = "passky-login-pending-7";
		fake.session.set(pendingKey, { password: "Secret-1" });
		fake.alarms.set(pendingKey, Date.now() + 60_000);
		await fake.fire(pendingKey);
		expect(fake.session.has(pendingKey)).toBe(false);
		fake.session.set(pendingKey, { password: "Secret-2" });
		fake.alarms.set(pendingKey, Date.now() + 60_000);
		await fake.fire("something-else");
		expect((fake.session.get(SESSION_KEY) as { snapshot: typeof snapshot }).snapshot.session.keys).not.toBeNull();

		await fake.fire(LOCK_ALARM);
		const locked = fake.session.get(SESSION_KEY) as {
			snapshot: typeof snapshot;
		};
		expect(locked.snapshot.session.keys).toBeNull();
		expect(locked.snapshot.session.token).toBe("t");
		expect(fake.session.has(pendingKey)).toBe(false);
		expect(fake.alarms.has(pendingKey)).toBe(false);

		fake.session.set(SESSION_KEY, {
			snapshot: { kind: "legacy", keys: { x: 1 }, token: "t" },
			lockAt: 0,
		});
		await fake.fire(LOCK_ALARM);
		expect((fake.session.get(SESSION_KEY) as { snapshot: { keys: unknown } }).snapshot.keys).toBeNull();

		delete (globalThis as { chrome?: ExtensionApi }).chrome;
	});
});

describe("the fill shortcut", () => {
	function shortcutApi(answer: () => Promise<unknown>) {
		const fake = fakeApi({ id: 9, url: "https://burrowgate.org/login" });
		let fire: (command: string, tab?: { id?: number; url?: string }) => void = () => undefined;
		const sent: unknown[] = [];
		fake.api.commands = { onCommand: { addListener: (listener) => void (fire = listener) } };
		fake.api.tabs.sendMessage = (tabId, message, options) => {
			sent.push({ tabId, message, options });
			return answer();
		};
		return { api: fake.api, sent, press: (command: string, tab?: { id?: number; url?: string }) => fire(command, tab) };
	}

	test("asks only the page itself, and fills from the background where Passky has no script", async () => {
		const fallback: unknown[] = [];
		const missing = shortcutApi(() => Promise.reject(new Error("Could not establish connection. Receiving end does not exist.")));
		fillShortcut(missing.api, async (tabId, url) => void fallback.push({ tabId, url }));
		missing.press(FILL_COMMAND, { id: 3, url: "https://lanternfold.net/sign-in" });
		await Bun.sleep(5);
		expect(missing.sent).toEqual([{ tabId: 3, message: { type: LOGIN_SHORTCUT }, options: { frameId: 0 } }]);
		expect(fallback).toEqual([{ tabId: 3, url: "https://lanternfold.net/sign-in" }]);

		// Without a tab from the browser it takes the active one.
		missing.press(FILL_COMMAND);
		await Bun.sleep(5);
		expect(fallback.at(-1)).toEqual({ tabId: 9, url: "https://burrowgate.org/login" });
	});

	test("leaves the page script to it, and ignores other commands", async () => {
		const fallback: unknown[] = [];
		const present = shortcutApi(async () => true);
		fillShortcut(present.api, async (tabId, url) => void fallback.push({ tabId, url }));
		present.press(FILL_COMMAND, { id: 3, url: "https://lanternfold.net/sign-in" });
		present.press("something-else", { id: 3, url: "https://lanternfold.net/sign-in" });
		await Bun.sleep(5);
		expect(present.sent).toHaveLength(1);
		expect(fallback).toEqual([]);
	});

	test("does nothing in a browser without shortcuts", () => {
		const fake = fakeApi();
		expect(() => fillShortcut(fake.api, async () => undefined)).not.toThrow();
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
			expect(keys.sort()).toEqual(["commandFillLogin", "description", "name"]);
			for (const locale of locales) {
				const messages = (await Bun.file(new URL(`../src/extension/_locales/${locale}/messages.json`, import.meta.url)).json()) as Record<
					string,
					{ message: string }
				>;
				expect(Object.keys(messages).sort()).toEqual(
					[
						...keys,
						"ssoDismiss",
						"ssoSaveAction",
						"ssoSavePrompt",
						"ssoSaveHint",
						"ssoNever",
						"loginSuggestions",
						"identitySuggestions",
						"sshSuggestions",
						"sshPublicKey",
						"sshCreate",
						"sshCreateHint",
						"loginOpen",
						"loginSavePrompt",
						"loginReview",
						"loginCreate",
						"loginCreateHint",
						"loginUpdatePrompt",
						"loginReviewUpdate",
						"cardSavePrompt",
						"cardUpdatePrompt",
						"passkeyUpgraded",
						"noticeClose",
					].sort(),
				);
				expect(messages.name!.message.length).toBeLessThanOrEqual(75);
				expect(messages.description!.message.length).toBeLessThanOrEqual(132);
			}
		}
	});

	test("offer a keyboard shortcut that fills the login", () => {
		for (const browser of ["chromium", "firefox", "safari"] as const)
			expect(manifest(browser, "10.0.0").commands).toEqual({
				"fill-login": {
					suggested_key: { default: "Ctrl+Shift+L", mac: "MacCtrl+Shift+L" },
					description: "__MSG_commandFillLogin__",
				},
			});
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
			type: "module",
		});
		expect(manifest("firefox", "10.0.0").background).toEqual({
			scripts: ["background.js"],
			type: "module",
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

	test("give Safari only what Safari supports", () => {
		const safari = manifest("safari", "10.0.0");
		expect(safari.background).toEqual({ service_worker: "background.js" });
		expect(safari.permissions).not.toContain("offscreen");
		expect(safari).not.toHaveProperty("optional_permissions");
		expect(safari).not.toHaveProperty("minimum_chrome_version");
		expect(safari).not.toHaveProperty("browser_specific_settings");
		expect(safari.optional_host_permissions).toEqual(["https://*/*", "http://localhost/*"]);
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
