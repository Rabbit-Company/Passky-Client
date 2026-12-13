import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";

import { identityData, type IdentityData } from "../src/core/identities.ts";
import { identityFill } from "../src/core/identity-fill.ts";
import { fillIdentityFields } from "../src/platform/fill-identity.ts";

const visit = (url: string) => (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(url);
const originalRect = HTMLElement.prototype.getBoundingClientRect;

const ana: Partial<IdentityData> = {
	firstName: "Ana",
	lastName: "Novak",
	email: "ana@passky.org",
	phone: "+386 40 123 456",
	company: "Burrowgate",
	address1: "Slovenska cesta 12a",
	address2: "Floor 2",
	city: "Ljubljana",
	postalCode: "1000",
	country: "Slovenia",
	birthdate: "1990-06-03",
	taxNumber: "TAX-0000",
	nationalId: "NID-0000",
	passport: "PB1234567",
	license: "998877",
};
const fill = (changes: Partial<IdentityData> = {}) => fillIdentityFields(identityFill(identityData({ ...ana, ...changes })), "shop.example.com");
const page = (html: string) => void (document.body.innerHTML = html);
const field = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)!;
const values = (...ids: string[]) => ids.map((id) => field(id).value);
const found = (id?: string) => fillIdentityFields("find", "", id ? field(id) : undefined).map((element) => element.id);

beforeEach(() => {
	visit("https://shop.example.com/checkout");
	HTMLElement.prototype.getBoundingClientRect = function () {
		const size = this.dataset.size === "tiny" ? 1 : 30;
		const left = this.dataset.size === "away" ? -9999 : 0;
		return { width: size * 5, height: size, top: 0, left, right: left + size * 5, bottom: size, x: left, y: 0, toJSON: () => ({}) } as DOMRect;
	};
});

afterEach(() => {
	HTMLElement.prototype.getBoundingClientRect = originalRect;
	document.body.replaceChildren();
	document.documentElement.lang = "";
});

afterAll(() => visit("https://app.passky.test/"));

