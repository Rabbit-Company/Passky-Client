import { brandNames, cardBrand, cardDigits, cardExpired, lastFour, luhnValid, normalizeMonth, normalizeYear, type CardBrand } from "../core/cards.ts";
import { fillCardFields, type CardValues } from "../platform/fill-card.ts";
import { extensionApi, type ExtensionApi } from "../platform/extension-api.ts";
import { passkyVault } from "./login-assistant.ts";
import { browserHelpState } from "./browser-help.ts";
import { offerShown, saveOffer } from "./save-offer.ts";
import { SSO_IGNORE, SSO_THEME_KEY } from "./sso-capture.ts";

export const CARD_SUBMIT = "passky-card-submit";
export const CARD_RETURN = "passky-card-return";
export const CARD_OFFER = "passky-card-offer";
export const CARD_CLEAR = "passky-card-clear";

export interface SubmittedCard {
	cardholder: string;
	number: string;
	expMonth: string;
	expYear: string;
	cvv: string;
}

/** After the login offer had its turn, so the two never cover each other. */
const FIRST_LOOK = 1_500;
const LOOK_EVERY = 1_000;
const LOOK_FOR = 5 * 60_000;

/** Buttons that send a payment without submitting a form. */
const PAY =
	/\b(?:pay|buy|order|purchase|checkout|submit|save|add|continue|next|confirm|donate|subscribe|bezahlen|zahlen|kaufen|bestellen|weiter|speichern|payer|acheter|commander|valider|continuer|enregistrer|plačaj|kupi|naroči|potrdi|naprej|shrani)/i;

function expiry({ combined, month, year }: CardValues): { expMonth: string; expYear: string } {
	// A menu can show "03 - March" and keep another value, and the number people see is the right one.
	const number = (choices: string[]) => choices.map((choice) => /\d+/.exec(choice)?.[0] ?? "").find(Boolean) ?? "";
	const [, isoYear, isoMonth] = /^\s*(\d{4})-(\d{1,2})\s*$/.exec(combined) ?? [];
	const [, shortMonth, shortYear] = /^\s*(\d{1,2})\s*[/\-. ]\s*(\d{4}|\d{2})\s*$/.exec(combined) ?? /^\s*(\d{2})(\d{4}|\d{2})\s*$/.exec(combined) ?? [];
	return { expMonth: normalizeMonth(isoMonth ?? shortMonth ?? number(month)), expYear: normalizeYear(isoYear ?? shortYear ?? number(year)) };
}

/** The card typed into the page, or null until it has a real number and a date that is still valid. */
export function typedCard(now = new Date(), source?: Element): SubmittedCard | null {
	const values = fillCardFields("read", "", source);
	if (!values) return null;
	const card = {
		cardholder: values.cardholder.trim().slice(0, 100),
		number: cardDigits(values.number.trim()),
		...expiry(values),
		cvv: /^\d{3,4}$/.test(values.cvv.trim()) ? values.cvv.trim() : "",
	};
	return luhnValid(card.number) && card.expMonth && card.expYear.length === 4 && !cardExpired(card, now) ? card : null;
}

