import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { manifest } from "../scripts/build.ts";
import { clearScheduledClipboard, clipboardHash } from "../src/extension/clipboard-clear.ts";
import { CLIPBOARD_ALARM, CLIPBOARD_KEY, ERRORS_KEY, LOCK_ALARM, SESSION_KEY, type ExtensionApi } from "../src/platform/extension-api.ts";
import { extensionPlatform } from "../src/platform/extension.ts";
import { fakeExtension } from "./support/extension.ts";
import { fillCredentials } from "../src/platform/fill.ts";
import {
	installSsoCapture,
	providerFrom,
	SSO_EXISTS,
	SSO_IGNORE,
	SSO_IGNORED_KEY,
	SSO_RETURN,
	SSO_SAVE,
	SSO_SCRIPT,
	SSO_START,
	SSO_THEME_KEY,
} from "../src/extension/sso-capture.ts";
import { readSsoOffer, ssoSaveBroker } from "../src/extension/sso-save.ts";
import { installLoginAssistant, LOGIN_FILL, LOGIN_GET, LOGIN_OFFER, LOGIN_RETURN, LOGIN_SUBMIT } from "../src/extension/login-assistant.ts";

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
		form.action = "https://auth.planetscale.com/auth/github";
		const github = document.createElement("button");
		github.type = "submit";
		github.textContent = "GitHub";
		form.append(github);
		expect(providerFrom(github)).toBe("GitHub");
		form.action = "https://auth.planetscale.com/profile";
		expect(providerFrom(github)).toBe("");
		const sso = document.createElement("a");
		sso.href = "https://auth.planetscale.com/sso";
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
		fake.setSender({ id: "passky-id", tab: { id: 9, url: "https://auth.planetscale.com/sign-in" } });
		ssoSaveBroker(fake.api);
		expect(await fake.api.runtime.sendMessage({ type: SSO_IGNORE })).toBe(true);
		expect(fake.local.get(SSO_IGNORED_KEY)).toEqual(["planetscale.com"]);
		const detection = extensionPlatform(fake.api).ssoDetection!;
		expect(await detection.ignoredSites()).toEqual(["planetscale.com"]);
		await detection.forgetSite("planetscale.com");
		expect(await detection.ignoredSites()).toEqual([]);
	});

	test("does not offer to save on an ignored site", async () => {
		const fake = fakeApi();
		fake.local.set(SSO_IGNORED_KEY, ["passky.test"]);
		const stop = installSsoCapture(fake.api);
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

	test("recognizes a provider return on a sibling site after external authentication", async () => {
		const fake = fakeApi();
		ssoSaveBroker(fake.api);
		fake.setSender({ id: "passky-id", tab: { id: 9, url: "https://auth.planetscale.com/sign-in" } });
		expect(await fake.api.runtime.sendMessage({ type: SSO_START, provider: "GitHub" })).toBe(true);
		fake.setSender({ id: "passky-id", tab: { id: 9, url: "https://github.com/login/oauth/authorize" } });
		expect(await fake.api.runtime.sendMessage({ type: SSO_RETURN })).toBeNull();
		fake.setSender({ id: "passky-id", tab: { id: 9, url: "https://app.planetscale.com/" } });
		expect(await fake.api.runtime.sendMessage({ type: SSO_RETURN })).toBe("GitHub");
		expect(await fake.api.runtime.sendMessage({ type: SSO_RETURN })).toBeNull();
		expect(await fake.api.runtime.sendMessage({ type: SSO_SAVE, provider: "GitHub" })).toBe(true);
		const id = new URL(fake.opened[0]!).searchParams.get("sso")!;
		expect(await readSsoOffer(fake.api, id)).toEqual({ website: "planetscale.com", provider: "GitHub" });
	});

	test("does not treat separate public suffix tenants as one SSO site", async () => {
		const fake = fakeApi();
		ssoSaveBroker(fake.api);
		fake.setSender({ id: "passky-id", tab: { id: 9, url: "https://alice.github.io/login" } });
		expect(await fake.api.runtime.sendMessage({ type: SSO_START, provider: "GitHub" })).toBe(true);
		fake.setSender({ id: "passky-id", tab: { id: 9, url: "https://bob.github.io/" } });
		expect(await fake.api.runtime.sendMessage({ type: SSO_RETURN })).toBeNull();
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

	test("suppresses browser autocomplete when Passky has a matching login", async () => {
		const fake = fakeApi();
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			respond((message as { type?: string }).type === LOGIN_GET ? [{ id: 7, username: "test543", website: "expandtesting.com" }] : null);
		});
		const input = document.createElement("input");
		input.type = "email";
		input.name = "email";
		document.body.append(input);
		const stop = installLoginAssistant(fake.api);
		try {
			document.dispatchEvent(new Event("DOMContentLoaded"));
			await Bun.sleep(0);
			expect(input.autocomplete).toBe("off");
			expect(input.dataset.passkyAutocomplete).toBe("");
		} finally {
			stop();
			expect(input.hasAttribute("autocomplete")).toBe(false);
			expect(input.hasAttribute("data-passky-autocomplete")).toBe(false);
			document.body.replaceChildren();
		}
	});

	test("leaves browser autocomplete alone without a matching Passky login", async () => {
		const fake = fakeApi();
		fake.api.runtime.onMessage.addListener((_message, _sender, respond) => respond([]));
		const input = document.createElement("input");
		input.type = "email";
		input.autocomplete = "email";
		document.body.append(input);
		const stop = installLoginAssistant(fake.api);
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
		try {
			const input = document.createElement("input");
			input.type = "email";
			password = document.createElement("input");
			password.type = "password";
			document.body.append(input, password);
			input.focus();
			input.click();
			await Bun.sleep(0);
			const dropdown = document.documentElement.querySelector<HTMLElement>("div[style*='2147483647']")!;
			const menu = roots.get(dropdown)!;
			expect(dropdown.shadowRoot).toBeNull();
			expect(menu.textContent).toContain("octocat");
			expect(menu.querySelectorAll('button[role="option"]')).toHaveLength(4);
			expect(lookups).toBe(1);
			menu.querySelector("button")!.click();
			expect(filled).toEqual([7]);
			await Bun.sleep(0);
			expect(focusedDuringFill).toBe(true);
			expect(document.activeElement).not.toBe(password);
			expect(document.documentElement.querySelector("div[style*='2147483647']")).toBeNull();
			expect(await navigator.clipboard.readText()).toBe("123456");
		} finally {
			Element.prototype.attachShadow = attachShadow;
			stop();
			await navigator.clipboard.writeText("");
			document.body.replaceChildren();
		}
	});

	test("captures a submitted login but skips a sign-up form", async () => {
		const fake = fakeApi();
		const captured: unknown[] = [];
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			if ((message as { type?: string }).type === LOGIN_SUBMIT) captured.push(message);
			respond(null);
		});
		const stop = installLoginAssistant(fake.api);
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
			expect(captured).toHaveLength(1);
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
			expect(captured).toHaveLength(1);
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
				expect(Object.keys(messages).sort()).toEqual(
					[...keys, "ssoDismiss", "ssoSaveAction", "ssoSavePrompt", "ssoSaveHint", "ssoNever", "loginSuggestions", "loginSavePrompt", "loginReview"].sort(),
				);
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
