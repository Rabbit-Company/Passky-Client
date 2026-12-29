import { isCardSecretKey } from "./card-broker.ts";
import { readBrowserHelp, type BrowserHelp } from "./browser-help.ts";
import { createdLogin, forgetCreatedLogin, openCreateLogin } from "./create-login.ts";
import { freshVault, openVault } from "./fresh-vault.ts";
import { siteDomain } from "../core/site-domain.ts";
import { accountNamesOf, loginEmail } from "../core/login-email.ts";
import { loginName } from "../core/login-name.ts";
import { matchesPage, readPage, type Page } from "../core/site-match.ts";
import { snapshotKeys } from "../core/snapshot-lock.ts";
import { otpCode, parseOtp } from "../core/totp.ts";
import { hostname } from "../core/website.ts";
import type { StoredEntry } from "@rabbit-company/passky-api";
import type { AccountSnapshot } from "../core/snapshot.ts";
import { fillCredentials } from "../platform/fill.ts";
import { SESSION_KEY, type ExtensionApi } from "../platform/extension-api.ts";
import { SSO_IGNORED_KEY } from "./sso-capture.ts";
import { rememberFill, UPGRADE_PREFIX } from "./passkey-upgrade.ts";
import {
	LOGIN_CLEAR,
	LOGIN_CREATE,
	LOGIN_CREATE_READY,
	LOGIN_FILL,
	LOGIN_GET,
	LOGIN_OFFER,
	LOGIN_OFFER_PREFIX,
	LOGIN_RETURN,
	LOGIN_SUBMIT,
} from "./login-assistant.ts";

const PENDING_PREFIX = "passky-login-pending-";
const MAX_AGE = 10 * 60_000;

export interface LoginOffer {
	website: string;
	username: string;
	email?: string;
	password: string;
	at: number;
	/** The saved login this one replaces. */
	entryId?: number;
}

type Pending = LoginOffer & { site: string; signup: boolean; names?: string[]; returned?: boolean };

/** Logins and cards taken from a page, which must not outlive the lock. */
export function isLoginSecretKey(key: string): boolean {
	return isCardSecretKey(key) || key.startsWith(PENDING_PREFIX) || key.startsWith(LOGIN_OFFER_PREFIX) || key.startsWith(UPGRADE_PREFIX);
}

export async function clearLoginSecrets(api: ExtensionApi): Promise<void> {
	const stored = await api.storage.session.get(null);
	await Promise.all(
		Object.keys(stored)
			.filter(isLoginSecretKey)
			.map(async (key) => {
				await api.storage.session.remove(key);
				await api.alarms.clear(key);
			}),
	);
}

export interface LoginBroker {
	/** Fills the login for the page in the tab when the site has exactly one. Returns whether it did. */
	fillOnlyLogin(tabId: number, url: string): Promise<boolean>;
}

