import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";

import { fillSignup } from "../src/platform/fill-signup.ts";

const visit = (url: string) => (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(url);
const originalRect = HTMLElement.prototype.getBoundingClientRect;
const value = (selector: string) => document.querySelector<HTMLInputElement>(selector)!.value;

beforeEach(() => {
	visit("https://shop.example.com/register");
	HTMLElement.prototype.getBoundingClientRect = function () {
		const position = this.closest("[data-offscreen]")?.getAttribute("data-offscreen");
		const left = position === "left" ? -10_000 : position === "right" ? 10_000 : 0;
		const top = position === "below" ? 10_000 : 0;
		return { width: 200, height: 30, top, left, right: left + 200, bottom: top + 30, x: left, y: top, toJSON: () => ({}) } as DOMRect;
	};
});

afterEach(() => {
	HTMLElement.prototype.getBoundingClientRect = originalRect;
	document.body.replaceChildren();
});

afterAll(() => visit("https://app.passky.test/"));

describe("filling a sign-up form", () => {
	test("fills the password and its confirmation in the marked form only", () => {
		document.body.innerHTML = `
			<form action="/login"><input id="login-email" type="email"><input id="login" type="password" autocomplete="current-password"></form>
			<form action="/users"><input id="email" type="email"><input id="one" type="password" autocomplete="new-password" data-passky-create=""><input id="two" type="password"></form>`;
		const changed: string[] = [];
		document.addEventListener("change", (event) => changed.push((event.target as HTMLElement).id), { once: false });

		expect(fillSignup("alice@example.com", "Secret-1", "shop.example.com")).toBe("filled");
		expect([value("#email"), value("#one"), value("#two"), value("#login"), value("#login-email")]).toEqual([
			"alice@example.com",
			"Secret-1",
			"Secret-1",
			"",
			"",
		]);
		expect(changed).toEqual(["email", "one", "two"]);
		expect(document.querySelector("[data-passky-create]")).toBeNull();
	});

	test("puts an email and a username where they belong", () => {
		const form = `<form><input id="user" name="username"><input id="email" type="email"><input id="first" name="first_name"><input type="password" autocomplete="new-password"></form>`;
		document.body.innerHTML = form;
		fillSignup("alice@example.com", "Secret-1", "shop.example.com");
		expect([value("#user"), value("#email"), value("#first")]).toEqual(["", "alice@example.com", ""]);

		document.body.innerHTML = form;
		fillSignup("alice", "Secret-1", "shop.example.com");
		expect([value("#user"), value("#email"), value("#first")]).toEqual(["alice", "", ""]);

		document.body.innerHTML = form;
		fillSignup("alice", "Secret-1", "shop.example.com", "alice@example.com");
		expect([value("#user"), value("#email"), value("#first")]).toEqual(["alice", "alice@example.com", ""]);
	});

	test("keeps new account fields in their autocomplete group", () => {
		document.body.innerHTML = `<form>
			<input id="wrong-email" autocomplete="section-register billing email">
			<input id="email" autocomplete="section-register shipping email">
			<input id="wrong-user" name="username" autocomplete="section-register billing username">
			<input id="user" autocomplete="section-register shipping username">
			<input id="password" type="password" autocomplete="section-register shipping new-password" data-passky-create="">
			<input id="confirm" type="password" autocomplete="section-register shipping new-password">
			<input id="wrong-password" type="password" autocomplete="section-register billing new-password">
		</form>`;
		expect(fillSignup("alice", "Secret-1", "shop.example.com", "alice@example.com")).toBe("filled");
		expect(["#wrong-email", "#email", "#wrong-user", "#user", "#password", "#confirm", "#wrong-password"].map(value)).toEqual([
			"",
			"alice@example.com",
			"",
			"alice",
			"Secret-1",
			"Secret-1",
			"",
		]);
	});

	test("skips new account fields inside transparent containers", () => {
		document.body.innerHTML = `
			<form>
				<div style="opacity: 0"><input id="decoy-email" type="email"><input id="decoy-pass" type="password" autocomplete="new-password"></div>
				<input id="email" type="email"><input id="password" type="password" autocomplete="new-password"><input id="confirm" type="password" autocomplete="new-password">
			</form>`;

		expect(fillSignup("alice", "Secret-1", "shop.example.com", "alice@example.com")).toBe("filled");
		expect([value("#decoy-email"), value("#decoy-pass"), value("#email"), value("#password"), value("#confirm")]).toEqual([
			"",
			"",
			"alice@example.com",
			"Secret-1",
			"Secret-1",
		]);
	});

	test("skips new account fields moved off the page", () => {
		document.body.innerHTML = `
			<form data-offscreen="left" action="/register"><input id="decoy-email" type="email"><input id="decoy-pass" type="password" autocomplete="new-password"></form>
			<form data-offscreen="right" action="/register"><input id="right-email" type="email"><input id="right-pass" type="password" autocomplete="new-password"></form>
			<form data-offscreen="below" action="/register"><input id="below-email" type="email"><input id="below-pass" type="password" autocomplete="new-password"></form>
			<form action="/register"><input id="email" type="email"><input id="password" type="password" autocomplete="new-password"></form>`;

		expect(fillSignup("alice", "Secret-1", "shop.example.com", "alice@example.com")).toBe("filled");
		expect(["#decoy-email", "#decoy-pass", "#right-email", "#right-pass", "#below-email", "#below-pass"].map(value)).toEqual(["", "", "", "", "", ""]);
		expect([value("#email"), value("#password")]).toEqual(["alice@example.com", "Secret-1"]);
	});

	test("leaves other websites and sign-in forms alone", () => {
		document.body.innerHTML = `<form><input type="email"><input id="one" type="password" autocomplete="new-password"></form>`;
		expect(fillSignup("alice", "Secret-1", "example.net")).toBe("wrong-page");
		document.body.innerHTML = `<form action="/login"><input type="email"><input id="one" type="password"></form>`;
		expect(fillSignup("alice", "Secret-1", "shop.example.com")).toBe("no-fields");
		expect(value("#one")).toBe("");
	});
});
