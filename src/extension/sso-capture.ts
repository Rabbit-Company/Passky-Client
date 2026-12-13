import { knownSsoProviders } from "../core/sso.ts";
import { extensionApi, type ExtensionApi } from "../platform/extension-api.ts";
import { browserHelpState, readBrowserHelp } from "./browser-help.ts";
import { saveOffer } from "./save-offer.ts";

export const SSO_SCRIPT = "passky-sso-capture";
export const SSO_SAVE = "passky-sso-save";
export const SSO_START = "passky-sso-start";
export const SSO_RETURN = "passky-sso-return";
export const SSO_EXISTS = "passky-sso-exists";
export const SSO_CLEAR = "passky-sso-clear";
export const SSO_IGNORE = "passky-sso-ignore";
export const SSO_OFFER_PREFIX = "passky-sso-offer-";
export const SSO_THEME_KEY = "passky-sso-theme";
export const SSO_IGNORED_KEY = "passky-sso-ignored-sites";

const PENDING = "passky-sso-pending";
const MAX_AGE = 10 * 60_000;
const WORDING = /\b(?:sign\s*(?:in|up)|log\s*in|continue|register)\b[\s\S]{0,40}\b(?:with|using|via)\b/i;

type Pending = { origin: string; provider: string; at: number };

export function providerFrom(target: EventTarget | null): string {
	if (!(target instanceof Element)) return "";
	const control = target.closest("button, a, [role=button], input[type=submit], input[type=button]");
	if (!control) return "";
	const label = [
		control.textContent,
		control.getAttribute("aria-label"),
		control.getAttribute("title"),
		control.getAttribute("value"),
		...[...control.querySelectorAll("img")].map((image) => image.alt),
	]
		.filter(Boolean)
		.join(" ");
	const destination = control instanceof HTMLAnchorElement ? control.href : control.closest("form")?.action;
	let route = "";
	try {
		route = new URL(destination ?? "").pathname.toLowerCase();
	} catch {}
	if (/^(?:single sign-on|enterprise sso|sso)$/i.test(label.trim()) && /^\/sso(?:\/|$)/.test(route)) return "SSO";
	if (WORDING.test(label)) {
		const found = knownSsoProviders.find((provider) => new RegExp(`\\b${provider}\\b`, "i").test(label));
		if (found) return found;
		if (/\bTwitter\b/i.test(label)) return "X";
	}
	const routeProvider = knownSsoProviders.find(
		(provider) =>
			new RegExp(`^${provider}$`, "i").test(label.trim()) && new RegExp(`/(?:auth|oauth|sso|login|sign-in)/${provider.toLowerCase()}(?:/|$)`).test(route),
	);
	if (routeProvider) return routeProvider;
	if (!(control instanceof HTMLAnchorElement)) return "";
	let url: URL;
	try {
		url = new URL(control.href);
	} catch {
		return "";
	}
	if (url.hostname === "accounts.google.com" && /\/o\/oauth2\//.test(url.pathname)) return "Google";
	if (url.hostname === "appleid.apple.com" && url.pathname.startsWith("/auth/authorize")) return "Apple";
	if (url.hostname === "github.com" && url.pathname.startsWith("/login/oauth/authorize")) return "GitHub";
	if (url.hostname === "www.facebook.com" && url.pathname.includes("/dialog/oauth")) return "Facebook";
	if (url.hostname === "www.linkedin.com" && url.pathname.startsWith("/oauth/v2/authorization")) return "LinkedIn";
	if (url.hostname === "login.microsoftonline.com" && url.pathname.includes("/oauth2/")) return "Microsoft";
	return "";
}

function readPending(): Pending | null {
	try {
		const value: unknown = JSON.parse(sessionStorage.getItem(PENDING) ?? "null");
		if (!value || typeof value !== "object") return null;
		const pending = value as Pending;
		const age = Date.now() - pending.at;
		if (pending.origin === location.origin && knownSsoProviders.includes(pending.provider as (typeof knownSsoProviders)[number]) && age >= 0 && age < MAX_AGE)
			return pending;
	} catch {}
	return null;
}

function clearPending(): void {
	try {
		sessionStorage.removeItem(PENDING);
	} catch {}
}

export function installSsoCapture(api: ExtensionApi = extensionApi()): () => void {
	if (location.protocol !== "https:" && !(location.protocol === "http:" && location.hostname === "localhost")) return () => undefined;
	const helpState = browserHelpState(api);
	let prompt: HTMLElement | null = null;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let clicked = false;
	let blurred = false;
	let opening = false;
	const message = (key: string, fallback: string, provider?: string) => api.i18n?.getMessage(key, provider) || fallback;
	const send = (value: unknown) => {
		try {
			return api.runtime.sendMessage(value).catch(() => null);
		} catch {
			return Promise.resolve(null);
		}
	};

	const show = async () => {
		if (opening) return;
		opening = true;
		try {
			const [themeStore, ignoredStore] = await Promise.all([
				api.storage.local.get(SSO_THEME_KEY).catch(() => ({}) as Record<string, unknown>),
				api.storage.local.get(SSO_IGNORED_KEY).catch(() => ({}) as Record<string, unknown>),
			]);
			const pending = readPending();
			if (!pending || prompt || !document.documentElement) return;
			if (pending.provider === "SSO" && location.pathname === "/sso") return;
			const ignored = ignoredStore[SSO_IGNORED_KEY];
			if (
				Array.isArray(ignored) &&
				ignored.some((site) => typeof site === "string" && (location.hostname === site || location.hostname.endsWith(`.${site}`)))
			) {
				clearPending();
				void send({ type: SSO_CLEAR });
				return;
			}
			if (!(await readBrowserHelp(api)).saveProviders) {
				clearPending();
				void send({ type: SSO_CLEAR });
				return;
			}
			const exists = await send({ type: SSO_EXISTS, provider: pending.provider });
			if (exists === true) {
				clearPending();
				void send({ type: SSO_CLEAR });
				return;
			}
			if (exists !== false) return;
			const theme = themeStore[SSO_THEME_KEY];
			const dark = theme === "dark" || (theme !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
			const card = saveOffer({
				theme: dark ? "dark" : "light",
				title: message("ssoSavePrompt", `Remember sign in with ${pending.provider}?`, pending.provider),
				detail: message("ssoSaveHint", "Keep a reminder for this site without saving a password."),
				save: message("ssoSaveAction", "Save in Passky"),
				dismiss: message("ssoDismiss", "Not now"),
				never: message("ssoNever", "Never for this site"),
			});
			prompt = card.element;
			card.dismiss.addEventListener("click", () => {
				clearPending();
				void send({ type: SSO_CLEAR });
				prompt?.remove();
				prompt = null;
			});
			card.save.addEventListener("click", async () => {
				card.save.disabled = true;
				if (await send({ type: SSO_SAVE, provider: pending.provider })) {
					clearPending();
					void send({ type: SSO_CLEAR });
					prompt?.remove();
					prompt = null;
					return;
				}
				card.save.disabled = false;
			});
			card.never.addEventListener("click", async () => {
				card.never.disabled = true;
				if (await send({ type: SSO_IGNORE })) {
					clearPending();
					prompt?.remove();
					prompt = null;
					return;
				}
				card.never.disabled = false;
			});
			document.documentElement.append(prompt);
		} catch {
			clearPending();
		} finally {
			opening = false;
		}
	};

	const onClick = (event: MouseEvent) => {
		if (!helpState()?.saveProviders) return;
		const provider = providerFrom(event.target);
		if (!provider) return;
		try {
			sessionStorage.setItem(PENDING, JSON.stringify({ origin: location.origin, provider, at: Date.now() } satisfies Pending));
		} catch {
			return;
		}
		clicked = true;
		blurred = false;
		void send({ type: SSO_START, provider });
		prompt?.remove();
		prompt = null;
		if (timer) clearTimeout(timer);
		timer = setTimeout(show, 5_000);
	};
	const onBlur = () => {
		if (clicked) blurred = true;
	};
	const onFocus = () => {
		if (blurred) show();
	};
	document.addEventListener("click", onClick, true);
	window.addEventListener("blur", onBlur);
	window.addEventListener("focus", onFocus);
	window.addEventListener("pageshow", show);
	void send({ type: SSO_RETURN })
		.then((provider) => {
			if (typeof provider !== "string") return;
			try {
				sessionStorage.setItem(PENDING, JSON.stringify({ origin: location.origin, provider, at: Date.now() } satisfies Pending));
			} catch {
				return;
			}
			show();
		})
		.catch(() => undefined);
	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", show, { once: true });
	else queueMicrotask(show);
	return () => {
		document.removeEventListener("click", onClick, true);
		window.removeEventListener("blur", onBlur);
		window.removeEventListener("focus", onFocus);
		window.removeEventListener("pageshow", show);
		if (timer) clearTimeout(timer);
		prompt?.remove();
	};
}
