import { extensionApi, type ExtensionApi } from "../platform/extension-api.ts";
import { SSO_IGNORE, SSO_THEME_KEY } from "./sso-capture.ts";
import { saveOffer } from "./save-offer.ts";
import { brandMark } from "./brand-mark.ts";

export const LOGIN_GET = "passky-login-get";
export const LOGIN_FILL = "passky-login-fill";
export const LOGIN_SUBMIT = "passky-login-submit";
export const LOGIN_RETURN = "passky-login-return";
export const LOGIN_OFFER = "passky-login-offer";
export const LOGIN_CLEAR = "passky-login-clear";
export const LOGIN_OFFER_PREFIX = "passky-login-offer-";
const USERNAME = "passky-login-username";

type Suggestion = { id: number; username: string; website: string; name?: string };
type Offer = { username: string; website: string };

function loginInput(input: HTMLInputElement): boolean {
	const autocomplete = input.dataset.passkyAutocomplete ?? input.autocomplete;
	if (input.disabled || input.readOnly || autocomplete === "one-time-code") return false;
	if (autocomplete === "new-password" && !(input.type === "password" && input.form && signInForm(input.form))) return false;
	if (input.type === "password" || input.type === "email") return true;
	if (input.type !== "text") return false;
	return /user|email|login|account|identifier/i.test(`${input.name} ${input.id} ${autocomplete}`);
}

function signInForm(form: HTMLFormElement): boolean {
	return /login|sign.?in|authenticate/i.test(`${new URL(form.action, location.href).pathname} ${form.id} ${form.name}`);
}

function submitted(form: HTMLFormElement): { username: string; password: string } | null {
	if (/register|sign.?up|reset|forgot|change.?password/i.test(`${form.action} ${form.id} ${form.name}`)) return null;
	const fields = [...form.querySelectorAll<HTMLInputElement>('input[type="password"]')];
	if (fields.length !== 1) return null;
	const password = fields[0];
	if (!password || !password.value || password.value.length > 100 || !loginInput(password)) return null;
	const user = [...form.querySelectorAll<HTMLInputElement>("input")].find((input) => input !== password && loginInput(input) && input.value.trim());
	let username = user?.value.trim() ?? "";
	if (!username) {
		try {
			const saved = JSON.parse(sessionStorage.getItem(USERNAME) ?? "null") as { origin?: string; value?: string; at?: number } | null;
			if (saved?.origin === location.origin && typeof saved.at === "number" && Date.now() - saved.at < 10 * 60_000) username = saved.value ?? "";
		} catch {}
	}
	if (!username || username.length > 100) return null;
	return { username, password: password.value };
}

