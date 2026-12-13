import { cardBrand, cardDigits, lastFour, luhnValid, normalizeMonth, normalizeYear, readCard } from "../core/cards.ts";
import { siteDomain } from "../core/site-domain.ts";
import { readPage } from "../core/site-match.ts";
import { snapshotKeys } from "../core/snapshot-lock.ts";
import type { AccountSnapshot } from "../core/snapshot.ts";
import { SESSION_KEY, type ExtensionApi } from "../platform/extension-api.ts";
import { readBrowserHelp } from "./browser-help.ts";
import { CARD_CLEAR, CARD_OFFER, CARD_RETURN, CARD_SUBMIT, type SubmittedCard } from "./card-assistant.ts";
import { openVault } from "./fresh-vault.ts";
import { SSO_IGNORED_KEY } from "./sso-capture.ts";

const PENDING_PREFIX = "passky-card-pending-";
const OFFER_PREFIX = "passky-card-offer-";
const MAX_AGE = 10 * 60_000;

export interface CardOffer extends SubmittedCard {
	at: number;
	/** The saved card that got a new date. */
	entryId?: number;
}

type Pending = CardOffer & { sites: string[]; returned?: boolean };

export const isCardSecretKey = (key: string): boolean => key.startsWith(PENDING_PREFIX) || key.startsWith(OFFER_PREFIX);

const fresh = (at: unknown): boolean => typeof at === "number" && at <= Date.now() && Date.now() - at < MAX_AGE;

/** Pages can send anything, so the card is checked again and only its own fields are kept. */
function checkedCard(value: unknown): SubmittedCard | null {
	const card = value as Partial<Record<keyof SubmittedCard, unknown>> | null | undefined;
	const text = (field: keyof SubmittedCard) => (typeof card?.[field] === "string" ? (card[field] as string) : "");
	const checked = {
		cardholder: text("cardholder").trim(),
		number: cardDigits(text("number")),
		expMonth: normalizeMonth(text("expMonth")),
		expYear: normalizeYear(text("expYear")),
		cvv: text("cvv"),
	};
	const valid = checked.cardholder.length <= 100 && luhnValid(checked.number) && checked.expMonth && checked.expYear.length === 4;
	return valid && /^(?:\d{3,4})?$/.test(checked.cvv) ? checked : null;
}

export function cardBroker(api: ExtensionApi): void {
	const unlocked = async () => {
		const stored = (await api.storage.session.get(SESSION_KEY))[SESSION_KEY] as { snapshot?: AccountSnapshot; lockAt?: number } | undefined;
		return !!stored?.snapshot && snapshotKeys(stored.snapshot) != null && typeof stored.lockAt === "number" && stored.lockAt > Date.now();
	};
	const forget = async (key: string) => {
		await api.storage.session.remove(key);
		await api.alarms.clear(key);
	};
	/** Keeps a card in memory for a short time, and not at all when Passky gets locked meanwhile. */
	const keep = async (key: string, value: CardOffer): Promise<boolean> => {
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
	const ignored = async (sites: string[]) => {
		const stored = (await api.storage.local.get(SSO_IGNORED_KEY))[SSO_IGNORED_KEY];
		return Array.isArray(stored) && sites.some((site) => stored.includes(site));
	};

	api.runtime.onMessage.addListener((message, sender, respond) => {
		const request = message as { type?: unknown; card?: unknown; from?: unknown } | null;
		if (![CARD_SUBMIT, CARD_RETURN, CARD_OFFER, CARD_CLEAR].includes(request?.type as string)) return;
		const tabId = sender.tab?.id;
		if (typeof tabId !== "number") return void respond(null);
		const page = readPage(sender.url ?? sender.tab?.url ?? "");
		if (!page?.secure) return void respond(null);
		const site = siteDomain(page.host);
		const key = `${PENDING_PREFIX}${tabId}`;

		void (async () => {
			if (request?.type === CARD_CLEAR) {
				await forget(key);
				return true;
			}
			if (request?.type === CARD_SUBMIT) {
				const card = checkedCard(request.card);
				if (!card || !(await readBrowserHelp(api)).saveCards) return false;
				// Shops often send people to a payment company and back, so the offer may wait for the shop.
				const from = typeof request.from === "string" ? readPage(request.from) : null;
				const sites = [...new Set([site, ...(from?.secure ? [siteDomain(from.host)] : [])])];
				if (await ignored(sites)) return false;
				return keep(key, { ...card, sites, at: Date.now() } as Pending);
			}

			const pending = (await api.storage.session.get(key))[key] as Partial<Pending> | undefined;
			if (!pending) return null;
			const card = checkedCard(pending);
			if (!card || !fresh(pending.at)) {
				await forget(key);
				return null;
			}
			if (!pending.sites?.includes(site)) return null;

			if (request?.type === CARD_OFFER) {
				if (!pending.returned) return false;
				const id = crypto.randomUUID();
				const offer: CardOffer = { ...card, at: Date.now(), ...(Number.isSafeInteger(pending.entryId) ? { entryId: pending.entryId! } : {}) };
				if (!(await keep(`${OFFER_PREFIX}${id}`, offer))) {
					await forget(key);
					return false;
				}
				await api.tabs.create({ url: api.runtime.getURL(`index.html?view=tab&card=${id}`) });
				await forget(key);
				return true;
			}

			if (pending.returned) return null;
			const vault = (await ignored(pending.sites)) || !(await readBrowserHelp(api)).saveCards ? null : await openVault(api);
			const current = vault
				? await vault.refresh().then(
						() => !vault.vaultProblem && vault.capabilities.itemTypes,
						() => false,
					)
				: false;
			const saved = (vault?.entries ?? []).filter((entry) => entry.kind === "card").map((entry) => ({ id: entry.id, card: readCard(entry.data) }));
			const same = saved.filter((item) => cardDigits(item.card.number) === card.number);
			const known = same.some((item) => normalizeMonth(item.card.expMonth) === card.expMonth && normalizeYear(item.card.expYear) === card.expYear);
			if (!current || known) {
				await forget(key);
				return null;
			}
			const outdated = same[0];
			// Passky can get locked while the server answers.
			const kept = { ...pending, ...(outdated ? { entryId: outdated.id } : {}), returned: true } as Pending;
			if (!(await keep(key, kept))) return null;
			return { brand: cardBrand(card.number), lastFour: lastFour(card.number), ...(outdated ? { update: true } : {}) };
		})().then(respond, () => respond(null));
		return true;
	});
}

export async function readCardOffer(api: ExtensionApi, id: string): Promise<CardOffer | null> {
	if (!/^[\da-f-]{36}$/i.test(id)) return null;
	const key = `${OFFER_PREFIX}${id}`;
	const offer = (await api.storage.session.get(key))[key] as Partial<CardOffer> | undefined;
	await api.storage.session.remove(key);
	await api.alarms.clear(key);
	const card = checkedCard(offer);
	if (!card || !fresh(offer?.at)) return null;
	return { ...card, at: offer!.at!, ...(Number.isSafeInteger(offer!.entryId) ? { entryId: offer!.entryId! } : {}) };
}