export function installCardAssistant(api: ExtensionApi = extensionApi()): () => void {
	if (location.protocol !== "https:" && !(location.protocol === "http:" && location.hostname === "localhost")) return () => undefined;
	if (location.hostname === "vault.passky.org") return () => undefined;
	const helpState = browserHelpState(api);

	let sent = "";
	let prompt: HTMLElement | null = null;
	let looking: ReturnType<typeof setInterval> | null = null;
	let first: ReturnType<typeof setTimeout> | null = null;
	let busy = false;

	const send = (value: unknown) => {
		try {
			return api.runtime.sendMessage(value).catch(() => null);
		} catch {
			return Promise.resolve(null);
		}
	};
	const message = (key: string, fallback: string) => {
		try {
			return api.i18n?.getMessage(key) || fallback;
		} catch {
			return fallback;
		}
	};
	const theme = async () => {
		const choice = await api.storage.local.get(SSO_THEME_KEY).then(
			(stored) => stored[SSO_THEME_KEY],
			() => null,
		);
		return choice === "dark" || (choice !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light";
	};
	const stopLooking = () => {
		if (looking) clearInterval(looking);
		looking = null;
	};
	const closePrompt = () => {
		prompt?.remove();
		prompt = null;
	};

	const offer = async () => {
		// A payment form that is still there means that the payment was not accepted yet.
		if (busy || prompt || offerShown() || fillCardFields(null, "") === "has-fields") return;
		busy = true;
		try {
			const found = (await send({ type: CARD_RETURN })) as { brand?: unknown; lastFour?: unknown; update?: unknown } | null;
			stopLooking();
			if (!found || typeof found.lastFour !== "string" || typeof found.brand !== "string") return;
			const card = saveOffer({
				theme: await theme(),
				title: found.update ? message("cardUpdatePrompt", "Update this card in Passky?") : message("cardSavePrompt", "Save this card in Passky?"),
				detail: `${brandNames[found.brand as CardBrand] ?? brandNames.unknown} •••• ${found.lastFour}`,
				save: found.update ? message("loginReviewUpdate", "Review and update") : message("loginReview", "Review and save"),
				dismiss: message("ssoDismiss", "Not now"),
				never: message("ssoNever", "Never for this site"),
			});
			prompt = card.element;
			card.dismiss.addEventListener("click", () => {
				void send({ type: CARD_CLEAR });
				closePrompt();
			});
			card.never.addEventListener("click", async () => {
				card.never.disabled = true;
				if (await send({ type: SSO_IGNORE })) {
					void send({ type: CARD_CLEAR });
					return closePrompt();
				}
				card.never.disabled = false;
			});
			card.save.addEventListener("click", async () => {
				card.save.disabled = true;
				if (await send({ type: CARD_OFFER })) return closePrompt();
				card.save.disabled = false;
			});
			document.documentElement.append(prompt);
		} finally {
			busy = false;
		}
	};
	const look = () => {
		stopLooking();
		const until = Date.now() + LOOK_FOR;
		looking = setInterval(() => {
			if (Date.now() > until) return stopLooking();
			void offer().catch(() => undefined);
		}, LOOK_EVERY);
	};
	const capture = (source: Element) => {
		if (passkyVault() || !helpState()?.saveCards) return;
		const card = typedCard(new Date(), source);
		if (!card) return;
		const value = JSON.stringify(card);
		if (value === sent) return;
		sent = value;
		void send({ type: CARD_SUBMIT, card, from: document.referrer }).then((kept) => {
			if (kept === true) look();
			else sent = "";
		});
	};

	const onClick = (event: MouseEvent) => {
		const pressed = event
			.composedPath()
			.find(
				(target): target is HTMLElement =>
					target instanceof HTMLElement && target.matches("button, input[type=submit], input[type=button], input[type=image], [role=button]"),
			);
		if (!pressed) return;
		const text = `${pressed.textContent ?? ""} ${(pressed as HTMLInputElement).value ?? ""} ${pressed.getAttribute("aria-label") ?? ""} ${pressed.id} ${pressed.getAttribute("name") ?? ""}`;
		if (PAY.test(text)) capture(pressed);
	};
	const onSubmit = (event: Event) => {
		if (event.target instanceof HTMLFormElement) capture(event instanceof SubmitEvent && event.submitter instanceof Element ? event.submitter : event.target);
	};
	const onReady = () => {
		if (passkyVault()) return;
		// When a login offer is open, the card waits until that one is answered.
		first = setTimeout(() => {
			if (offerShown()) look();
			else void offer().catch(() => undefined);
		}, FIRST_LOOK);
	};

	document.addEventListener("submit", onSubmit, true);
	document.addEventListener("click", onClick, true);
	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", onReady, { once: true });
	else onReady();
	return () => {
		document.removeEventListener("submit", onSubmit, true);
		document.removeEventListener("click", onClick, true);
		document.removeEventListener("DOMContentLoaded", onReady);
		stopLooking();
		if (first) clearTimeout(first);
		closePrompt();
	};
}