export function installLoginAssistant(api: ExtensionApi = extensionApi()): () => void {
	if (location.protocol !== "https:" && !(location.protocol === "http:" && location.hostname === "localhost")) return () => undefined;
	if (location.hostname === "vault.passky.org") return () => undefined;
	const passkyVault = () =>
		document.querySelector('meta[name="passky-vault"][content="true"]') !== null ||
		(document.title === "Passky" && document.querySelector("#app") !== null && document.querySelector('script[type="module"][src$="app.js"]') !== null);
	let dropdown: HTMLElement | null = null;
	let prompt: HTMLElement | null = null;
	let active: HTMLInputElement | null = null;
	let request = 0;
	let submittedOnPage = false;
	let offering = false;
	let submitTimer: ReturnType<typeof setTimeout> | null = null;
	let readyTimer: ReturnType<typeof setTimeout> | null = null;
	let matching = false;
	let preparing = false;
	let filling = false;
	let lookup: Promise<unknown> | null = null;
	const native = new Map<HTMLInputElement, { autocomplete: string | null; marker: string | null }>();
	const restoreNative = () => {
		for (const [input, original] of native) {
			if (original.autocomplete === null) input.removeAttribute("autocomplete");
			else input.setAttribute("autocomplete", original.autocomplete);
			if (original.marker === null) input.removeAttribute("data-passky-autocomplete");
			else input.setAttribute("data-passky-autocomplete", original.marker);
		}
		native.clear();
	};
	const suppressNative = () => {
		for (const input of native.keys()) if (!input.isConnected) native.delete(input);
		for (const input of document.querySelectorAll<HTMLInputElement>("input")) {
			if (native.has(input) || !loginInput(input) || input.autocomplete.toLowerCase() === "off") continue;
			native.set(input, { autocomplete: input.getAttribute("autocomplete"), marker: input.getAttribute("data-passky-autocomplete") });
			input.dataset.passkyAutocomplete = input.autocomplete;
			input.autocomplete = "off";
		}
	};
	const updateMatches = (found: unknown) => {
		matching =
			Array.isArray(found) && found.some((item) => Number.isSafeInteger(item?.id) && typeof item?.username === "string" && typeof item?.website === "string");
		if (matching) suppressNative();
		else restoreNative();
	};
	const send = (value: unknown) => {
		try {
			return api.runtime.sendMessage(value).catch(() => null);
		} catch {
			return Promise.resolve(null);
		}
	};
	const getMatches = () => {
		if (lookup) return lookup;
		const pending = send({ type: LOGIN_GET });
		lookup = pending;
		void pending.finally(() => {
			if (lookup === pending) lookup = null;
		});
		return pending;
	};
	const prepare = () => {
		if (passkyVault() || preparing || matching || ![...document.querySelectorAll<HTMLInputElement>("input")].some(loginInput)) return;
		preparing = true;
		void getMatches()
			.then(updateMatches)
			.finally(() => (preparing = false));
	};
	const message = (key: string, fallback: string) => {
		try {
			return api.i18n?.getMessage(key) || fallback;
		} catch {
			return fallback;
		}
	};
	const close = () => {
		request += 1;
		active = null;
		dropdown?.remove();
		dropdown = null;
	};
	const theme = async () => {
		let stored: Record<string, unknown>;
		try {
			stored = await api.storage.local.get(SSO_THEME_KEY);
		} catch {
			stored = {};
		}
		const choice = stored[SSO_THEME_KEY];
		return choice === "dark" || (choice !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light";
	};
	const styles =
		":host{all:initial;color-scheme:light;--surface:#fff;--text:#111827;--muted:#64748b;--border:#e2e8f0;--hover:#eef2ff;--shadow:#0f172a24;--primary:#4f46e5;--avatar:#eef2ff}:host([data-theme=dark]){color-scheme:dark;--surface:#171f2d;--text:#f8fafc;--muted:#a5b1c2;--border:#354153;--hover:#263244;--shadow:#0008;--primary:#a5b4fc;--avatar:#30375b}.panel{box-sizing:border-box;overflow:hidden;border:1px solid var(--border);border-radius:16px;background:var(--surface);color:var(--text);box-shadow:0 16px 42px var(--shadow);font:14px/1.4 system-ui,-apple-system,sans-serif}.header{display:flex;align-items:center;gap:8px;padding:11px 13px;border-bottom:1px solid var(--border)}.mark{display:grid;width:23px;height:23px;flex:none;place-items:center;border-radius:7px;background:#4f46e5;color:#fff;font-size:13px;font-weight:800;line-height:1}.heading{color:var(--muted);font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase}.options{box-sizing:border-box;max-height:min(176px,calc(100vh - 100px));overflow-y:auto;overflow-x:hidden;padding:5px;scrollbar-width:thin}@supports selector(::-webkit-scrollbar){.options{scrollbar-width:auto;scrollbar-color:auto}.options::-webkit-scrollbar{width:8px}.options::-webkit-scrollbar-button{display:none;width:0;height:0}.options::-webkit-scrollbar-track{background:transparent}.options::-webkit-scrollbar-thumb{border:2px solid transparent;border-radius:999px;background-color:var(--border);background-clip:content-box}}.option{display:flex;align-items:center;gap:10px;box-sizing:border-box;width:100%;min-height:54px;padding:8px 10px;border:0;border-radius:10px;background:transparent;color:var(--text);text-align:left;font:inherit;cursor:pointer;transition:background .15s ease}.option+.option{margin-top:2px}.option:hover,.option:focus-visible{background:var(--hover)}.option:focus-visible{outline:2px solid var(--primary);outline-offset:-2px}.avatar{display:grid;width:32px;height:32px;flex:none;place-items:center;border-radius:10px;background:var(--avatar);color:var(--primary);font-size:14px;font-weight:750}.copy{display:block;min-width:0;flex:1}.name,small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.name{font-size:13px;font-weight:650}small{margin-top:2px;color:var(--muted);font-size:11px}.arrow{flex:none;color:var(--muted);font-size:18px;line-height:1;opacity:.65}@media(prefers-reduced-motion:reduce){.option{transition:none}}";
	const position = () => {
		if (!dropdown || !active) return;
		const rect = active.getBoundingClientRect();
		const width = Math.min(Math.max(220, rect.width), window.innerWidth - 16);
		const height = dropdown.getBoundingClientRect().height || 220;
		const below = window.innerHeight - rect.bottom - 8;
		const above = rect.top - 8;
		const top = below >= height || below >= above ? rect.bottom + 6 : rect.top - height - 6;
		dropdown.style.setProperty("position", "fixed");
		dropdown.style.setProperty("left", `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`);
		dropdown.style.setProperty("top", `${Math.max(8, Math.min(top, window.innerHeight - height - 8))}px`);
		dropdown.style.setProperty("width", `${width}px`);
		dropdown.style.setProperty("z-index", "2147483647");
	};
	const suggest = async (input: HTMLInputElement) => {
		if (passkyVault()) return close();
		if (!loginInput(input)) return close();
		active = input;
		const current = ++request;
		const [found, color] = await Promise.all([getMatches(), theme()]);
		if (current !== request || active !== input) return;
		updateMatches(found);
		if (!document.documentElement || !Array.isArray(found) || found.length === 0) return close();
		dropdown?.remove();
		dropdown = document.createElement("div");
		dropdown.dataset.theme = color;
		const shadow = dropdown.attachShadow({ mode: "closed" });
		const style = document.createElement("style");
		style.textContent = styles;
		style.textContent += ".mark{background:#e8edff}.mark svg{display:block;width:100%;height:100%}";
		const box = document.createElement("div");
		box.className = "panel";
		const header = document.createElement("div");
		header.className = "header";
		const mark = document.createElement("span");
		mark.className = "mark";
		mark.append(brandMark());
		const heading = document.createElement("span");
		heading.className = "heading";
		heading.textContent = message("loginSuggestions", "Passky logins");
		header.append(mark, heading);
		const list = document.createElement("div");
		list.className = "options";
		list.setAttribute("role", "listbox");
		list.setAttribute("aria-label", heading.textContent);
		for (const item of found as Suggestion[]) {
			if (!Number.isSafeInteger(item.id) || typeof item.username !== "string" || typeof item.website !== "string") continue;
			const option = document.createElement("button");
			option.type = "button";
			option.className = "option";
			option.setAttribute("role", "option");
			const avatar = document.createElement("span");
			avatar.className = "avatar";
			avatar.setAttribute("aria-hidden", "true");
			avatar.textContent = (item.username || item.website).trim().charAt(0).toUpperCase() || "P";
			const copy = document.createElement("span");
			copy.className = "copy";
			const name = document.createElement("span");
			name.className = "name";
			name.textContent = item.username || item.website;
			const site = document.createElement("small");
			site.textContent = typeof item.name === "string" && item.name ? item.name : item.website;
			copy.append(name, site);
			const arrow = document.createElement("span");
			arrow.className = "arrow";
			arrow.setAttribute("aria-hidden", "true");
			arrow.textContent = "›";
			option.append(avatar, copy, arrow);
			option.addEventListener("mousedown", (event) => event.preventDefault());
			option.addEventListener("click", () => {
				filling = true;
				close();
				void send({ type: LOGIN_FILL, id: item.id })
					.then((result) => {
						if ((result as { filled?: unknown } | null)?.filled === true && document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
						const code = (result as { copyCode?: unknown } | null)?.copyCode;
						if (typeof code === "string" && /^\d{6,8}$/.test(code)) void navigator.clipboard.writeText(code).catch(() => undefined);
					})
					.catch(() => undefined)
					.finally(() => (filling = false));
			});
			list.append(option);
		}
		box.append(header, list);
		shadow.append(style, box);
		document.documentElement.append(dropdown);
		position();
	};
	const onFocus = (event: FocusEvent) => {
		if (filling) return;
		if (event.target instanceof HTMLInputElement) void suggest(event.target).catch(() => undefined);
		else close();
	};
	const onSubmit = (event: Event) => {
		if (passkyVault()) return;
		if (!(event.target instanceof HTMLFormElement)) return;
		if (
			!event.target.querySelector('input[type="password"]') &&
			!/register|sign.?up|reset|forgot/i.test(`${event.target.action} ${event.target.id} ${event.target.name}`)
		) {
			const user = [...event.target.querySelectorAll<HTMLInputElement>("input")].find((input) => loginInput(input) && input.value.trim());
			if (user && user.value.trim().length <= 100) {
				try {
					sessionStorage.setItem(USERNAME, JSON.stringify({ origin: location.origin, value: user.value.trim(), at: Date.now() }));
				} catch {}
			}
		}
		const login = submitted(event.target);
		if (login) {
			submittedOnPage = true;
			void send({ type: LOGIN_SUBMIT, ...login }).then(() => afterSubmit());
			try {
				sessionStorage.removeItem(USERNAME);
			} catch {}
		}
		close();
	};
	const onClick = (event: MouseEvent) => {
		if (filling) return;
		if (event.target instanceof HTMLInputElement) {
			if (event.target !== active) void suggest(event.target).catch(() => undefined);
			return;
		}
		if (!dropdown?.contains(event.target as Node)) close();
	};
	const hasPassword = () =>
		[...document.querySelectorAll<HTMLInputElement>('input[type="password"], input[autocomplete="one-time-code"]')].some(
			(input) => input.getClientRects().length > 0,
		);
	const offer = async (afterSubmit = false) => {
		if (passkyVault()) return;
		if (prompt || offering || !document.documentElement || hasPassword()) return;
		if (!afterSubmit && /\/(?:login|sign-?in|auth|otp|mfa|2fa|verify|challenge)(?:\/|$)/i.test(location.pathname)) return;
		offering = true;
		const found = (await send({ type: LOGIN_RETURN })) as Offer | null;
		offering = false;
		if (!found || typeof found.username !== "string" || typeof found.website !== "string" || prompt || hasPassword()) return;
		const card = saveOffer({
			theme: await theme(),
			title: `${message("loginSavePrompt", "Save login for")} ${found.website}?`,
			detail: found.username,
			save: message("loginReview", "Review and save"),
			dismiss: message("ssoDismiss", "Not now"),
			never: message("ssoNever", "Never for this site"),
		});
		prompt = card.element;
		submittedOnPage = false;
		card.dismiss.addEventListener("click", () => {
			void send({ type: LOGIN_CLEAR });
			prompt?.remove();
			prompt = null;
		});
		card.never.addEventListener("click", async () => {
			card.never.disabled = true;
			if (await send({ type: SSO_IGNORE })) {
				void send({ type: LOGIN_CLEAR });
				prompt?.remove();
				prompt = null;
				return;
			}
			card.never.disabled = false;
		});
		card.save.addEventListener("click", async () => {
			card.save.disabled = true;
			if (await send({ type: LOGIN_OFFER })) {
				prompt?.remove();
				prompt = null;
				return;
			}
			card.save.disabled = false;
		});
		document.documentElement.append(prompt);
	};
	const afterSubmit = () => {
		if (!submittedOnPage || submitTimer) return;
		submitTimer = setTimeout(() => {
			submitTimer = null;
			if (submittedOnPage) void offer(true).catch(() => undefined);
		}, 400);
	};
	document.addEventListener("focusin", onFocus);
	document.addEventListener("submit", onSubmit, true);
	document.addEventListener("click", onClick, true);
	const onKey = (event: KeyboardEvent) => {
		if (event.key === "Escape") close();
	};
	const onReady = () => {
		if (passkyVault()) return;
		if (document.documentElement) observer.observe(document.documentElement, { childList: true, subtree: true });
		prepare();
		void offer()
			.then(() => {
				readyTimer = setTimeout(() => {
					if (!prompt) void offer().catch(() => undefined);
				}, 600);
			})
			.catch(() => undefined);
	};
	const observer = new MutationObserver((changes) => {
		if (changes.some((change) => [...change.addedNodes].some((node) => node instanceof Element && (node.matches("input") || node.querySelector("input"))))) {
			if (matching) suppressNative();
			else prepare();
		}
		if (submittedOnPage && !hasPassword()) afterSubmit();
	});
	document.addEventListener("keydown", onKey);
	window.addEventListener("scroll", position, true);
	window.addEventListener("resize", position);
	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", onReady, { once: true });
	else onReady();
	return () => {
		document.removeEventListener("focusin", onFocus);
		document.removeEventListener("submit", onSubmit, true);
		document.removeEventListener("click", onClick, true);
		document.removeEventListener("keydown", onKey);
		document.removeEventListener("DOMContentLoaded", onReady);
		window.removeEventListener("scroll", position, true);
		window.removeEventListener("resize", position);
		observer.disconnect();
		if (submitTimer) clearTimeout(submitTimer);
		if (readyTimer) clearTimeout(readyTimer);
		restoreNative();
		close();
		prompt?.remove();
	};
}
