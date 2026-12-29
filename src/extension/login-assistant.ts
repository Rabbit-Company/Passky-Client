import { extensionApi, type ExtensionApi } from "../platform/extension-api.ts";
import { fillIdentityFields } from "../platform/fill-identity.ts";
import { fillSshPublicKey } from "../platform/fill-ssh.ts";
import { SSO_IGNORE, SSO_THEME_KEY } from "./sso-capture.ts";
import { saveOffer } from "./save-offer.ts";
import { brandMark } from "./brand-mark.ts";
import { browserHelpState, readBrowserHelp } from "./browser-help.ts";
import { buttonSpot, fieldButton, floatingHost, moveFloating, showFloating } from "./field-button.ts";

export const LOGIN_GET = "passky-login-get";
export const LOGIN_FILL = "passky-login-fill";
export const LOGIN_SUBMIT = "passky-login-submit";
export const LOGIN_RETURN = "passky-login-return";
export const LOGIN_OFFER = "passky-login-offer";
export const LOGIN_CLEAR = "passky-login-clear";
export const LOGIN_CREATE_READY = "passky-login-create-ready";
/** The keyboard shortcut was pressed on this page. */
export const LOGIN_SHORTCUT = "passky-login-shortcut";
export const LOGIN_CREATE = "passky-login-create";
export const LOGIN_OFFER_PREFIX = "passky-login-offer-";
export const IDENTITY_GET = "passky-identity-get";
export const IDENTITY_FILL = "passky-identity-fill";
export const SSH_GET = "passky-ssh-get";
export const SSH_FILL = "passky-ssh-fill";
export const SSH_CREATE = "passky-ssh-create";
const USERNAME = "passky-login-username";

export type IdentitySuggestion = { id: number; title: string; detail: string };
export type SshSuggestion = { id: number; title: string };
type TextField = HTMLInputElement | HTMLTextAreaElement;

type Suggestion = { id: number; username: string; website: string; name?: string };
type Offer = { username: string; website: string; update?: true };

const hintOf = (input: HTMLInputElement) => {
	const tokens = (input.dataset.passkyAutocomplete ?? input.autocomplete).toLowerCase().trim().split(/\s+/);
	return tokens.at(-1) === "webauthn" ? (tokens.at(-2) ?? "webauthn") : (tokens.at(-1) ?? "");
};

function loginInput(input: HTMLInputElement): boolean {
	const autocomplete = hintOf(input);
	if (input.disabled || input.readOnly || autocomplete === "one-time-code") return false;
	if (autocomplete === "new-password" && !(input.type === "password" && input.form && signInForm(input.form))) return false;
	if (input.type === "password" || input.type === "email") return true;
	if (input.type !== "text") return false;
	return /user|email|login|account|identifier/i.test(`${input.name} ${input.id} ${autocomplete}`);
}

function signInForm(form: HTMLFormElement): boolean {
	return /login|sign.?in|authenticate/i.test(`${new URL(form.action, location.href).pathname} ${form.id} ${form.name}`);
}

const SIGN_UP = /regist(?:er|ration)|sign.?up|create.?(?:an?.?)?account|enrol/i;
const RESET = /reset|forgot|(?:change|update).?password/i;

const formNames = (form: HTMLFormElement) => `${form.action} ${form.id} ${form.name}`;
/** Whether a form signs in or signs up, without reading the password. Password changes and resets are left alone. */
function passwordForm(form: HTMLFormElement): { password: HTMLInputElement; repeated?: HTMLInputElement; signup: boolean } | null {
	const names = signInForm(form) ? formNames(form) : `${formNames(form)} ${location.pathname}`;
	if (RESET.test(names)) return null;
	const fields = [...form.querySelectorAll<HTMLInputElement>('input[type="password"]')].filter(
		(input) => !input.disabled && !input.readOnly && hintOf(input) !== "one-time-code",
	);
	const [password, repeated] = fields;
	if (!password || fields.length > 2) return null;
	if (repeated) return fields.some((input) => hintOf(input) === "current-password") ? null : { password, repeated, signup: true };
	return { password, signup: SIGN_UP.test(names) || (hintOf(password) === "new-password" && !signInForm(form)) };
}

