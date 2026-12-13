import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";

import { cardTypeNames } from "../src/core/cards.ts";
import { fillCardFields } from "../src/platform/fill-card.ts";

const visit = (url: string) => (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(url);
const originalRect = HTMLElement.prototype.getBoundingClientRect;
const card = {
	cardholder: "Ana Novak",
	number: "4242424242424242",
	expMonth: "03",
	expYear: "2027",
	cvv: "123",
	types: cardTypeNames("4242424242424242"),
};

function page(html: string): void {
	document.body.innerHTML = html;
}

const value = (selector: string) => document.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!.value;

beforeEach(() => {
	visit("https://shop.example.com/checkout");
	HTMLElement.prototype.getBoundingClientRect = function () {
		const position = this.closest("[data-offscreen]")?.getAttribute("data-offscreen");
		const left = position === "left" ? -10_000 : position === "right" ? 10_000 : 0;
		const top = position === "below" ? 10_000 : 0;
		return {
			width: this.dataset.size === "tiny" ? 1 : 200,
			height: this.dataset.size === "tiny" ? 1 : 30,
			top,
			left,
			right: left + 200,
			bottom: top + 30,
			x: left,
			y: top,
			toJSON: () => ({}),
		} as DOMRect;
	};
});

afterEach(() => {
	HTMLElement.prototype.getBoundingClientRect = originalRect;
	document.body.replaceChildren();
});

afterAll(() => visit("https://app.passky.test/"));

describe("filling a card", () => {
	test("uses the standard card fields, including month and year menus", () => {
		page(`
			<input autocomplete="cc-name" id="a">
			<input autocomplete="cc-number" id="b">
			<select autocomplete="cc-exp-month" id="c"><option value="">Month</option><option value="1">January</option><option value="3">March</option></select>
			<select autocomplete="cc-exp-year" id="d"><option value="">Year</option><option value="26">2026</option><option value="27">2027</option></select>
			<input autocomplete="cc-csc" id="e">
		`);
		const changes: string[] = [];
		document.querySelector("#b")!.addEventListener("change", () => changes.push("number"));

		expect(fillCardFields(card, "example.com")).toBe("filled");
		expect([value("#a"), value("#b"), value("#c"), value("#d"), value("#e")]).toEqual(["Ana Novak", "4242424242424242", "3", "27", "123"]);
		expect(changes).toEqual(["number"]);
	});

	test("fills split cardholder names from a saved full name", () => {
		page(`<form>
			<input id="number" autocomplete="cc-number">
			<input id="given" autocomplete="section-card cc-given-name">
			<input id="other-given" autocomplete="given-name">
			<input id="middle" autocomplete="section-card cc-additional-name">
			<input id="family" autocomplete="section-card cc-family-name">
		</form>`);
		expect(fillCardFields({ ...card, cardholder: "Ana Marija Novak" }, "example.com")).toBe("filled");
		expect([value("#given"), value("#middle"), value("#family"), value("#other-given")]).toEqual(["", "", "", ""]);

		page(`<form>
			<input id="number" autocomplete="section-card cc-number">
			<input id="given" autocomplete="section-card cc-given-name">
			<input id="middle" autocomplete="section-card cc-additional-name">
			<input id="family" autocomplete="section-card cc-family-name">
			<input id="other-given" autocomplete="section-other cc-given-name">
		</form>`);
		expect(fillCardFields({ ...card, cardholder: "Ana Marija Novak" }, "example.com")).toBe("filled");
		expect([value("#given"), value("#middle"), value("#family"), value("#other-given")]).toEqual(["Ana", "Marija", "Novak", ""]);
	});

	test("writes a single expiry field as MM/YY", () => {
		page(`<input name="cardnumber"><input name="exp-date" placeholder="MM / YY"><input name="cvc">`);

		expect(fillCardFields(card, "example.com")).toBe("filled");
		expect([value("[name=cardnumber]"), value("[name=exp-date]"), value("[name=cvc]")]).toEqual(["4242424242424242", "03/27", "123"]);
	});

	test("uses the month input format for a standard cc-exp field", () => {
		page(`<form><input id="number" autocomplete="cc-number"><input id="expiry" type="month" autocomplete="cc-exp"></form>`);
		expect(fillCardFields(card, "example.com")).toBe("filled");
		expect(value("#expiry")).toBe("2027-03");
	});

	test("keeps standard card sections apart within one form", () => {
		page(`<form>
			<input id="first-number" autocomplete="section-first cc-number">
			<input id="first-cvv" autocomplete="section-first cc-csc">
			<input id="second-cvv" autocomplete="section-second cc-csc">
			<input id="other" name="card_number" autocomplete="username">
		</form>`);
		expect(fillCardFields(card, "example.com")).toBe("filled");
		expect([value("#first-number"), value("#first-cvv"), value("#second-cvv"), value("#other")]).toEqual(["4242424242424242", "123", "", ""]);
	});

	test("keeps shipping and billing card fields apart inside one section", () => {
		page(`<form>
			<input id="number" autocomplete="section-checkout shipping cc-number">
			<input id="shipping-cvv" autocomplete="section-checkout shipping cc-csc">
			<input id="billing-cvv" autocomplete="section-checkout billing cc-csc">
		</form>`);
		expect(fillCardFields(card, "example.com")).toBe("filled");
		expect([value("#number"), value("#shipping-cvv"), value("#billing-cvv")]).toEqual(["4242424242424242", "123", ""]);
	});

	test("finds fields by their names and ignores hidden ones", () => {
		page(`
			<input name="card_number" data-size="tiny">
			<input id="ccNumber" placeholder="Card number">
			<input name="cardholder_name">
			<input name="expMonth"><input name="expYear"><input name="securityCode">
		`);

		expect(fillCardFields(card, "example.com")).toBe("filled");
		expect([
			value("[name=card_number]"),
			value("#ccNumber"),
			value("[name=cardholder_name]"),
			value("[name=expMonth]"),
			value("[name=expYear]"),
			value("[name=securityCode]"),
		]).toEqual(["", "4242424242424242", "Ana Novak", "03", "2027", "123"]);
	});

	test("skips card fields inside transparent containers", () => {
		page(`
			<form>
				<div style="opacity: 0"><input id="decoy-number" autocomplete="cc-number"><input id="decoy-cvv" autocomplete="cc-csc"></div>
				<input id="number" autocomplete="cc-number"><input id="cvv" autocomplete="cc-csc">
			</form>`);

		expect(fillCardFields(card, "example.com")).toBe("filled");
		expect([value("#decoy-number"), value("#decoy-cvv"), value("#number"), value("#cvv")]).toEqual(["", "", "4242424242424242", "123"]);
	});

	test("skips card fields moved off the page", () => {
		page(`
			<form data-offscreen="left"><input id="decoy-number" autocomplete="cc-number"><input id="decoy-cvv" autocomplete="cc-csc"></form>
			<form data-offscreen="right"><input id="right-number" autocomplete="cc-number"><input id="right-cvv" autocomplete="cc-csc"></form>
			<form data-offscreen="below"><input id="below-number" autocomplete="cc-number"><input id="below-cvv" autocomplete="cc-csc"></form>
			<form><input id="number" autocomplete="cc-number"><input id="cvv" autocomplete="cc-csc"></form>`);

		expect(fillCardFields(card, "example.com")).toBe("filled");
		expect(["#decoy-number", "#decoy-cvv", "#right-number", "#right-cvv", "#below-number", "#below-cvv"].map(value)).toEqual(["", "", "", "", "", ""]);
		expect([value("#number"), value("#cvv")]).toEqual(["4242424242424242", "123"]);
	});

	test("keeps card details in the number field's form", () => {
		page(`
			<form id="checkout"><input id="number" autocomplete="cc-number"><input id="name" autocomplete="cc-name"><input id="cvv" autocomplete="cc-csc"></form>
			<form id="other"><input id="other-name" autocomplete="cc-name"><input id="other-cvv" autocomplete="cc-csc"></form>`);

		expect(fillCardFields(card, "example.com")).toBe("filled");
		expect([value("#number"), value("#name"), value("#cvv"), value("#other-name"), value("#other-cvv")]).toEqual([
			"4242424242424242",
			"Ana Novak",
			"123",
			"",
			"",
		]);

		page(`<form id="checkout"><input id="number" autocomplete="cc-number"></form><form id="other"><input id="other-cvv" autocomplete="cc-csc"></form>`);
		expect(fillCardFields(card, "example.com")).toBe("filled");
		expect(value("#other-cvv")).toBe("");
	});

	test.each([
		["4242424242424242", "visa"],
		["5555555555554444", "mc"],
		["378282246310005", "amex"],
		["6011111111111117", "discover"],
		["3530111333300000", ""],
		["9999999999999995", ""],
	])("chooses the card type for %s, or leaves the menu alone", (number, expected) => {
		page(`
			<select id="cc-type" name="cc-type" autocomplete="cc-type">
				<option value="">Choose...</option><option value="visa">Visa</option><option value="mc">Master Card</option>
				<option value="amex">American Express</option><option value="discover">Discover</option>
			</select>
			<input id="cc-number" autocomplete="cc-number">
		`);
		let changed = 0;
		document.querySelector("#cc-type")!.addEventListener("change", () => (changed += 1));

		expect(fillCardFields({ ...card, number, types: cardTypeNames(number) }, "example.com")).toBe("filled");
		expect([value("#cc-type"), value("#cc-number"), changed]).toEqual([expected, number, expected ? 1 : 0]);
	});

	test("finds a card type menu by its name and does not take it for the number", () => {
		page(`
			<select name="credit_card_type"><option value="0">-</option><option value="1">MASTERCARD</option><option value="2">VISA</option></select>
			<input name="credit_card_number">
		`);
		expect(fillCardFields(card, "example.com")).toBe("filled");
		expect([value("[name=credit_card_type]"), value("[name=credit_card_number]")]).toEqual(["2", "4242424242424242"]);

		page(`<select name="card_type"><option value="c">Credit</option><option value="d">Debit</option></select><input name="card_number">`);
		expect(fillCardFields(card, "example.com")).toBe("filled");
		expect([value("[name=card_type]"), value("[name=card_number]")]).toEqual(["c", "4242424242424242"]);
	});

	test("refuses other sites and pages without https", () => {
		page(`<input autocomplete="cc-number">`);
		expect(fillCardFields(card, "example.net")).toBe("wrong-page");

		visit("http://shop.example.com/checkout");
		page(`<input autocomplete="cc-number">`);
		expect(fillCardFields(card, "example.com")).toBe("wrong-page");
		expect(value("input")).toBe("");
	});

	test("reports pages without card fields and can just look for them", () => {
		page(`<input name="email"><input type="password">`);
		expect(fillCardFields(card, "example.com")).toBe("no-fields");
		expect(fillCardFields(null, "")).toBe("no-card-fields");

		page(`<input autocomplete="cc-number">`);
		expect(fillCardFields(null, "")).toBe("has-fields");
		expect(value("input")).toBe("");
	});
});
