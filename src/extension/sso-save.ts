import { restore } from "../core/connect.ts";
import { browserVaults } from "../platform/browser-vault-files.ts";
import { knownSsoProviders, ssoProvider } from "../core/sso.ts";
import { hostname, normalizeWebsite } from "../core/website.ts";
import { siteDomain } from "../core/site-domain.ts";
import type { AccountSnapshot } from "../core/snapshot.ts";
import { SESSION_KEY, type ExtensionApi } from "../platform/extension-api.ts";
import { SSO_CLEAR, SSO_EXISTS, SSO_IGNORE, SSO_IGNORED_KEY, SSO_OFFER_PREFIX, SSO_RETURN, SSO_SAVE, SSO_START } from "./sso-capture.ts";

const PENDING_PREFIX = "passky-sso-pending-";
const MAX_AGE = 10 * 60_000;

type Pending = { hostname: string; provider: string; at: number; returned?: boolean };

function relatedHost(source: string, destination: string): boolean {
	return siteDomain(source) === siteDomain(destination);
}

export interface SsoOffer {
	website: string;
	provider: string;
}

export function ssoSaveBroker(api: ExtensionApi): void {
	const saved = async (provider: string, site: string) => {
		const stored = (await api.storage.session.get(SESSION_KEY))[SESSION_KEY] as { snapshot?: AccountSnapshot; lockAt?: number } | undefined;
		if (!stored?.snapshot || typeof stored.lockAt !== "number" || stored.lockAt <= Date.now()) return false;
		const vault = await restore(stored.snapshot, null, undefined, browserVaults()).catch(() => null);
		if (!vault || vault.locked) return false;
		const matches = () =>
			vault.entries.some((entry) => {
				const host = hostname(entry.website);
				return entry.kind === "note" && host && siteDomain(host) === site && ssoProvider(entry.data).toLowerCase() === provider.toLowerCase();
			});
		if (matches()) return true;
		try {
			await vault.refresh();
		} catch {
			return null;
		}
		return vault.vaultProblem ? null : matches();
	};
	api.runtime.onMessage.addListener((message, sender, respond) => {
		const request = message as { type?: unknown; provider?: unknown } | null;
		if (![SSO_START, SSO_RETURN, SSO_CLEAR, SSO_SAVE, SSO_IGNORE, SSO_EXISTS].includes(request?.type as string)) return;
		const tabId = sender.tab?.id;
		const pendingKey = typeof tabId === "number" ? `${PENDING_PREFIX}${tabId}` : "";
		if (request?.type === SSO_CLEAR) {
			if (!pendingKey) return void respond(false);
			void api.storage.session.remove(pendingKey).then(
				() => respond(true),
				() => respond(false),
			);
			return true;
		}
		let url: URL;
		try {
			url = new URL(sender.url ?? sender.tab?.url ?? "");
		} catch {
			return void respond(false);
		}
		if (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost")) return void respond(false);
		if (request?.type === SSO_IGNORE) {
			void (async () => {
				const site = siteDomain(url.hostname);
				const stored = (await api.storage.local.get(SSO_IGNORED_KEY))[SSO_IGNORED_KEY];
				const ignored = Array.isArray(stored) ? stored.filter((value): value is string => typeof value === "string") : [];
				await api.storage.local.set({ [SSO_IGNORED_KEY]: [...new Set([...ignored, site])].sort() });
				if (pendingKey) await api.storage.session.remove(pendingKey);
			})().then(
				() => respond(true),
				() => respond(false),
			);
			return true;
		}
		const provider = request?.provider;
		if (request?.type === SSO_START) {
			if (typeof provider !== "string" || !knownSsoProviders.includes(provider as (typeof knownSsoProviders)[number])) return void respond(false);
			if (!pendingKey) return void respond(false);
			void api.storage.session.set({ [pendingKey]: { hostname: url.hostname, provider, at: Date.now() } satisfies Pending }).then(
				() => respond(true),
				() => respond(false),
			);
			return true;
		}
		if (request?.type === SSO_RETURN) {
			if (!pendingKey) return void respond(null);
			void api.storage.session
				.get(pendingKey)
				.then(async (stored) => {
					const pending = stored[pendingKey] as Partial<Pending> | undefined;
					if (!pending || typeof pending.at !== "number") return null;
					const age = Date.now() - pending.at;
					if (age < 0 || age >= MAX_AGE) {
						await api.storage.session.remove(pendingKey);
						return null;
					}
					if (
						pending.returned ||
						typeof pending.hostname !== "string" ||
						typeof pending.provider !== "string" ||
						!knownSsoProviders.includes(pending.provider as (typeof knownSsoProviders)[number]) ||
						!relatedHost(pending.hostname, url.hostname)
					)
						return null;
					await api.storage.session.set({ [pendingKey]: { ...pending, returned: true } });
					return pending.provider;
				})
				.then(respond, () => respond(null));
			return true;
		}
		if (typeof provider !== "string" || !knownSsoProviders.includes(provider as (typeof knownSsoProviders)[number])) return void respond(false);
		if (request?.type === SSO_EXISTS) {
			void saved(provider, siteDomain(url.hostname)).then(respond, () => respond(null));
			return true;
		}
		void (async () => {
			const exists = await saved(provider, siteDomain(url.hostname));
			if (exists !== false) return exists === true;
			const pending = pendingKey ? ((await api.storage.session.get(pendingKey))[pendingKey] as Partial<Pending> | undefined) : undefined;
			const base =
				pending?.returned && pending.provider === provider && typeof pending.hostname === "string" && relatedHost(pending.hostname, url.hostname)
					? siteDomain(pending.hostname)
					: null;
			const offer: SsoOffer = { website: normalizeWebsite(base ?? url.origin), provider };
			const id = crypto.randomUUID();
			await api.storage.session.set({ [`${SSO_OFFER_PREFIX}${id}`]: offer });
			await api.tabs.create({ url: api.runtime.getURL(`index.html?view=tab&sso=${id}`) });
			return true;
		})().then(respond, () => respond(false));
		return true;
	});
}

export async function readSsoOffer(api: ExtensionApi, id: string): Promise<SsoOffer | null> {
	if (!/^[\da-f-]{36}$/i.test(id)) return null;
	const key = `${SSO_OFFER_PREFIX}${id}`;
	const stored = (await api.storage.session.get(key))[key] as Partial<SsoOffer> | undefined;
	await api.storage.session.remove(key);
	if (typeof stored?.website !== "string" || typeof stored.provider !== "string") return null;
	if (!knownSsoProviders.includes(stored.provider as (typeof knownSsoProviders)[number])) return null;
	if (stored.website.length < 2 || stored.website.length > 100) return null;
	return { website: stored.website, provider: stored.provider };
}
