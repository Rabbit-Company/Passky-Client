import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";

import { matchesPage, readPage } from "../src/core/site-match.ts";
import { emptyEntry } from "@rabbit-company/passky-api";

import { fillCredentials, type FillOutcome } from "../src/platform/fill.ts";
import { fillEntry } from "../src/ui/views/autofill.ts";

const visit = (url: string) => (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(url);
const originalRect = HTMLElement.prototype.getBoundingClientRect;

beforeEach(() => {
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

describe("matching pages", () => {
	test("reads only web pages and knows which are secure", () => {
		expect(readPage("https://www.BurrowGate.org/login?next=/")).toMatchObject({
			host: "burrowgate.org",
			secure: true,
		});
		expect(readPage("http://example.com/")).toMatchObject({
			host: "example.com",
			secure: false,
		});
		expect(readPage("http://localhost:3000/")).toMatchObject({
			host: "localhost",
			secure: true,
		});
		for (const url of ["chrome://extensions", "about:blank", "file:///etc/passwd", "javascript:alert(1)", "moz-extension://abc/index.html", "not a url"])
			expect(readPage(url)).toBeNull();
	});

	test("match the saved site and its subdomains only", () => {
		const page = (url: string) => readPage(url)!;

		expect(matchesPage("burrowgate.org", page("https://burrowgate.org/login"))).toBe(true);
		expect(matchesPage("https://www.burrowgate.org/", page("https://burrowgate.org/login"))).toBe(true);
		expect(matchesPage("passky.org", page("https://vault.passky.org/"))).toBe(true);
		expect(matchesPage("vault.passky.org", page("https://vault.passky.org/"))).toBe(true);

		expect(matchesPage("vault.passky.org", page("https://mail.rabbit-company.com/"))).toBe(false);
		expect(matchesPage("burrowgate.org", page("https://burrowgate.org.evil.example/"))).toBe(false);
		expect(matchesPage("burrowgate.org", page("https://evilburrowgate.org/"))).toBe(false);
		expect(matchesPage("com", page("https://burrowgate.org/"))).toBe(false);
		expect(matchesPage("github.io", page("https://alice.github.io/"))).toBe(false);
		expect(matchesPage("co.uk", page("https://example.co.uk/"))).toBe(false);
		expect(matchesPage("0.0.1", page("https://127.0.0.1/"))).toBe(false);
		expect(matchesPage("My bank", page("https://rabbitpay.net/"))).toBe(false);
	});

	test("match a login for localhost on sites running on this computer, and nowhere else", () => {
		const page = (url: string) => readPage(url)!;

		expect(matchesPage("localhost", page("http://localhost:3000/login"))).toBe(true);
		expect(matchesPage("http://localhost:8080", page("http://localhost:3000/"))).toBe(true);

		// Like a public suffix, localhost holds separate sites, such as app.localhost and api.localhost.
		expect(matchesPage("localhost", page("http://app.localhost:5173/"))).toBe(false);
		expect(matchesPage("localhost", page("https://localhost.burrowgate.org/"))).toBe(false);
		expect(matchesPage("localhost", page("https://burrowgate.org/localhost"))).toBe(false);
		expect(matchesPage("localhost", page("http://127.0.0.1:3000/"))).toBe(false);
	});
});

describe("filling a page", () => {
	const page = (html: string) => {
		document.body.innerHTML = html;
		return {
			value: (selector: string) => document.querySelector<HTMLInputElement>(selector)!.value,
		};
	};

	test("fills the username and password of a login form and tells frameworks", () => {
		visit("https://accounts.example.com/login");
		const form = page(
			`<form><input name="q" placeholder="Search"><input id="user" autocomplete="username"><input id="pass" type="password" autocomplete="current-password"></form>`,
		);
		const events: string[] = [];
		document.querySelector("#pass")!.addEventListener("input", () => events.push("input"));
		document.querySelector("#pass")!.addEventListener("change", () => events.push("change"));

		expect(fillCredentials("alice", "s3cret", "accounts.example.com")).toBe("filled");
		expect(form.value("#user")).toBe("alice");
		expect(form.value("#pass")).toBe("s3cret");
		expect(form.value("[name=q]")).toBe("");
		expect(events).toEqual(["input", "change"]);
	});

	test("reads grouped autocomplete tokens and leaves other standard fields alone", () => {
		visit("https://accounts.example.com/login");
		const form = page(`<form>
			<input id="card" autocomplete="cc-number" name="account_number">
			<input id="user" autocomplete="section-login username webauthn">
			<input id="pass" type="password" autocomplete="section-login current-password">
			<input id="code" autocomplete="section-login one-time-code">
		</form>`);

		expect(fillCredentials("alice", "s3cret", "accounts.example.com", "123456")).toBe("filled-code");
		expect(["#card", "#user", "#pass", "#code"].map(form.value)).toEqual(["", "alice", "s3cret", "123456"]);
	});

	test("uses the original one-time-code hint while browser autocomplete is suppressed", () => {
		visit("https://accounts.example.com/login");
		const form = page(`<input id="code" autocomplete="off" data-passky-autocomplete="section-login one-time-code">`);
		expect(fillCredentials("", "", "accounts.example.com", "123456")).toBe("filled-code");
		expect(form.value("#code")).toBe("123456");
	});

	test("puts the email only into a field that asks for one", () => {
		visit("https://example.com/");
		const filled = (field: string) => {
			const form = page(`<form><input id="field" ${field}><input type="password" id="password"></form>`);
			fillCredentials("alice", "s3cret", "example.com", "", "alice@example.com");
			return form.value("#field");
		};
		for (const field of [
			'type="email"',
			'type="email" autocomplete="username"',
			'name="user[email]"',
			'name="login" autocomplete="email"',
			'placeholder="E-mail"',
		])
			expect(filled(field)).toBe("alice@example.com");
		for (const field of ['name="username"', 'name="login"', 'name="login" placeholder="Username or email"', 'autocomplete="username"'])
			expect(filled(field)).toBe("alice");
	});

	test("prefers the login password over new or repeated ones", () => {
		visit("https://example.com/");
		const form = page(
			`<form><input type="email" id="email"><input type="password" id="new" autocomplete="new-password"><input type="password" id="current" autocomplete="current-password"><input type="password" id="confirm" name="confirm_password"></form>`,
		);

		fillCredentials("alice@example.com", "s3cret", "example.com");
		expect(form.value("#current")).toBe("s3cret");
		expect(form.value("#new")).toBe("");
		expect(form.value("#confirm")).toBe("");
		expect(form.value("#email")).toBe("alice@example.com");
	});

	test("fills the Expand Testing login despite its new-password hint", () => {
		visit("https://practice.expandtesting.com/login");
		const form = page(
			`<form name="login" id="login" action="/authenticate"><input type="text" name="username" id="username" autocomplete="OFF"><input type="password" name="password" id="password" autocomplete="new-password"></form>`,
		);

		expect(fillCredentials("practice", "SuperSecretPassword!", "practice.expandtesting.com")).toBe("filled");
		expect(form.value("#username")).toBe("practice");
		expect(form.value("#password")).toBe("SuperSecretPassword!");
		const password = document.querySelector<HTMLInputElement>("#password")!;
		password.value = "";
		password.dataset.passkyAutocomplete = "new-password";
		password.autocomplete = "off";
		expect(fillCredentials("practice", "SuperSecretPassword!", "practice.expandtesting.com")).toBe("filled");
		expect(password.value).toBe("SuperSecretPassword!");
	});

	test("keeps new-password fields in registration forms empty", () => {
		visit("https://example.com/register");
		const form = page(`<form action="/register"><input name="username"><input type="password" name="password" autocomplete="new-password"></form>`);

		expect(fillCredentials("alice", "s3cret", "example.com")).toBe("filled");
		expect(form.value('[name="password"]')).toBe("");
	});

	test("skips hidden, tiny and disabled decoy fields", () => {
		visit("https://example.com/");
		const form = page(
			`<form><input id="trap" name="username" style="display:none"><input id="tiny" name="login" data-size="tiny"><input id="off" name="user" disabled><input id="real" name="email"><input id="ghost" type="password" style="opacity:0"><input id="pass" type="password"></form>`,
		);

		fillCredentials("alice", "s3cret", "example.com");
		expect([form.value("#trap"), form.value("#tiny"), form.value("#off"), form.value("#ghost")]).toEqual(["", "", "", ""]);
		expect(form.value("#real")).toBe("alice");
		expect(form.value("#pass")).toBe("s3cret");
	});

	test("skips fields inside transparent or hidden containers", () => {
		visit("https://example.com/");
		const form = page(`
			<form>
				<div style="opacity: 0"><input id="decoy-user" autocomplete="username"><input id="decoy-pass" type="password" autocomplete="current-password"></div>
				<div aria-hidden="true"><input id="aria-user" autocomplete="username"><input id="aria-pass" type="password" autocomplete="current-password"></div>
				<input id="user" autocomplete="username"><input id="pass" type="password" autocomplete="current-password">
			</form>`);

		expect(fillCredentials("alice", "s3cret", "example.com")).toBe("filled");
		expect([form.value("#decoy-user"), form.value("#decoy-pass"), form.value("#aria-user"), form.value("#aria-pass")]).toEqual(["", "", "", ""]);
		expect([form.value("#user"), form.value("#pass")]).toEqual(["alice", "s3cret"]);
	});

	test("skips login fields moved off the page", () => {
		visit("https://example.com/");
		const form = page(`
			<form data-offscreen="left"><input id="decoy-user" autocomplete="username"><input id="decoy-pass" type="password" autocomplete="current-password"></form>
			<form data-offscreen="right"><input id="right-user" autocomplete="username"><input id="right-pass" type="password" autocomplete="current-password"></form>
			<form data-offscreen="below"><input id="below-user" autocomplete="username"><input id="below-pass" type="password" autocomplete="current-password"></form>
			<form><input id="user" autocomplete="username"><input id="pass" type="password" autocomplete="current-password"></form>`);

		expect(fillCredentials("alice", "s3cret", "example.com")).toBe("filled");
		expect(["#decoy-user", "#decoy-pass", "#right-user", "#right-pass", "#below-user", "#below-pass"].map(form.value)).toEqual(["", "", "", "", "", ""]);
		expect([form.value("#user"), form.value("#pass")]).toEqual(["alice", "s3cret"]);
	});

	test("never fills fields that come after the password", () => {
		visit("https://example.com/");
		const form = page(`<form><input id="pass" type="password"><input id="after" name="username"></form>`);

		fillCredentials("alice", "s3cret", "example.com");
		expect(form.value("#pass")).toBe("s3cret");
		expect(form.value("#after")).toBe("");
	});

	test("fills the first step of two step logins", () => {
		visit("https://example.com/");
		const form = page(`<form><input id="user" type="email" autocomplete="username"></form>`);

		expect(fillCredentials("alice@example.com", "s3cret", "example.com")).toBe("filled");
		expect(form.value("#user")).toBe("alice@example.com");
		expect(fillCredentials("", "s3cret", "example.com")).toBe("no-fields");
	});

	test("reaches fields inside open shadow roots", () => {
		visit("https://example.com/");
		const host = document.createElement("login-box");
		document.body.append(host);
		const shadow = host.attachShadow({ mode: "open" });
		shadow.innerHTML = `<input id="user" name="username"><input id="pass" type="password">`;

		expect(fillCredentials("alice", "s3cret", "example.com")).toBe("filled");
		expect(shadow.querySelector<HTMLInputElement>("#pass")!.value).toBe("s3cret");
	});

	test("refuses other sites and insecure pages", () => {
		page(`<form><input name="username"><input type="password" id="pass"></form>`);

		for (const url of ["https://example.com.evil.test/", "https://notexample.com/", "http://example.com/"]) {
			visit(url);
			expect(fillCredentials("alice", "s3cret", "example.com")).toBe("wrong-page");
			expect(document.querySelector<HTMLInputElement>("#pass")!.value).toBe("");
		}

		visit("http://localhost:3000/");
		expect(fillCredentials("alice", "s3cret", "localhost")).toBe("filled");
	});

	test("refuses a sibling host after a tab changes pages", () => {
		page(`<form><input name="username"><input type="password" id="pass"></form>`);
		visit("https://other.example.com/");
		expect(fillCredentials("alice", "s3cret", "login.example.com")).toBe("wrong-page");
		expect(document.querySelector<HTMLInputElement>("#pass")!.value).toBe("");
	});

	test("fills the authenticator code on the same page", () => {
		visit("https://example.com/");
		const form = page(
			`<form><input id="user" name="username"><input id="pass" type="password"><input id="code" autocomplete="one-time-code" inputmode="numeric" maxlength="6"></form>`,
		);

		expect(fillCredentials("alice", "s3cret", "example.com", "123456")).toBe("filled-code");
		expect([form.value("#user"), form.value("#pass"), form.value("#code")]).toEqual(["alice", "s3cret", "123456"]);
	});

	test("keeps a login code in the login form and autocomplete section", () => {
		visit("https://example.com/");
		const form = page(`<form>
			<input id="user" autocomplete="section-login username">
			<input id="pass" type="password" autocomplete="section-login current-password">
			<input id="wrong-section" autocomplete="section-other one-time-code">
		</form>
		<form><input id="wrong-form" autocomplete="one-time-code"></form>`);
		expect(fillCredentials("alice", "s3cret", "example.com", "123456")).toBe("filled");
		expect(["#user", "#pass", "#wrong-section", "#wrong-form"].map(form.value)).toEqual(["alice", "s3cret", "", ""]);
	});

	test("keeps login fields in their autocomplete group", () => {
		visit("https://example.com/");
		const form = page(`<form>
			<input id="wrong-user" autocomplete="section-checkout billing username">
			<input id="user" autocomplete="section-checkout shipping username">
			<input id="pass" type="password" autocomplete="section-checkout shipping current-password">
			<input id="wrong-code" autocomplete="section-checkout billing one-time-code">
			<input id="code" autocomplete="section-checkout shipping one-time-code">
		</form>`);
		expect(fillCredentials("alice", "s3cret", "example.com", "123456")).toBe("filled-code");
		expect(["#wrong-user", "#user", "#pass", "#wrong-code", "#code"].map(form.value)).toEqual(["", "alice", "s3cret", "", "123456"]);
	});

	test("fills the authenticator code on its own page", () => {
		visit("https://example.com/");
		const form = page(`<form><input id="code" name="totp" placeholder="6 digit code"></form>`);

		expect(fillCredentials("", "s3cret", "example.com")).toBe("no-fields");
		expect(form.value("#code")).toBe("");
		expect(fillCredentials("alice", "s3cret", "example.com", "654321")).toBe("filled-code");
		expect(form.value("#code")).toBe("654321");
	});

	test("fills authenticator codes split into one box per digit", () => {
		visit("https://example.com/");
		document.body.innerHTML = `<form><div class="digits">${Array.from({ length: 6 }, (_, index) => `<input id="d${index}" maxlength="1" inputmode="numeric">`).join("")}</div></form>`;

		expect(fillCredentials("", "", "example.com", "908172")).toBe("filled-code");
		expect(Array.from({ length: 6 }, (_, index) => document.querySelector<HTMLInputElement>(`#d${index}`)!.value).join("")).toBe("908172");
	});

	test("keeps the authenticator code out of other fields", () => {
		visit("https://example.com/");
		const form = page(
			`<form><input id="search" name="q" placeholder="Search"><input id="phone" name="phone_code" maxlength="6"><input id="user" name="username"><input id="pass" type="password"></form>`,
		);

		expect(fillCredentials("alice", "s3cret", "example.com", "123456")).toBe("filled");
		expect([form.value("#search"), form.value("#phone"), form.value("#user"), form.value("#pass")]).toEqual(["", "", "alice", "s3cret"]);
	});

	test("leaves code fields alone for entries without an authenticator key", () => {
		visit("https://example.com/");
		const form = page(`<form><input id="user" name="username"><input id="pass" type="password"><input id="code" autocomplete="one-time-code"></form>`);

		fillCredentials("alice", "s3cret", "example.com");
		expect(form.value("#code")).toBe("");
	});

	test("reports pages without a login form", () => {
		visit("https://example.com/");
		page(`<form><input name="q" placeholder="Search"></form>`);

		expect(fillCredentials("alice", "s3cret", "example.com")).toBe("no-fields");
	});

	test("works on its own without anything from its module", () => {
		const source = fillCredentials.toString();
		const isolated = new Function(`return (${source})`)() as typeof fillCredentials;
		visit("https://example.com/");
		page(`<form><input name="username" id="user"><input type="password" id="pass"></form>`);

		expect(isolated("alice", "s3cret", "example.com")).toBe("filled");
	});
});

describe("filling from the popup", () => {
	const entry = {
		...emptyEntry({
			website: "uptime-monitor.org",
			username: "tanuki",
			password: "Secret-3",
			otp: "JBSWY3DPEHPK3PXP",
		}),
		id: 1,
	};
	const current = (outcome: FillOutcome) => ({
		page: readPage("https://uptime-monitor.org/users/sign_in")!,
		tab: { url: "https://uptime-monitor.org/users/sign_in", fill: async () => outcome },
	});

	test("binds a subdomain fill to the open page", async () => {
		const hosts: string[] = [];
		const url = "https://accounts.uptime-monitor.org/users/sign_in";
		await fillEntry(
			{
				page: readPage(url)!,
				tab: {
					url,
					fill: async (_username, _password, host) => {
						hosts.push(host);
						return "filled";
					},
				},
			},
			{ ...entry, otp: "" },
			() => undefined,
		);
		expect(hosts).toEqual(["accounts.uptime-monitor.org"]);
	});

	test("copies the code only when the page had no field for it", async () => {
		const copied: string[] = [];
		let closed = 0;

		await fillEntry(
			current("filled-code"),
			entry,
			() => void (closed += 1),
			async (code) => void copied.push(code),
		);
		expect(copied).toEqual([]);
		expect(closed).toBe(1);

		await fillEntry(
			current("filled"),
			entry,
			() => void (closed += 1),
			async (code) => void copied.push(code),
		);
		expect(copied).toHaveLength(1);
		expect(copied[0]).toMatch(/^\d{6}$/);
		expect(closed).toBe(2);

		await fillEntry(
			current("filled"),
			{ ...entry, otp: "" },
			() => void (closed += 1),
			async (code) => void copied.push(code),
		);
		expect(copied).toHaveLength(1);
	});
});
