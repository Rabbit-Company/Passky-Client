import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";

import { fillCardFields } from "../src/platform/fill-card.ts";

const visit = (url: string) =>
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL(url);
const originalRect = HTMLElement.prototype.getBoundingClientRect;
const card = {
  cardholder: "Ana Novak",
  number: "4242424242424242",
  expMonth: "03",
  expYear: "2027",
  cvv: "123",
};

function page(html: string): void {
  document.body.innerHTML = html;
}

const value = (selector: string) =>
  document.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!.value;

beforeEach(() => {
  visit("https://shop.example.com/checkout");
  HTMLElement.prototype.getBoundingClientRect = function () {
    return {
      width: this.dataset.size === "tiny" ? 1 : 200,
      height: this.dataset.size === "tiny" ? 1 : 30,
      top: 0,
      left: 0,
      right: 200,
      bottom: 30,
      x: 0,
      y: 0,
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
    document
      .querySelector("#b")!
      .addEventListener("change", () => changes.push("number"));

    expect(fillCardFields(card, "example.com")).toBe("filled");
    expect([
      value("#a"),
      value("#b"),
      value("#c"),
      value("#d"),
      value("#e"),
    ]).toEqual(["Ana Novak", "4242424242424242", "3", "27", "123"]);
    expect(changes).toEqual(["number"]);
  });

  test("writes a single expiry field as MM/YY", () => {
    page(
      `<input name="cardnumber"><input name="exp-date" placeholder="MM / YY"><input name="cvc">`,
    );

    expect(fillCardFields(card, "example.com")).toBe("filled");
    expect([
      value("[name=cardnumber]"),
      value("[name=exp-date]"),
      value("[name=cvc]"),
    ]).toEqual(["4242424242424242", "03/27", "123"]);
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

  test("refuses other sites and pages without https", () => {
    page(`<input autocomplete="cc-number">`);
    expect(fillCardFields(card, "other.com")).toBe("wrong-page");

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
