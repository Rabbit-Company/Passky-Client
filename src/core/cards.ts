export interface CardData {
	cardholder: string;
	number: string;
	expMonth: string;
	expYear: string;
	cvv: string;
	pin: string;
}

export type CardBrand = "visa" | "mastercard" | "amex" | "discover" | "diners" | "jcb" | "unionpay" | "maestro" | "unknown";

export const brandNames: Record<CardBrand, string> = {
	visa: "Visa",
	mastercard: "Mastercard",
	amex: "American Express",
	discover: "Discover",
	diners: "Diners Club",
	jcb: "JCB",
	unionpay: "UnionPay",
	maestro: "Maestro",
	unknown: "Card",
};

const brandPatterns: [CardBrand, RegExp][] = [
	["amex", /^3[47]/],
	["diners", /^3(0[0-5]|[68])/],
	["jcb", /^35(2[89]|[3-8])/],
	["visa", /^4/],
	["mastercard", /^(5[1-5]|2(2[2-9][1-9]|2[3-9]|[3-6]|7[01]|720))/],
	["discover", /^(6011|65|64[4-9])/],
	["unionpay", /^62/],
	["maestro", /^(5[06-9]|6)/],
];

export function cardDigits(number: string): string {
	return number.replace(/[\s-]/g, "");
}

export function cardBrand(number: string): CardBrand {
	const digits = cardDigits(number);
	return brandPatterns.find(([, pattern]) => pattern.test(digits))?.[0] ?? "unknown";
}

/** How checkout forms write the brand in a card type menu, in lower case with only letters and digits. */
const brandSpellings: Record<CardBrand, string[]> = {
	visa: ["visa", "visacard"],
	mastercard: ["mastercard", "master", "mc"],
	amex: ["americanexpress", "amex"],
	discover: ["discover", "discovercard"],
	diners: ["dinersclub", "diners", "dinersclubinternational"],
	jcb: ["jcb"],
	unionpay: ["unionpay", "chinaunionpay", "cup"],
	maestro: ["maestro"],
	unknown: [],
};

export function cardTypeNames(number: string): string[] {
	return brandSpellings[cardBrand(number)];
}

export function luhnValid(number: string): boolean {
	const digits = cardDigits(number);
	if (!/^\d{12,19}$/.test(digits)) return false;

	let sum = 0;
	for (let index = 0; index < digits.length; index += 1) {
		let digit = Number(digits[digits.length - 1 - index]);
		if (index % 2 === 1) {
			digit *= 2;
			if (digit > 9) digit -= 9;
		}
		sum += digit;
	}
	return sum % 10 === 0;
}

export function lastFour(number: string): string {
	return cardDigits(number).slice(-4);
}

export function formatCardNumber(number: string): string {
	const digits = cardDigits(number);
	const groups = cardBrand(digits) === "amex" ? [4, 6, 5] : [4, 4, 4, 4, 3];
	const parts: string[] = [];
	let offset = 0;
	for (const size of groups) {
		if (offset >= digits.length) break;
		parts.push(digits.slice(offset, offset + size));
		offset += size;
	}
	if (offset < digits.length) parts.push(digits.slice(offset));
	return parts.join(" ");
}

export function normalizeYear(year: string): string {
	const digits = year.replace(/\D/g, "");
	return digits.length === 2 ? `20${digits}` : digits;
}

export function normalizeMonth(month: string): string {
	const value = Number.parseInt(month.replace(/\D/g, ""), 10);
	return value >= 1 && value <= 12 ? String(value).padStart(2, "0") : "";
}

export function expiryLabel(card: Pick<CardData, "expMonth" | "expYear">): string {
	const month = normalizeMonth(card.expMonth);
	const year = normalizeYear(card.expYear);
	return month && year.length === 4 ? `${month}/${year.slice(2)}` : "";
}

export function cardExpired(card: Pick<CardData, "expMonth" | "expYear">, now = new Date()): boolean {
	const month = Number(normalizeMonth(card.expMonth));
	const year = Number(normalizeYear(card.expYear));
	if (!month || !year) return false;
	return year < now.getFullYear() || (year === now.getFullYear() && month < now.getMonth() + 1);
}

export function readCard(data: string): CardData {
	let value: Record<string, unknown> = {};
	try {
		const parsed: unknown = JSON.parse(data);
		if (parsed && typeof parsed === "object") value = parsed as Record<string, unknown>;
	} catch {}
	const text = (field: keyof CardData) => (typeof value[field] === "string" ? (value[field] as string) : "");
	return {
		cardholder: text("cardholder"),
		number: text("number"),
		expMonth: text("expMonth"),
		expYear: text("expYear"),
		cvv: text("cvv"),
		pin: text("pin"),
	};
}

export function cardData(card: CardData): string {
	return JSON.stringify({
		cardholder: card.cardholder.trim(),
		number: cardDigits(card.number),
		expMonth: normalizeMonth(card.expMonth),
		expYear: normalizeYear(card.expYear),
		cvv: card.cvv.trim(),
		pin: card.pin.trim(),
	});
}

export function readNote(data: string): string {
	try {
		const parsed: unknown = JSON.parse(data);
		return parsed && typeof parsed === "object" && typeof (parsed as { text?: unknown }).text === "string" ? (parsed as { text: string }).text : "";
	} catch {
		return "";
	}
}

export function noteData(text: string): string {
	return JSON.stringify({ text });
}