/** A field for an email only. "Username or email" takes either. The same rule as in fillCredentials. */
function asksEmail(input: HTMLInputElement): boolean {
	const text = `${input.name} ${input.id} ${input.placeholder} ${input.getAttribute("aria-label") ?? ""}`;
	return input.type === "email" || hintOf(input).split(/\s+/).includes("email") || (/e.?mail/i.test(text) && !/user(?!.?e.?mail)/i.test(text));
}

/** What was typed as the account name, with the field the website calls the username first. */
function accountNames(scope: ParentNode): string[] {
	const fields = accountFields(scope).filter((input) => input.value.trim() && input.value.trim().length <= 100);
	const first = fields.find((input) => hintOf(input) === "username");
	return [...new Set((first ? [first, ...fields] : fields).map((input) => input.value.trim()))];
}

const accountFields = (scope: ParentNode) =>
	[...scope.querySelectorAll<HTMLInputElement>("input")].filter((input) => input.type !== "password" && loginInput(input));

/** The username and the email of a form that has fields for both. */
function accountParts(scope: ParentNode): { username: string; email: string; asks: ("username" | "email")[] } {
	const fields = accountFields(scope);
	const emails = fields.filter(asksEmail);
	const users = fields.filter((input) => !emails.includes(input));
	const typed = (inputs: HTMLInputElement[]) => inputs.map((input) => input.value.trim()).find((value) => value && value.length <= 100) ?? "";
	return {
		username: typed(users),
		email: typed(emails),
		asks: [...(users.length > 0 ? (["username"] as const) : []), ...(emails.length > 0 ? (["email"] as const) : [])],
	};
}

/** Whether this empty field asks for the password of a new account. */
function newAccountPassword(input: HTMLInputElement): boolean {
	const hint = hintOf(input);
	if (input.type !== "password" || input.disabled || input.readOnly || input.value || hint === "current-password" || hint === "one-time-code") return false;
	const form = input.form;
	const names = `${form ? formNames(form) : ""} ${location.pathname}`;
	if (RESET.test(names)) return false;
	const passwords = [...(form ?? document).querySelectorAll<HTMLInputElement>('input[type="password"]')].filter((other) => other.form === form);
	if (passwords.length > 2 || passwords.some((other) => hintOf(other) === "current-password")) return false;
	if (passwords.length === 2) return true;
	if (form && signInForm(form)) return false;
	return hint === "new-password" || SIGN_UP.test(names);
}

function submitted(form: HTMLFormElement): { username: string; email?: string; password: string; signup?: true; names?: string[] } | null {
	const found = passwordForm(form);
	if (!found) return null;
	const { password, repeated, signup } = found;
	if (!password.value || password.value.length > 100 || (repeated && repeated.value !== password.value)) return null;
	const names = accountNames(form);
	let username = names[0] ?? "";
	if (!username) {
		try {
			const saved = JSON.parse(sessionStorage.getItem(USERNAME) ?? "null") as { origin?: string; value?: string; at?: number } | null;
			if (saved?.origin === location.origin && typeof saved.at === "number" && Date.now() - saved.at < 10 * 60_000) username = saved.value ?? "";
		} catch {}
	}
	if (!username || username.length > 100) return null;
	const parts = accountParts(form);
	if (parts.username && parts.email) username = parts.username;
	const email = parts.username && parts.email && parts.email !== parts.username ? { email: parts.email } : {};
	return { username, ...email, password: password.value, ...(signup ? { signup } : {}), ...(signup && names.length > 1 ? { names } : {}) };
}

/** Whether a form asks for a name or an address and this is one of its fields. */
const identityInput = (input: HTMLInputElement): boolean => fillIdentityFields("find", "", input).includes(input);
const sshInput = (input: TextField): boolean => fillSshPublicKey("find", "", input);

