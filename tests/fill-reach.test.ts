import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";

import { identityFill } from "../src/core/identity-fill.ts";
import { identityData } from "../src/core/identities.ts";
import { fillCardFields } from "../src/platform/fill-card.ts";
import { fillIdentityFields } from "../src/platform/fill-identity.ts";
import { fillSignup } from "../src/platform/fill-signup.ts";
import { fillSshPublicKey } from "../src/platform/fill-ssh.ts";
import { fillCredentials } from "../src/platform/fill.ts";

const visit = (url: string) => (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(url);
const originalRect = HTMLElement.prototype.getBoundingClientRect;
const host = "shop.example.com";
const card = { cardholder: "Ana Novak", number: "4242424242424242", expMonth: "03", expYear: "2031", cvv: "123", types: [] };
const ana = identityFill(identityData({ firstName: "Ana", lastName: "Novak", address1: "Cesta 1", postalCode: "1000" }));

beforeEach(() => {
	visit(`https://${host}/`);
	// data-y puts an element at that height of the page, and data-x moves it sideways.
	HTMLElement.prototype.getBoundingClientRect = function () {
		const top = Number(this.closest<HTMLElement>("[data-y]")?.dataset.y ?? 0) - window.scrollY;
		const left = Number(this.closest<HTMLElement>("[data-x]")?.dataset.x ?? 0);
		const height = Number(this.dataset.height ?? 30);
		return { width: 200, height, top, left, right: left + 200, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
	};
});

afterEach(() => {
	HTMLElement.prototype.getBoundingClientRect = originalRect;
	window.scrollTo(0, 0);
	document.body.replaceChildren();
});

afterAll(() => visit("https://app.passky.test/"));

/** Each way to fill, with the last field of its form wrapped in the given element. */
const ways: [string, string, string, () => unknown][] = [
	[
		"logins",
		`<input autocomplete="username">`,
		`<input id="last" type="password" autocomplete="current-password">`,
		() => fillCredentials("ana", "Secret-1", host),
	],
	["cards", `<input autocomplete="cc-number">`, `<input id="last" autocomplete="cc-csc">`, () => fillCardFields(card, host)],
	[
		"sign-ups",
		`<input type="password" autocomplete="new-password">`,
		`<input id="last" type="password" autocomplete="new-password">`,
		() => fillSignup("ana", "Secret-1", host),
	],
	[
		"identities",
		`<input autocomplete="given-name"><input autocomplete="family-name">`,
		`<input id="last" autocomplete="postal-code">`,
		() => fillIdentityFields(ana, host),
	],
	["SSH keys", "", `<textarea id="last" aria-label="SSH public key"></textarea>`, () => fillSshPublicKey("ssh-ed25519 AAAA", host)],
];

describe.each(ways)("filling %s", (_name, first, last, fill) => {
	const filled = async (attributes: string, prepare?: (box: HTMLElement) => void) => {
		document.body.innerHTML = `<form>${first}<div id="box" ${attributes}>${last}</div></form>`;
		prepare?.(document.querySelector<HTMLElement>("#box")!);
		await fill();
		return document.querySelector<HTMLInputElement>("#last")!.value !== "";
	};
	const scrollable = (at: number) => (box: HTMLElement) => {
		Object.defineProperties(box, { scrollHeight: { value: 2000 }, clientHeight: { value: 300 }, scrollTop: { value: at } });
	};

	test("reaches what people can scroll to", async () => {
		expect(await filled('data-y="3000"')).toBe(true);
		window.scrollTo(0, 800);
		expect(await filled('data-y="100"')).toBe(true);
		window.scrollTo(0, 0);
		// Scrolled out of view inside a box of its own.
		const inBox = `<div data-y="-400">${last}</div>`;
		document.body.innerHTML = `<form>${first}<div id="box" style="overflow-y: auto" data-y="50" data-height="300">${inBox}</div></form>`;
		scrollable(600)(document.querySelector("#box")!);
		await fill();
		expect(document.querySelector<HTMLInputElement>("#last")!.value).not.toBe("");
	});

	test("leaves out what nobody can get to see", async () => {
		expect(await filled('data-y="-3000"')).toBe(false);
		expect(await filled('data-x="-9000"')).toBe(false);
		expect(await filled('data-y="3000" style="position: fixed"')).toBe(false);
		expect(await filled('style="opacity: 0"')).toBe(false);
		expect(await filled('style="visibility: hidden"')).toBe(false);
		expect(await filled('style="display: none"')).toBe(false);
	});

	test("fills a visible form in a hidden box", async () => {
		document.body.innerHTML = `<div style="visibility: hidden"><form style="visibility: visible">${first}${last}</form></div>`;
		await fill();
		expect(document.querySelector<HTMLInputElement>("#last")!.value).not.toBe("");
	});

	test("prefers the form in view over one further down", async () => {
		const low = last.replace('id="last"', 'id="low"');
		document.body.innerHTML = `<form data-y="3000">${first}${low}</form><form>${first}${last}</form>`;
		await fill();
		expect(document.querySelector<HTMLInputElement>("#last")!.value).not.toBe("");
		expect(document.querySelector<HTMLInputElement>("#low")!.value).toBe("");
	});
});

describe("autocomplete values that websites make up", () => {
	const values = () => [...document.querySelectorAll<HTMLInputElement>("input")].map((input) => input.value);

	test("do not stop the names of card fields from being used", () => {
		document.body.innerHTML = `<form><input name="cardholder-name" autocomplete="name"><input name="cardnumber" autocomplete="nope"><input name="cvv" autocomplete="false"></form>`;
		expect(fillCardFields(card, host)).toBe("filled");
		expect(values()).toEqual(["Ana Novak", "4242424242424242", "123"]);
	});

	test("do not put card details into other fields", () => {
		document.body.innerHTML = `<form><input autocomplete="cc-number"><input name="security-code" autocomplete="one-time-code"><input name="full-name" autocomplete="name"></form>`;
		expect(fillCardFields(card, host)).toBe("filled");
		expect(values()).toEqual(["4242424242424242", "", ""]);
	});

	test("do not stop logins, sign-ups and identities", async () => {
		document.body.innerHTML = `<form><input name="login" autocomplete="nope"><input type="password" autocomplete="false"></form>`;
		expect(fillCredentials("ana", "Secret-1", host)).toBe("filled");
		expect(values()).toEqual(["ana", "Secret-1"]);
		document.body.innerHTML = `<form><input name="username" autocomplete="nope"><input type="password" autocomplete="nope"><input type="password" autocomplete="nope"></form>`;
		expect(fillSignup("ana", "Secret-1", host)).toBe("filled");
		expect(values()).toEqual(["ana", "Secret-1", "Secret-1"]);
		document.body.innerHTML = `<form><input name="firstname" autocomplete="nope"><input name="lastname" autocomplete="nope"></form>`;
		expect(await fillIdentityFields(ana, host)).toBe("filled");
		expect(values()).toEqual(["Ana", "Novak"]);
	});
});

test("a sign-in with a phone number gets its username, but an address field does not", () => {
	const login = (role: string, name = "login") => {
		document.body.innerHTML = `<form><input name="${name}" autocomplete="${role}"><input type="password"></form>`;
		fillCredentials("+38640123456", "Secret-1", host);
		return document.querySelector("input")!.value;
	};
	for (const role of ["tel", "tel-national", "name", "username", "email"]) expect(login(role)).toBe("+38640123456");
	for (const role of ["cc-number", "street-address", "one-time-code", "postal-code"]) expect(login(role)).toBe("");
});

test("a newsletter in view does not take the username of a sign-in further down", () => {
	document.body.innerHTML = `<input type="email" name="email" id="news"><div data-y="3000"><input autocomplete="username" id="user"><input type="password"></div>`;
	expect(fillCredentials("ana", "Secret-1", host)).toBe("filled");
	expect(document.querySelector<HTMLInputElement>("#user")!.value).toBe("ana");
	expect(document.querySelector<HTMLInputElement>("#news")!.value).toBe("");
});
