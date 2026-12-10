import { restore } from "../core/connect.ts";
import { siteDomain } from "../core/site-domain.ts";
import { loginName } from "../core/login-name.ts";
import { matchesPage, readPage } from "../core/site-match.ts";
import { snapshotKeys } from "../core/snapshot-lock.ts";
import { otpCode, parseOtp } from "../core/totp.ts";
import { hostname } from "../core/website.ts";
import type { AccountSnapshot } from "../core/snapshot.ts";
import { fillCredentials } from "../platform/fill.ts";
import { SESSION_KEY, type ExtensionApi } from "../platform/extension-api.ts";
import { SSO_IGNORED_KEY } from "./sso-capture.ts";
import { LOGIN_CLEAR, LOGIN_FILL, LOGIN_GET, LOGIN_OFFER, LOGIN_OFFER_PREFIX, LOGIN_RETURN, LOGIN_SUBMIT } from "./login-assistant.ts";

const PENDING_PREFIX = "passky-login-pending-";
const MAX_AGE = 10 * 60_000;

export interface LoginOffer {
	website: string;
	username: string;
	password: string;
	at: number;
}

type Pending = LoginOffer & { site: string; returned?: boolean };

export function isLoginSecretKey(key: string): boolean {
	return key.startsWith(PENDING_PREFIX) || key.startsWith(LOGIN_OFFER_PREFIX);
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

export function loginBroker(api: ExtensionApi): void {
	const forget = async (key: string) => {
		await api.storage.session.remove(key);
		await api.alarms.clear(key);
	};
	const account = async () => {
		const stored = (await api.storage.session.get(SESSION_KEY))[SESSION_KEY] as { snapshot?: AccountSnapshot; lockAt?: number } | undefined;
		if (!stored?.snapshot || typeof stored.lockAt !== "number" || stored.lockAt <= Date.now()) return null;
		const opened = await restore(stored.snapshot, null).catch(() => null);
		return opened && !opened.locked ? opened : null;
	};
	api.runtime.onMessage.addListener((message, sender, respond) => {
		const request = message as { type?: unknown; id?: unknown; username?: unknown; password?: unknown } | null;
		if (![LOGIN_GET, LOGIN_FILL, LOGIN_SUBMIT, LOGIN_RETURN, LOGIN_OFFER, LOGIN_CLEAR].includes(request?.type as string)) return;
		const tabId = sender.tab?.id;
		if (typeof tabId !== "number") return void respond(null);
		const page = readPage(sender.url ?? sender.tab?.url ?? "");
		if (!page?.secure) return void respond(null);
		const key = `${PENDING_PREFIX}${tabId}`;
		void (async () => {
			if (request?.type === LOGIN_CLEAR) {
				await forget(key);
				return true;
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
				const stored = (await api.storage.session.get(SESSION_KEY))[SESSION_KEY] as { snapshot?: AccountSnapshot; lockAt?: number } | undefined;
				if (!stored?.snapshot || snapshotKeys(stored.snapshot) == null || typeof stored.lockAt !== "number" || stored.lockAt <= Date.now()) return false;
				const at = Date.now();
				await api.storage.session.set({
					[key]: {
						website: siteDomain(page.host),
						site: siteDomain(page.host),
						username: request.username.trim(),
						password: request.password,
						at,
					} satisfies Pending,
				});
				try {
					await api.alarms.create(key, { when: at + MAX_AGE });
				} catch {
					await api.storage.session.remove(key);
					return false;
				}
				const current = (await api.storage.session.get(SESSION_KEY))[SESSION_KEY] as { snapshot?: AccountSnapshot; lockAt?: number } | undefined;
				if (!current?.snapshot || snapshotKeys(current.snapshot) == null || typeof current.lockAt !== "number" || current.lockAt <= Date.now()) {
					await forget(key);
					return false;
				}
				return true;
			}
			if (request?.type === LOGIN_GET || request?.type === LOGIN_FILL) {
				const vault = await account();
				if (!vault) return request.type === LOGIN_GET ? [] : false;
				const entries = vault.entries.filter((entry) => entry.kind === "login" && matchesPage(entry.website, page));
				if (request.type === LOGIN_GET)
					return entries.map((entry) => ({ id: entry.id, username: entry.username, website: entry.website, name: loginName(entry) }));
				const entry = entries.find((item) => item.id === request.id);
				const host = entry ? hostname(entry.website) : null;
				if (!entry || !host) return false;
				const otp = entry.otp ? parseOtp(entry.otp) : null;
				const code = otp ? (await otpCode(otp)).code : "";
				const [filled] = await api.scripting.executeScript({
					target: { tabId },
					func: fillCredentials as never,
					args: [entry.username, entry.password, page.host, code],
				});
				if (filled?.result !== "filled" && filled?.result !== "filled-code") return false;
				return { filled: true, copyCode: filled.result === "filled" ? code : "" };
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
				const stored = (await api.storage.session.get(SESSION_KEY))[SESSION_KEY] as { snapshot?: AccountSnapshot; lockAt?: number } | undefined;
				if (!stored?.snapshot || snapshotKeys(stored.snapshot) == null || typeof stored.lockAt !== "number" || stored.lockAt <= Date.now()) {
					await forget(key);
					return false;
				}
				const id = crypto.randomUUID();
				const offerKey = `${LOGIN_OFFER_PREFIX}${id}`;
				const at = Date.now();
				await api.storage.session.set({
					[offerKey]: {
						website: pending.website,
						username: pending.username,
						password: pending.password,
						at,
					} satisfies LoginOffer,
				});
				try {
					await api.alarms.create(offerKey, { when: at + MAX_AGE });
				} catch {
					await api.storage.session.remove(offerKey);
					return false;
				}
				const current = (await api.storage.session.get(SESSION_KEY))[SESSION_KEY] as { snapshot?: AccountSnapshot; lockAt?: number } | undefined;
				if (!current?.snapshot || snapshotKeys(current.snapshot) == null || typeof current.lockAt !== "number" || current.lockAt <= Date.now()) {
					await forget(offerKey);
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
			if (vault.entries.some((entry) => entry.kind === "login" && matchesPage(entry.website, page) && entry.username === pending.username)) {
				await forget(key);
				return null;
			}
			await api.storage.session.set({ [key]: { ...pending, returned: true } });
			return { website: pending.website, username: pending.username };
		})().then(respond, () => respond(null));
		return true;
	});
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
	return offer as LoginOffer;
}