describe("filling an identity", () => {
	test("uses the standard fields, a country menu and a national phone number", async () => {
		page(`<form>
			<input id="mail" autocomplete="email"><input id="first" autocomplete="given-name"><input id="last" autocomplete="family-name">
			<input id="org" autocomplete="organization"><input id="one" autocomplete="address-line1"><input id="two" autocomplete="address-line2">
			<input id="zip" autocomplete="postal-code"><input id="city" autocomplete="address-level2">
			<select id="land" autocomplete="country"><option value="">Choose</option><option value="AT">Austria</option><option value="SI">Slovenia</option></select>
			<select id="dial" autocomplete="tel-country-code"><option value="43">+43</option><option value="386">+386</option></select>
			<input id="tel" type="tel" autocomplete="tel-national"><input id="born" type="date" autocomplete="bday">
		</form>`);

		expect(await fill()).toBe("filled");
		expect(values("mail", "first", "last", "org", "one", "two", "zip", "city", "land", "dial", "tel", "born")).toEqual([
			"ana@passky.org",
			"Ana",
			"Novak",
			"Burrowgate",
			"Slovenska cesta 12a",
			"Floor 2",
			"1000",
			"Ljubljana",
			"SI",
			"386",
			"40 123 456",
			"1990-06-03",
		]);
	});

	test("distinguishes a country code from a country name", async () => {
		page(`<form><input autocomplete="given-name"><input autocomplete="family-name"><input id="country" autocomplete="section-home country"></form>`);
		expect(await fill()).toBe("filled");
		expect(field("country").value).toBe("SI");

		page(`<form><input autocomplete="given-name"><input autocomplete="family-name"><input id="country" autocomplete="section-home country-name"></form>`);
		expect(await fill()).toBe("filled");
		expect(field("country").value).toBe("Slovenia");
	});

	test("leaves fields with an explicit different autocomplete type alone", async () => {
		page(`<form>
			<input autocomplete="given-name"><input autocomplete="family-name">
			<input id="wrong" name="firstName" autocomplete="nickname">
		</form>`);
		expect(await fill()).toBe("filled");
		expect(field("wrong").value).toBe("");
	});

	test("understands Slovenian and German labels, and splits off the house number where a page asks for it", async () => {
		document.documentElement.lang = "sl";
		page(`<form>
			<label for="a">Ime in priimek</label><input id="a"><label for="b">Ulica</label><input id="b"><label for="c">Hišna številka</label><input id="c">
			<label for="d">Poštna številka</label><input id="d"><label for="e">Kraj</label><input id="e"><label for="f">Država</label><input id="f">
			<label for="g">Telefonska številka</label><input id="g">
		</form>`);
		expect(await fill()).toBe("filled");
		expect(values("a", "b", "c", "d", "e", "f", "g")).toEqual(["Ana Novak", "Slovenska cesta", "12a", "1000", "Ljubljana", "Slovenija", "+386 40 123 456"]);

		page(`<form>
			<label for="a">Vorname</label><input id="a"><label for="b">Nachname</label><input id="b"><label for="c">Straße und Hausnummer</label><input id="c">
			<label for="d">PLZ</label><input id="d"><label for="e">Ort</label><input id="e">
			<label>Land<select id="f"><option>Österreich</option><option>Slowenien</option></select></label>
		</form>`);
		expect(await fill()).toBe("filled");
		expect(values("a", "b", "c", "d", "e", "f")).toEqual(["Ana", "Novak", "Slovenska cesta 12a", "1000", "Ljubljana", "Slowenien"]);
	});

	test("reads field names like those of shop software", async () => {
		page(`<form>
			<input id="a" name="checkout[shipping_address][first_name]"><input id="b" name="checkout[shipping_address][last_name]">
			<input id="c" name="checkout[shipping_address][address1]"><input id="d" name="checkout[shipping_address][address2]">
			<input id="e" name="checkout[shipping_address][zip]"><input id="f" name="checkout[shipping_address][city]">
			<select id="g" name="checkout[shipping_address][province]"><option value="NY">New York</option><option value="CA">California</option></select>
			<select id="h" name="checkout[shipping_address][country]"><option>United States Minor Outlying Islands</option><option>United States of America</option></select>
			<input id="i" name="checkout[coupon]">
		</form>`);
		expect(await fill({ state: "California", country: "US" })).toBe("filled");
		expect(values("a", "b", "c", "d", "e", "f", "g", "h", "i")).toEqual([
			"Ana",
			"Novak",
			"Slovenska cesta 12a",
			"Floor 2",
			"1000",
			"Ljubljana",
			"CA",
			"United States of America",
			"",
		]);
	});

	test("fills only the address the chosen field belongs to", async () => {
		const block = (name: string, hint = "") =>
			["name", "street-address", "postal-code", "address-level2"].map((kind, index) => `<input id="${name}${index}" autocomplete="${hint} ${kind}">`).join("");
		page(`<form>${block("s", "shipping")}${block("b", "billing")}</form>`);
		field("b1").dataset.passkyIdentity = "";
		expect(await fill()).toBe("filled");
		expect(values("s0", "s1", "s3", "b0", "b1", "b3")).toEqual(["", "", "", "Ana Novak", "Slovenska cesta 12a", "Ljubljana"]);
		expect(field("b1").dataset.passkyIdentity).toBeUndefined();

		page(`<form><input id="mail" type="email">${block("x")}${block("y")}</form>`);
		expect(found("y0")).toEqual(["y0", "y1", "y2", "y3", "mail"]);
		expect(found("x2")).toEqual(["mail", "x0", "x1", "x2", "x3"]);
	});

	test("keeps shipping and billing apart inside the same named section", async () => {
		const block = (name: string, address: string) =>
			["name", "street-address", "postal-code"]
				.map((kind, index) => `<input id="${name}${index}" autocomplete="section-checkout ${address} ${kind}">`)
				.join("");
		page(`<form>${block("s", "shipping")}${block("b", "billing")}</form>`);
		field("b1").dataset.passkyIdentity = "";
		expect(await fill()).toBe("filled");
		expect(values("s0", "s1", "b0", "b1")).toEqual(["", "", "Ana Novak", "Slovenska cesta 12a"]);
	});

	test("waits for a page that rebuilds the address when the country changes", async () => {
		const rest = `<input id="one" name="address1"><input id="city" name="city">`;
		page(
			`<form><input id="name" name="name"><select id="land" name="country"><option value="AT">Austria</option><option value="SI">Slovenia</option></select><div id="rest">${rest}</div></form>`,
		);
		field("land").addEventListener("change", () => setTimeout(() => (document.querySelector("#rest")!.innerHTML = rest), 100));
		expect(await fill()).toBe("filled");
		expect(values("name", "land", "one", "city")).toEqual(["Ana Novak", "SI", "Slovenska cesta 12a", "Ljubljana"]);
	});

	test("never fills document numbers or fields that can not be seen", async () => {
		page(`<form>
			<input id="name" name="name"><input id="street" name="address">
			<input id="id" name="tax number"><input id="pass" name="passport">
			<input id="hidden" name="city" style="display:none"><input id="clear" name="phone" style="opacity:0"><input id="tiny" name="email" data-size="tiny">
			<input id="away" name="zip" data-size="away">
		</form>`);
		expect(await fill()).toBe("filled");
		expect(values("name", "street", "id", "pass", "hidden", "clear", "tiny", "away")).toEqual(["Ana Novak", "Slovenska cesta 12a", "", "", "", "", "", ""]);
		expect(JSON.stringify(identityFill(identityData(ana)))).not.toMatch(/TAX-0000|NID-0000|PB1234567|998877/);
	});

	test("leaves sign-ins, newsletters, searches and cards alone", () => {
		for (const html of [
			`<form><input id="a" type="email" autocomplete="username"><input type="password"></form>`,
			`<form><input type="email" name="newsletter"></form>`,
			`<form><input name="city"><input name="country"></form>`,
			`<form><input name="name_on_card"><input name="card-number"><input name="expiry"></form>`,
		]) {
			page(html);
			expect(fillIdentityFields("check", "")).toBe("no-fields");
		}
		page(`<form><label for="n">Name *</label><input id="n" name="author"><input id="e" type="email"><textarea name="message"></textarea></form>`);
		expect(found("n")).toEqual(["n", "e"]);
	});

	test("stays on the website it was meant for and off insecure pages", async () => {
		page(`<form><input name="name"><input name="address"></form>`);
		visit("https://other.example.com/");
		expect(await fill()).toBe("wrong-page");
		visit("http://shop.example.com/");
		expect(await fill()).toBe("wrong-page");
		expect(fillIdentityFields("check", "")).toBe("no-fields");
	});
});