export function loginBroker(api: ExtensionApi, currentVault = freshVault(api)): LoginBroker {
	const forget = async (key: string) => {
		await api.storage.session.remove(key);
		await api.alarms.clear(key);
	};
	const account = () => openVault(api);
	const unlocked = async () => {
		const stored = (await api.storage.session.get(SESSION_KEY))[SESSION_KEY] as { snapshot?: AccountSnapshot; lockAt?: number } | undefined;
		return !!stored?.snapshot && snapshotKeys(stored.snapshot) != null && typeof stored.lockAt === "number" && stored.lockAt > Date.now();
	};
	/** Keeps a login in memory for a short time, and not at all when Passky gets locked meanwhile. */
	const keep = async (key: string, value: LoginOffer): Promise<boolean> => {
		if (!(await unlocked())) return false;
		await api.storage.session.set({ [key]: value });
		try {
			await api.alarms.create(key, { when: value.at + MAX_AGE });
		} catch {
			await api.storage.session.remove(key);
			return false;
		}
		if (await unlocked()) return true;
		await forget(key);
		return false;
	};
	const maySave = async (signup: boolean) => (await readBrowserHelp(api))[signup ? "saveSignups" : "saveLogins"];
	const loginsFor = async (page: Page): Promise<StoredEntry[]> => {
		const vault = await currentVault();
		return vault ? vault.entries.filter((entry) => entry.kind === "login" && matchesPage(entry.website, page)) : [];
	};
	const fill = async (tabId: number, page: Page, entry: StoredEntry, help: BrowserHelp): Promise<false | { filled: true; copyCode: string }> => {
		if (!hostname(entry.website)) return false;
		const otp = entry.otp ? parseOtp(entry.otp) : null;
		const code = otp && (help.fillCodes || help.copyCodes) ? (await otpCode(otp)).code : "";
		const [filled] = await api.scripting.executeScript({
			target: { tabId },
			func: fillCredentials as never,
			args: [entry.username, entry.password, page.host, help.fillCodes ? code : "", loginEmail(entry)],
		});
		if (filled?.result !== "filled" && filled?.result !== "filled-code") return false;
		await rememberFill(api, tabId, { site: siteDomain(page.host), names: accountNamesOf(entry), folder: entry.folder }).catch(() => undefined);
		return { filled: true, copyCode: filled.result === "filled" && help.copyCodes ? code : "" };
	};
	api.runtime.onMessage.addListener((message, sender, respond) => {
		const request = message as {
			type?: unknown;
			id?: unknown;
			username?: unknown;
			password?: unknown;
			signup?: unknown;
			names?: unknown;
			email?: unknown;
			asks?: unknown;
			maxLength?: unknown;
		} | null;
		if (![LOGIN_CREATE_READY, LOGIN_CREATE, LOGIN_GET, LOGIN_FILL, LOGIN_SUBMIT, LOGIN_RETURN, LOGIN_OFFER, LOGIN_CLEAR].includes(request?.type as string))
			return;
		const tabId = sender.tab?.id;
		if (typeof tabId !== "number") return void respond(null);
		const email = typeof request?.email === "string" ? request.email.trim().slice(0, 100) : "";
		const page = readPage(sender.url ?? sender.tab?.url ?? "");
		if (!page?.secure) return void respond(null);
		const key = `${PENDING_PREFIX}${tabId}`;
		void (async () => {
			if (request?.type === LOGIN_CLEAR) {
				await forget(key);
				return true;
			}
			if (request?.type === LOGIN_CREATE_READY || request?.type === LOGIN_CREATE) {
				if (!(await readBrowserHelp(api)).suggestPasswords) return false;
				// A locked vault is fine, the window asks to unlock it first.
				const stored = (await api.storage.session.get(SESSION_KEY))[SESSION_KEY] as { snapshot?: AccountSnapshot } | undefined;
				if (!stored?.snapshot) return false;
				if (request.type === LOGIN_CREATE_READY) return true;
				const username = typeof request.username === "string" ? request.username.trim().slice(0, 100) : "";
				const limit = request.maxLength;
				const asks = (["username", "email"] as const).filter((field) => Array.isArray(request.asks) && request.asks.includes(field));
				const maxLength = typeof limit === "number" && Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 100;
				return openCreateLogin(api, tabId, page, { username, email, asks, maxLength });
			}
			if (request?.type === LOGIN_SUBMIT) {
				if (
					typeof request.username !== "string" ||
					typeof request.password !== "string" ||
					!request.username.trim() ||
					!request.password ||
					request.username.length > 100 ||
					request.password.length > 100
				)
					return false;
				const signup = request.signup === true;
				const names = Array.isArray(request.names)
					? request.names.filter((name): name is string => typeof name === "string" && name.length <= 100).slice(0, 5)
					: [];
				if (!(await maySave(signup))) return false;
				return keep(key, {
					website: siteDomain(page.host),
					site: siteDomain(page.host),
					username: request.username.trim(),
					...(email && email !== request.username.trim() ? { email } : {}),
					password: request.password,
					signup,
					names,
					at: Date.now(),
				} satisfies Pending as Pending);
			}
			if (request?.type === LOGIN_GET || request?.type === LOGIN_FILL) {
				const help = await readBrowserHelp(api);
				if (!help.suggestLogins) return request.type === LOGIN_GET ? [] : false;
				const entries = await loginsFor(page);
				if (request.type === LOGIN_GET)
					return entries.map((entry) => ({ id: entry.id, username: entry.username, website: entry.website, name: loginName(entry) }));
				const entry = entries.find((item) => item.id === request.id);
				return entry ? fill(tabId, page, entry, help) : false;
			}
			const pending = (await api.storage.session.get(key))[key] as Partial<Pending> | undefined;
			if (!pending || typeof pending.at !== "number" || pending.at > Date.now()) return null;
			if (Date.now() - pending.at >= MAX_AGE) {
				await forget(key);
				return null;
			}
			if (pending.site !== siteDomain(page.host)) return null;
			if (request?.type === LOGIN_OFFER) {
				if (!pending.returned || typeof pending.website !== "string" || typeof pending.username !== "string" || typeof pending.password !== "string")
					return false;
				const id = crypto.randomUUID();
				const offer: LoginOffer = {
					website: pending.website,
					username: pending.username,
					...(typeof pending.email === "string" ? { email: pending.email } : {}),
					password: pending.password,
					at: Date.now(),
					...(Number.isSafeInteger(pending.entryId) ? { entryId: pending.entryId! } : {}),
				};
				if (!(await keep(`${LOGIN_OFFER_PREFIX}${id}`, offer))) {
					await forget(key);
					return false;
				}
				await api.tabs.create({ url: api.runtime.getURL(`index.html?view=tab&login=${id}`) });
				await forget(key);
				return true;
			}
			if (request?.type !== LOGIN_RETURN || pending.returned) return null;
			const ignored = (await api.storage.local.get(SSO_IGNORED_KEY))[SSO_IGNORED_KEY];
			if (Array.isArray(ignored) && ignored.includes(pending.site)) {
				await forget(key);
				return null;
			}
			if (!(await maySave(pending.signup === true))) {
				await forget(key);
				return null;
			}
			const vault = await account();
			if (!vault) {
				await forget(key);
				return null;
			}
			try {
				await vault.refresh();
			} catch {
				await forget(key);
				return null;
			}
			if (vault.vaultProblem) {
				await forget(key);
				return null;
			}
			// A sign-up form can ask for both a username and an email, and the saved login may use either.
			const names = [pending.username, ...(pending.email ? [pending.email] : []), ...(pending.names ?? [])];
			const known = (entry: StoredEntry) => accountNamesOf(entry).some((name) => names.includes(name));
			const logins = vault.entries.filter((entry) => entry.kind === "login" && matchesPage(entry.website, page));
			const createdId = pending.signup ? await createdLogin(api, tabId, pending.site) : null;
			if (pending.signup) await forgetCreatedLogin(api, tabId);
			if (logins.some((entry) => known(entry) && entry.password === pending.password)) {
				await forget(key);
				return null;
			}
			const outdated = logins.find((entry) => entry.id === createdId) ?? logins.find((entry) => entry.username === pending.username) ?? logins.find(known);
			const offered = outdated
				? {
						...pending,
						// Signing in with one of the two must not drop the other one.
						...(known(outdated) && (loginEmail(outdated) || !pending.email) ? { username: outdated.username, email: loginEmail(outdated) } : {}),
						entryId: outdated.id,
					}
				: pending;
			// Passky can get locked while the server answers.
			if (!(await keep(key, { ...offered, returned: true } as Pending))) return null;
			return { website: offered.website, username: offered.username, ...(outdated ? { update: true } : {}) };
		})().then(respond, () => respond(null));
		return true;
	});

	return {
		async fillOnlyLogin(tabId, url) {
			const page = readPage(url);
			const help = await readBrowserHelp(api);
			if (!page?.secure || !help.suggestLogins) return false;
			const logins = await loginsFor(page);
			if (logins.length !== 1) return false;
			// Without the page script nobody pastes a code, so it is filled in or not used.
			return (await fill(tabId, page, logins[0]!, { ...help, copyCodes: false })) !== false;
		},
	};
}

export async function readLoginOffer(api: ExtensionApi, id: string): Promise<LoginOffer | null> {
	if (!/^[\da-f-]{36}$/i.test(id)) return null;
	const key = `${LOGIN_OFFER_PREFIX}${id}`;
	const offer = (await api.storage.session.get(key))[key] as Partial<LoginOffer> | undefined;
	await api.storage.session.remove(key);
	await api.alarms.clear(key);
	if (typeof offer?.at !== "number" || offer.at > Date.now() || Date.now() - offer.at >= MAX_AGE) return null;
	if (typeof offer.website !== "string" || typeof offer.username !== "string" || typeof offer.password !== "string") return null;
	if (!hostname(offer.website) || !offer.username || !offer.password || offer.username.length > 100 || offer.password.length > 100) return null;
	if (offer.email !== undefined && (typeof offer.email !== "string" || offer.email.length > 100)) return null;
	if (offer.entryId !== undefined && !Number.isSafeInteger(offer.entryId)) return null;
	return offer as LoginOffer;
}
