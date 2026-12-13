import type { FillOutcome } from "./fill.ts";

export interface CardFill {
	cardholder: string;
	number: string;
	expMonth: string;
	expYear: string;
	cvv: string;
	/** Names for the card type, in lower case with only letters and digits. Empty when the brand is not known. */
	types: string[];
}

/** What the card fields of a page hold, as typed. Menus give the text they show and their value. */
export interface CardValues {
	cardholder: string;
	number: string;
	combined: string;
	month: string[];
	year: string[];
	cvv: string;
}

/**
 * Fills the card fields of a page. With `null` it only tells whether the page has them, and with "read" it gives what
 * they hold, or null. Runs inside the website, so it can not use anything outside this function.
 */
export function fillCardFields(card: "read", expectedHost: string, source?: Element): CardValues | null;
export function fillCardFields(card: CardFill | null, expectedHost: string): FillOutcome | "has-fields" | "no-card-fields";
export function fillCardFields(
	card: CardFill | "read" | null,
	expectedHost: string,
	source?: Element,
): CardValues | null | FillOutcome | "has-fields" | "no-card-fields" {
	const reading = card === "read";
	const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
	const host = location.hostname.toLowerCase().replace(/^www\./, "");
	if (location.protocol !== "https:" && !local) return reading ? null : "wrong-page";
	if (expectedHost && host !== expectedHost && !host.endsWith(`.${expectedHost}`)) return reading ? null : "wrong-page";

	const elements: (HTMLInputElement | HTMLSelectElement)[] = [];
	const collect = (root: Document | ShadowRoot) => {
		for (const element of root.querySelectorAll("*")) {
			if (element instanceof HTMLInputElement || element instanceof HTMLSelectElement) elements.push(element);
			if (element.shadowRoot) collect(element.shadowRoot);
		}
	};
	collect(document);

	const usable = (element: HTMLInputElement | HTMLSelectElement) => {
		if (
			element.disabled ||
			(element instanceof HTMLInputElement && (element.readOnly || ["hidden", "checkbox", "radio", "submit", "button"].includes(element.type)))
		)
			return false;
		// The style of a field already has what it inherits, and a visible one can be in a hidden box.
		if (["hidden", "collapse"].includes(getComputedStyle(element).visibility)) return false;
		const box = element.getBoundingClientRect();
		let { top, bottom } = box;
		let fixed = false;
		for (let current: Element | null = element; current;) {
			if (current.getAttribute("aria-hidden") === "true" || current.hasAttribute("inert")) return false;
			const style = getComputedStyle(current);
			if (style.display === "none" || Number.parseFloat(style.opacity) <= 0.01) return false;
			const scrolls = current !== element && current !== document.scrollingElement && /auto|scroll/.test(style.overflowY);
			if (!fixed && scrolls && current.scrollHeight > current.clientHeight) {
				// Scrolling this box can bring the field to where the box is.
				const frame = current.getBoundingClientRect();
				if (bottom - frame.top + current.scrollTop <= 0) return false;
				({ top, bottom } = frame);
			}
			if (style.position === "fixed") fixed = true;
			current = current.parentElement ?? (current.getRootNode() instanceof ShadowRoot ? (current.getRootNode() as ShadowRoot).host : null);
		}
		// Further down or up is fine when people can scroll there. Fields moved off the page are traps.
		const reachable = fixed ? Math.min(bottom, window.innerHeight) - Math.max(top, 0) >= 4 : bottom + window.scrollY > 0;
		return box.width >= 4 && box.height >= 4 && Math.min(box.right, window.innerWidth) - Math.max(box.left, 0) >= 4 && reachable;
	};
	/** In view right now. When there is a choice, such a field wins over one further down the page. */
	const onScreen = (element: HTMLInputElement | HTMLSelectElement) => {
		const box = element.getBoundingClientRect();
		return Math.min(box.bottom, window.innerHeight) - Math.max(box.top, 0) >= 4;
	};
	// Websites also write things like "nope" here, which say nothing about the field.
	const known = (role: string) =>
		/^(?:name|honorific-(?:prefix|suffix)|(?:given|additional|family)-name|nickname|organization(?:-title)?|username|(?:new|current)-password|one-time-code|street-address|address-(?:line[1-3]|level[1-4])|country(?:-name)?|postal-code|cc-[a-z-]+|transaction-(?:currency|amount)|language|bday(?:-(?:day|month|year))?|sex|url|photo|tel(?:-[a-z-]+)?|email|impp)$/.test(
			role,
		);

	const autocomplete = (element: HTMLInputElement | HTMLSelectElement) => (element.getAttribute("autocomplete") ?? "").toLowerCase().trim().split(/\s+/);
	const role = (element: HTMLInputElement | HTMLSelectElement) => {
		const tokens = autocomplete(element);
		return tokens.at(-1) === "webauthn" ? (tokens.at(-2) ?? "webauthn") : (tokens.at(-1) ?? "");
	};
	const section = (element: HTMLInputElement | HTMLSelectElement) => {
		const tokens = autocomplete(element);
		const named = tokens[0]?.startsWith("section-") ? tokens[0] : "";
		const address = tokens.find((token) => token === "shipping" || token === "billing") ?? "";
		return `${named} ${address}`;
	};
	const untyped = (element: HTMLInputElement | HTMLSelectElement) => !known(role(element));
	const words = (element: HTMLInputElement | HTMLSelectElement) =>
		`${element.name} ${element.id} ${element.getAttribute("placeholder") ?? ""} ${element.getAttribute("aria-label") ?? ""} ${element.getAttribute("data-testid") ?? ""}`.toLowerCase();

	const candidates = elements.filter(usable);
	const find = (pool: typeof candidates, token: string, pattern: RegExp, exclude?: RegExp) =>
		pool.find((element) => role(element) === token) ??
		pool.find((element) => untyped(element) && pattern.test(words(element)) && !(exclude && exclude.test(words(element))));

	const numberPattern = /card.?num|cc.?num|cardnumber|credit.?card|card.?no\b|kartennummer|numero.?de.?tarjeta/;
	const numberExclude = /cvc|cvv|csc|security|exp|name|holder|type|brand/;
	const isNumber = (element: HTMLInputElement | HTMLSelectElement) =>
		role(element) === "cc-number" || (untyped(element) && numberPattern.test(words(element)) && !numberExclude.test(words(element)));
	const parent = (element: Element) =>
		element.parentElement ?? (element.getRootNode() instanceof ShadowRoot ? (element.getRootNode() as ShadowRoot).host : null);
	const inside = (element: Element, region: Element) => {
		for (let current: Element | null = element; current; current = parent(current)) if (current === region) return true;
		return false;
	};
	const form =
		reading && source
			? source instanceof HTMLFormElement
				? source
				: source instanceof HTMLButtonElement || source instanceof HTMLInputElement
					? source.form
					: source.closest("form")
			: null;
	let region: Element | null = null;
	let numberPool = form ? candidates.filter((element) => element.form === form) : candidates;
	if (reading && source && form) {
		const numbers = numberPool.filter(isNumber);
		if (numbers.length > 1) {
			for (let current: Element | null = source; current && current !== form; current = parent(current)) {
				const nearby = numbers.filter((element) => inside(element, current));
				if (nearby.length === 1) {
					region = current;
					numberPool = numberPool.filter((element) => inside(element, current));
					break;
				}
			}
			if (!region) return null;
		}
	}
	if (reading && source && !form) {
		for (let current: Element | null = source; current; current = parent(current)) {
			const nearby = candidates.filter((element) => inside(element, current) && isNumber(element));
			if (!nearby.length) continue;
			if (nearby.length !== 1) return null;
			region = current;
			numberPool = candidates.filter((element) => inside(element, current));
			break;
		}
		if (!region) return null;
	}
	const number =
		(reading ? undefined : find(numberPool.filter(onScreen), "cc-number", numberPattern, numberExclude)) ??
		find(numberPool, "cc-number", numberPattern, numberExclude);
	if (card === null) return number ? "has-fields" : "no-card-fields";
	if (!number) return reading ? null : "no-fields";

	const scoped = candidates.filter((element) => element.form === number.form && section(element) === section(number) && (!region || inside(element, region)));
	const menus = scoped.filter((element) => element instanceof HTMLSelectElement);
	const type =
		menus.find((menu) => role(menu) === "cc-type") ??
		menus.find((menu) => untyped(menu) && /(card|\bcc).?(type|brand)|kartentyp|kartenart|type.?de.?carte|tipo.?de.?tarjeta/.test(words(menu)));
	const namePattern = /card.?holder|holder.?name|name.?on.?card|cc.?name|nameoncard/;
	const name = find(scoped, "cc-name", namePattern) ?? scoped.find((element) => role(element) === "name" && namePattern.test(words(element)));
	const givenName = scoped.find((element) => role(element) === "cc-given-name");
	const additionalName = scoped.find((element) => role(element) === "cc-additional-name");
	const familyName = scoped.find((element) => role(element) === "cc-family-name");
	const combined = find(scoped, "cc-exp", /mm\s*\/\s*yy|exp(iry|iration)?.?date|valid.?thru/, /month|year/);
	const month = find(scoped, "cc-exp-month", /exp.*(month|mm)|card.?month|cc.?month|\bmm\b|ablaufmonat/);
	const year = find(scoped, "cc-exp-year", /exp.*(year|yy)|card.?year|cc.?year|\byy(yy)?\b|ablaufjahr/);
	const security = find(scoped, "cc-csc", /cvc|cvv|csc|security.?code|card.?code|cvn|verification/);

	if (card === "read") {
		const shown = (element: HTMLInputElement | HTMLSelectElement | undefined) =>
			!element ? [] : element instanceof HTMLSelectElement ? [element.selectedOptions[0]?.text ?? "", element.value] : [element.value];
		return {
			cardholder:
				name?.value.trim() ||
				[givenName, additionalName, familyName]
					.map((element) => element?.value.trim())
					.filter(Boolean)
					.join(" "),
			number: number.value,
			combined: combined?.value ?? "",
			month: shown(month),
			year: shown(year),
			cvv: security?.value ?? "",
		};
	}

	const set = (element: HTMLInputElement | HTMLSelectElement | undefined, value: string, choices: string[] = [value]) => {
		if (!element || !value) return;
		if (element instanceof HTMLSelectElement) {
			const wanted = choices.map((choice) => choice.toLowerCase());
			const option = [...element.options].find(
				(candidate) => wanted.includes(candidate.value.toLowerCase()) || wanted.includes(candidate.text.trim().toLowerCase()),
			);
			if (!option) return;
			element.value = option.value;
		} else {
			const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
			element.focus();
			if (setter) setter.call(element, value);
			else element.value = value;
		}
		element.dispatchEvent(new Event("input", { bubbles: true }));
		element.dispatchEvent(new Event("change", { bubbles: true }));
		if (element instanceof HTMLInputElement) element.blur();
	};

	const monthPadded = card.expMonth.padStart(2, "0");
	const shortYear = card.expYear.slice(-2);
	const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
	const brand = type && [...type.options].find((option) => card.types.includes(plain(option.text)) || card.types.includes(plain(option.value)));
	set(name, card.cardholder);
	const cardholderParts = card.cardholder.trim().split(/\s+/).filter(Boolean);
	set(givenName, cardholderParts[0] ?? "");
	set(additionalName, cardholderParts.slice(1, -1).join(" "));
	set(familyName, cardholderParts.length > 1 ? cardholderParts.at(-1)! : "");
	if (brand) set(type, brand.value);
	set(number, card.number);
	if (combined && card.expMonth && card.expYear) {
		const longYear = /yyyy|jjjj|aaaa/.test(words(combined)) || (combined instanceof HTMLInputElement && combined.maxLength === 7);
		set(
			combined,
			combined instanceof HTMLInputElement && combined.type === "month"
				? `${card.expYear}-${monthPadded}`
				: `${monthPadded}/${longYear ? card.expYear : shortYear}`,
		);
	} else {
		set(month, monthPadded, [monthPadded, String(Number(card.expMonth))]);
		set(year, card.expYear, [card.expYear, shortYear]);
	}
	set(security, card.cvv);

	return "filled";
}