/** The web vault, where Passky must never watch what is typed. */
export const passkyVault = (): boolean =>
	document.querySelector('meta[name="passky-vault"][content="true"]') !== null ||
	(document.title === "Passky" && document.querySelector("#app") !== null && document.querySelector('script[type="module"][src$="app.js"]') !== null);

export function installLoginAssistant(api: ExtensionApi = extensionApi()): () => void {
	if (location.protocol !== "https:" && !(location.protocol === "http:" && location.hostname === "localhost")) return () => undefined;
	if (location.hostname === "vault.passky.org") return () => undefined;
	const helpState = browserHelpState(api);
	let button: HTMLElement | null = null;
	let dropdown: HTMLElement | null = null;
	let menu: ShadowRoot | null = null;
	let minWidth = 220;
	let onlyCreates = false;
	let openOnFocus = false;
	let following: ReturnType<typeof setInterval> | null = null;
	let opening = 0;
	let prompt: HTMLElement | null = null;
	let active: TextField | null = null;
	let request = 0;
	let submittedOnPage = false;
	let offering = false;
	let submitTimer: ReturnType<typeof setTimeout> | null = null;
	let readyTimer: ReturnType<typeof setTimeout> | null = null;
	let matching = false;
	let preparing = false;
	let filling = false;
	let lookup: Promise<unknown> | null = null;
	const native = new Map<TextField, { autocomplete: string | null; marker: string | null }>();
	const restoreNative = (onlyTextarea = false) => {
		for (const [input, original] of native) {
			if (onlyTextarea && !(input instanceof HTMLTextAreaElement)) continue;
			if (original.autocomplete === null) input.removeAttribute("autocomplete");
			else input.setAttribute("autocomplete", original.autocomplete);
			if (original.marker === null) input.removeAttribute("data-passky-autocomplete");
			else input.setAttribute("data-passky-autocomplete", original.marker);
			native.delete(input);
		}
	};
	const suppressNative = (also?: TextField) => {
		for (const input of native.keys()) if (!input.isConnected) native.delete(input);
		const fields: TextField[] = [...document.querySelectorAll<HTMLInputElement>("input"), ...(also instanceof HTMLTextAreaElement ? [also] : [])];
		for (const input of fields) {
			if (native.has(input) || (input !== also && (input instanceof HTMLTextAreaElement || !loginInput(input))) || input.autocomplete.toLowerCase() === "off")
				continue;
			native.set(input, { autocomplete: input.getAttribute("autocomplete"), marker: input.getAttribute("data-passky-autocomplete") });
			input.dataset.passkyAutocomplete = input.autocomplete;
			input.autocomplete = "off";
		}
	};
	const updateMatches = (found: unknown) => {
		matching =
			Array.isArray(found) && found.some((item) => Number.isSafeInteger(item?.id) && typeof item?.username === "string" && typeof item?.website === "string");
		// With the button the browser keeps its own suggestions until the menu opens.
		if (matching && openOnFocus) suppressNative();
		else if (!dropdown) restoreNative();
	};
	const send = (value: unknown) => {
		try {
			return api.runtime.sendMessage(value).catch(() => null);
		} catch {
			return Promise.resolve(null);
		}
	};
	const readOpenOnFocus = async () => {
		try {
			openOnFocus = (await readBrowserHelp(api)).openMenu;
		} catch {}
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
		void Promise.all([getMatches(), readOpenOnFocus()])
			.then(([found]) => updateMatches(found))
			.finally(() => (preparing = false));
	};
	const message = (key: string, fallback: string) => {
		try {
			return api.i18n?.getMessage(key) || fallback;
		} catch {
			return fallback;
		}
	};
	const closeMenu = () => {
		opening += 1;
		if (!dropdown) return;
		const returnFocus = document.activeElement === dropdown;
		dropdown.remove();
		dropdown = null;
		menu = null;
		restoreNative(openOnFocus && matching);
		if (returnFocus && active?.isConnected) active.focus({ preventScroll: true });
	};
	const close = () => {
		request += 1;
		active = null;
		closeMenu();
		button?.remove();
		button = null;
		if (following) clearInterval(following);
		following = null;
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
		if (!button || !active) return;
		const focused = document.activeElement;
		if (!active.isConnected || (focused !== active && focused !== dropdown && focused !== button)) return close();
		const spot = buttonSpot(active);
		button.style.setProperty("visibility", spot ? "visible" : "hidden", "important");
		if (spot) moveFloating(button, { left: spot.left, top: spot.top, width: spot.size, height: spot.size });
		if (!dropdown) return;
		const rect = active.getBoundingClientRect();
		const width = Math.min(Math.max(minWidth, rect.width), window.innerWidth - 16);
		const height = dropdown.getBoundingClientRect().height || 220;
		const below = window.innerHeight - rect.bottom - 8;
		const above = rect.top - 8;
		const top = below >= height || below >= above ? rect.bottom + 6 : rect.top - height - 6;
		moveFloating(dropdown, {
			left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
			top: Math.max(8, Math.min(top, window.innerHeight - height - 8)),
			width,
		});
	};
	type Choices = { found: Suggestion[]; identities: IdentitySuggestion[]; sshKeys: SshSuggestion[]; creates: boolean; sshCreate: boolean; color: string };
	const nothing = ({ found, identities, sshKeys, creates, sshCreate }: Choices) =>
		found.length === 0 && identities.length === 0 && sshKeys.length === 0 && !creates && !sshCreate;
	/** What Passky has for this field: logins, identities, SSH public keys, a new password or a new SSH key. */
	const choicesFor = async (input: TextField): Promise<Choices> => {
		const usesSaved = input instanceof HTMLInputElement && loginInput(input);
		const newAccount = input instanceof HTMLInputElement && newAccountPassword(input);
		const identity = input instanceof HTMLInputElement && identityInput(input);
		const ssh = sshInput(input);
		const [matches, people, keys, ready, color] = await Promise.all([
			usesSaved ? getMatches() : [],
			identity ? send({ type: IDENTITY_GET }) : [],
			ssh ? send({ type: SSH_GET }) : null,
			newAccount ? send({ type: LOGIN_CREATE_READY }) : false,
			theme(),
			readOpenOnFocus(),
		]);
		if (usesSaved) updateMatches(matches);
		const found = (Array.isArray(matches) ? (matches as Suggestion[]) : []).filter(
			(item) => Number.isSafeInteger(item?.id) && typeof item.username === "string" && typeof item.website === "string",
		);
		const identities = (Array.isArray(people) ? (people as IdentitySuggestion[]) : []).filter(
			(item) => Number.isSafeInteger(item?.id) && typeof item.title === "string" && typeof item.detail === "string",
		);
		const reply = keys as { keys?: unknown; canCreate?: unknown } | null;
		const sshKeys = (Array.isArray(reply?.keys) ? (reply.keys as SshSuggestion[]) : []).filter(
			(item) => Number.isSafeInteger(item?.id) && typeof item.title === "string",
		);
		return { found, identities, sshKeys, creates: ready === true && !input.value, sshCreate: ssh && reply?.canCreate === true, color };
	};
	/** Puts the Passky button into the field when there is something to offer. */
	const suggest = async (input: TextField) => {
		if (input === active) return;
		close();
		if (passkyVault() || (!(input instanceof HTMLInputElement && (loginInput(input) || newAccountPassword(input) || identityInput(input))) && !sshInput(input)))
			return;
		active = input;
		const current = request;
		const opened = opening;
		const choices = await choicesFor(input);
		if (current !== request) return;
		// Nothing to offer now, but emptying the field or a login saved later can change that.
		if (nothing(choices)) return close();
		onlyCreates = choices.found.length === 0 && choices.identities.length === 0 && choices.sshKeys.length === 0 && !choices.sshCreate;
		button = fieldButton(choices.color, message("loginOpen", "Open Passky"), () => void toggle(true));
		showFloating(button, input);
		position();
		// Pages move their fields without telling, for example when an error appears above them.
		following = setInterval(position, 200);
		if (openOnFocus && opened === opening) openMenu(input, choices);
	};
	const toggle = async (dismissNative = false) => {
		if (dropdown) return closeMenu();
		const input = active;
		if (!input) return;
		const opened = ++opening;
		const choices = await choicesFor(input);
		if (opened !== opening || active !== input) return;
		if (nothing(choices)) return close();
		openMenu(input, choices, dismissNative);
	};
	const fillLogin = (id: number) => {
		filling = true;
		close();
		void send({ type: LOGIN_FILL, id })
			.then((result) => {
				if ((result as { filled?: unknown } | null)?.filled === true && document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
				const code = (result as { copyCode?: unknown } | null)?.copyCode;
				if (typeof code === "string" && /^\d{6,8}$/.test(code)) void navigator.clipboard.writeText(code).catch(() => undefined);
			})
			.catch(() => undefined)
			.finally(() => (filling = false));
	};
	/**
	 * The keyboard shortcut fills the only saved login for this site at once. With more than one it opens the menu on
	 * the login field that has the cursor, or else on the first one on the page.
	 */
	const onShortcut = async () => {
		if (passkyVault() || filling) return;
		const focused = document.activeElement;
		const input =
			focused instanceof HTMLInputElement && loginInput(focused)
				? focused
				: [...document.querySelectorAll<HTMLInputElement>("input")].find((field) => loginInput(field) && field.getClientRects().length > 0);
		if (!input) return;
		const found = await getMatches();
		const logins = (Array.isArray(found) ? (found as Suggestion[]) : []).filter(
			(item) => Number.isSafeInteger(item?.id) && typeof item.username === "string" && typeof item.website === "string",
		);
		if (logins.length === 0) return;
		if (logins.length === 1) return fillLogin(logins[0]!.id);
		if (document.activeElement !== input) input.focus({ preventScroll: false });
		if (active !== input) await suggest(input);
		if (!dropdown && active === input) await toggle(true);
	};
	let stopped = false;
	const onMessage = (message: unknown, _sender: unknown, respond: (answer: unknown) => void) => {
		if (stopped || (message as { type?: unknown } | null)?.type !== LOGIN_SHORTCUT) return;
		// The answer tells the background that this page handles the shortcut itself.
		respond(true);
		void onShortcut().catch(() => undefined);
	};
	try {
		api.runtime.onMessage.addListener(onMessage);
	} catch {}
	const openMenu = (input: TextField, { found, identities, sshKeys, creates, sshCreate, color }: Choices, dismissNative = false) => {
		closeMenu();
		const wasFocused = document.activeElement === input;
		minWidth = creates ? 300 : identities.length > 0 || sshKeys.length > 0 || sshCreate ? 260 : 220;
		dropdown = floatingHost(color);
		const shadow = dropdown.attachShadow({ mode: "closed" });
		menu = shadow;
		const style = document.createElement("style");
		style.textContent = styles;
		style.textContent += ".mark{background:#e8edff}.mark svg{display:block;width:100%;height:100%}.wrap .name,.wrap small{white-space:normal}";
		const box = document.createElement("div");
		box.className = "panel";
		const header = document.createElement("div");
		header.className = "header";
		const mark = document.createElement("span");
		mark.className = "mark";
		mark.append(brandMark());
		const heading = document.createElement("span");
		heading.className = "heading";
		heading.textContent =
			sshKeys.length > 0 || sshCreate
				? message("sshSuggestions", "Passky SSH keys")
				: identities.length === 0
					? message("loginSuggestions", "Passky logins")
					: found.length === 0
						? message("identitySuggestions", "Passky identities")
						: "Passky";
		header.append(mark, heading);
		const list = document.createElement("div");
		list.className = "options";
		list.setAttribute("role", "listbox");
		list.setAttribute("aria-label", heading.textContent);
		const addOption = (letter: string, title: string, detail: string, choose: () => void) => {
			const option = document.createElement("button");
			option.type = "button";
			option.className = "option";
			option.setAttribute("role", "option");
			const avatar = document.createElement("span");
			avatar.className = "avatar";
			avatar.setAttribute("aria-hidden", "true");
			avatar.textContent = letter;
			const copy = document.createElement("span");
			copy.className = "copy";
			const name = document.createElement("span");
			name.className = "name";
			name.textContent = title;
			const site = document.createElement("small");
			site.textContent = detail;
			copy.append(name, site);
			const arrow = document.createElement("span");
			arrow.className = "arrow";
			arrow.setAttribute("aria-hidden", "true");
			arrow.textContent = "›";
			option.append(avatar, copy, arrow);
			option.addEventListener("mousedown", (event) => event.preventDefault());
			option.addEventListener("click", choose);
			list.append(option);
			return option;
		};
		if (creates && input instanceof HTMLInputElement)
			addOption("+", message("loginCreate", "Create a strong password"), message("loginCreateHint", "Saved in Passky before it is filled in"), () => {
				close();
				for (const other of document.querySelectorAll<HTMLInputElement>("input[data-passky-create]")) delete other.dataset.passkyCreate;
				input.dataset.passkyCreate = "";
				const limits = [...(input.form ?? document).querySelectorAll<HTMLInputElement>('input[type="password"]')]
					.filter((other) => other.form === input.form && other.maxLength > 0)
					.map((other) => other.maxLength);
				void send({ type: LOGIN_CREATE, ...accountParts(input.form ?? document), ...(limits.length > 0 ? { maxLength: Math.min(...limits) } : {}) });
			}).classList.add("wrap");
		for (const item of found) {
			const letter = (item.username || item.website).trim().charAt(0).toUpperCase() || "P";
			const detail = typeof item.name === "string" && item.name ? item.name : item.website;
			addOption(letter, item.username || item.website, detail, () => fillLogin(item.id));
		}
		for (const item of identities)
			addOption(item.title.trim().charAt(0).toUpperCase() || "P", item.title, item.detail, () => {
				filling = true;
				close();
				for (const other of document.querySelectorAll<HTMLInputElement>("input[data-passky-identity]")) delete other.dataset.passkyIdentity;
				input.dataset.passkyIdentity = "";
				void send({ type: IDENTITY_FILL, id: item.id }).finally(() => (filling = false));
			});
		for (const item of sshKeys)
			addOption(item.title.trim().charAt(0).toUpperCase() || "S", item.title, message("sshPublicKey", "SSH public key"), () => {
				filling = true;
				close();
				const target = crypto.randomUUID();
				for (const other of document.querySelectorAll<TextField>("[data-passky-ssh-target]")) delete other.dataset.passkySshTarget;
				input.dataset.passkySshTarget = target;
				void send({ type: SSH_FILL, id: item.id, target }).finally(() => {
					if (input.dataset.passkySshTarget === target) delete input.dataset.passkySshTarget;
					filling = false;
				});
			});
		if (sshCreate)
			addOption("+", message("sshCreate", "Create a new SSH key"), message("sshCreateHint", "Open the Passky key editor"), () => {
				close();
				void send({ type: SSH_CREATE });
			}).classList.add("wrap");
		box.append(header, list);
		shadow.append(style, box);
		if (!openOnFocus || identities.length > 0 || input instanceof HTMLTextAreaElement) suppressNative(input);
		showFloating(dropdown, input);
		if (dismissNative && wasFocused && !openOnFocus) {
			dropdown.tabIndex = -1;
			dropdown.focus({ preventScroll: true });
		}
		position();
	};
	const own = (event: Event) => {
		const root = event.target instanceof Element ? event.target.getRootNode() : null;
		const target = root instanceof ShadowRoot ? root.host : event.target;
		return target !== null && (target === dropdown || target === button);
	};
	const onFocus = (event: FocusEvent) => {
		if (filling || own(event)) return;
		if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) void suggest(event.target).catch(() => undefined);
		else close();
	};
	const onSubmit = (event: Event) => {
		if (passkyVault()) return;
		if (!(event.target instanceof HTMLFormElement)) return;
		const help = helpState();
		if (!help) return close();
		if (!event.target.querySelector('input[type="password"]') && !RESET.test(formNames(event.target))) {
			const signup = SIGN_UP.test(`${formNames(event.target)} ${location.pathname}`);
			const allowed = signup ? help.saveSignups : help.saveLogins;
			const user = allowed ? [...event.target.querySelectorAll<HTMLInputElement>("input")].find((input) => loginInput(input) && input.value.trim()) : null;
			if (user && user.value.trim().length <= 100) {
				try {
					sessionStorage.setItem(USERNAME, JSON.stringify({ origin: location.origin, value: user.value.trim(), at: Date.now() }));
				} catch {}
			}
		}
		// What is not going to be saved is not read either.
		const found = passwordForm(event.target);
		if (!found || !(found.signup ? help.saveSignups : help.saveLogins)) return close();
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
		if (own(event)) return;
		if (!(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)) return close();
		if (event.target !== active) void suggest(event.target).catch(() => undefined);
		else if (!openOnFocus) closeMenu();
		else if (button && !dropdown) void toggle().catch(() => undefined);
	};
	const hasPassword = () =>
		[...document.querySelectorAll<HTMLInputElement>("input")].some(
			(input) => (input.type === "password" || hintOf(input) === "one-time-code") && input.getClientRects().length > 0,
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
			title: `${found.update ? message("loginUpdatePrompt", "Update login for") : message("loginSavePrompt", "Save login for")} ${found.website}?`,
			detail: found.username,
			save: found.update ? message("loginReviewUpdate", "Review and update") : message("loginReview", "Review and save"),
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
	// Someone who types does not need the menu over the next field.
	const onInput = (event: Event) => {
		const input = event.target;
		if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) || filling || input !== document.activeElement) return;
		// The password field of a new account has something to offer only while it is empty.
		if (input !== active) return void (input.value || suggest(input).catch(() => undefined));
		if (button && onlyCreates && input.value) close();
		else closeMenu();
	};
	document.addEventListener("input", onInput, true);
	const onKey = (event: KeyboardEvent) => {
		if (event.isComposing || !active || (event.target !== active && event.target !== dropdown)) return;
		const inMenu = event.target === dropdown;
		const handled = () => {
			event.preventDefault();
			event.stopImmediatePropagation();
		};
		if (event.key === "Escape" && dropdown) {
			handled();
			if (inMenu) active.focus();
			closeMenu();
		} else if (event.key === "ArrowDown" && button && !dropdown) {
			handled();
			void toggle().catch(() => undefined);
		} else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && menu) {
			const options = [...menu.querySelectorAll<HTMLButtonElement>(".option")];
			const next = (inMenu ? options.indexOf(menu.activeElement as HTMLButtonElement) : -1) + (event.key === "ArrowDown" ? 1 : -1);
			if (next < -1) return;
			handled();
			if (next === -1) active.focus();
			else options[Math.min(next, options.length - 1)]?.focus();
		}
	};
	const onReady = () => {
		if (passkyVault()) return;
		if (document.documentElement) observer.observe(document.documentElement, { childList: true, subtree: true });
		prepare();
		// The page may have put the cursor into the field before Passky was there.
		if (document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement)
			void suggest(document.activeElement).catch(() => undefined);
		void offer()
			.then(() => {
				readyTimer = setTimeout(() => {
					if (!prompt) void offer().catch(() => undefined);
				}, 600);
			})
			.catch(() => undefined);
	};
	const observer = new MutationObserver((changes) => {
		if (
			changes.some((change) =>
				[...change.addedNodes].some((node) => node instanceof Element && (node.matches("input, textarea") || node.querySelector("input, textarea"))),
			)
		) {
			if (matching && openOnFocus) suppressNative();
			else prepare();
		}
		if (submittedOnPage && !hasPassword()) afterSubmit();
	});
	document.addEventListener("keydown", onKey, true);
	window.addEventListener("scroll", position, true);
	window.addEventListener("resize", position);
	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", onReady, { once: true });
	else onReady();
	return () => {
		stopped = true;
		document.removeEventListener("focusin", onFocus);
		document.removeEventListener("submit", onSubmit, true);
		document.removeEventListener("input", onInput, true);
		document.removeEventListener("click", onClick, true);
		document.removeEventListener("keydown", onKey, true);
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
