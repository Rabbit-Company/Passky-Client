import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { cardData, readCard } from "../src/core/cards.ts";
import { register } from "../src/core/connect.ts";
import { KdfPins } from "../src/core/kdf-pins.ts";
import { lockedSnapshot } from "../src/core/snapshot-lock.ts";
import { setBrowserHelp } from "../src/extension/browser-help.ts";
import { CARD_CLEAR, CARD_OFFER, CARD_RETURN, CARD_SUBMIT, installCardAssistant, typedCard } from "../src/extension/card-assistant.ts";
import { cardBroker, readCardOffer } from "../src/extension/card-broker.ts";
import { clearLoginSecrets } from "../src/extension/login-broker.ts";
import { SSO_IGNORED_KEY } from "../src/extension/sso-capture.ts";
import { SESSION_KEY } from "../src/platform/extension-api.ts";
import { memoryStore } from "../src/platform/storage.ts";
import { fakeExtension } from "./support/extension.ts";
import { serverMissing, startServer } from "./support/server.ts";

const visit = (url: string) => (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(url);
const originalRect = HTMLElement.prototype.getBoundingClientRect;
const now = new Date("2026-12-12T12:00:00Z");
const card = { cardholder: "Ana Novak", number: "4242424242424242", expMonth: "03", expYear: "2031", cvv: "123" };
const fields = (extra = "") =>
	`<input autocomplete="cc-name" value="Ana Novak"><input autocomplete="cc-number" value="4242 4242 4242 4242"><input autocomplete="cc-exp" value="03 / 31"><input autocomplete="cc-csc" value="123">${extra}`;

beforeEach(() => {
	visit("https://shop.example.com/checkout");
	HTMLElement.prototype.getBoundingClientRect = () =>
		({ width: 200, height: 30, top: 0, left: 0, right: 200, bottom: 30, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
});

afterEach(() => {
	HTMLElement.prototype.getBoundingClientRect = originalRect;
	window.scrollTo(0, 0);
	document.body.replaceChildren();
});

afterAll(() => visit("https://app.passky.test/"));

describe("reading a card from a checkout", () => {
	test("reads the clicked card section when one form contains two cards", () => {
		document.body.innerHTML = `
			<form>
				<section><input autocomplete="cc-number" value="4242424242424242"><input autocomplete="cc-exp" value="03/31"></section>
				<section><input autocomplete="cc-number" value="5555555555554444"><input autocomplete="cc-exp" value="04/32"><button id="pay">Pay</button></section>
			</form>`;
		expect(typedCard(now, document.querySelector("#pay")!)).toMatchObject({ number: "5555555555554444", expMonth: "04", expYear: "2032" });
		expect(typedCard(now, document.querySelector("form")!)).toBeNull();
	});

	test("reads a cardholder name from standard split fields", () => {
		document.body.innerHTML = `<form>
			<input autocomplete="section-card cc-number" value="4242424242424242">
			<input autocomplete="section-card cc-given-name" value="Ana">
			<input autocomplete="section-card cc-additional-name" value="Marija">
			<input autocomplete="section-card cc-family-name" value="Novak">
			<input autocomplete="section-card cc-exp" value="03/31">
			<input autocomplete="section-other cc-family-name" value="Other">
		</form>`;
		expect(typedCard(now)).toEqual({ ...card, cardholder: "Ana Marija Novak", cvv: "" });
	});

	test("reads a card that scrolled above the payment button", () => {
		document.body.innerHTML = `<form>${fields()}<button id="pay">Pay</button></form>`;
		window.scrollTo(0, 500);
		HTMLElement.prototype.getBoundingClientRect = function () {
			const top = this.tagName === "INPUT" ? -200 : 20;
			return { width: 200, height: 30, top, left: 0, right: 200, bottom: top + 30, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
		};
		expect(typedCard(now, document.querySelector("#pay")!)).toEqual(card);
	});

	test("understands one date field and separate ones", () => {
		const read = (date: string) => {
			document.body.innerHTML = `<form><input autocomplete="cc-number" value="4242-4242-4242-4242">${date}</form>`;
			const found = typedCard(now);
			return found && `${found.expMonth}/${found.expYear}`;
		};
		for (const value of ["03/31", "3 / 2031", "0331", "2031-03", "03-31"]) expect(read(`<input autocomplete="cc-exp" value="${value}">`)).toBe("03/2031");
		expect(read(`<input autocomplete="cc-exp-month" value="3"><input autocomplete="cc-exp-year" value="31">`)).toBe("03/2031");
		expect(
			read(
				`<select autocomplete="cc-exp-month"><option value="m3" selected>03 - March</option></select><select autocomplete="cc-exp-year"><option value="31" selected>2031</option></select>`,
			),
		).toBe("03/2031");
		expect(read(`<input autocomplete="cc-exp" value="">`)).toBeNull();
		expect(read(`<input autocomplete="cc-exp" value="11/26">`)).toBeNull();
	});

	test("takes only real card numbers from card fields", () => {
		document.body.innerHTML = `<form>${fields()}</form>`;
		expect(typedCard(now)).toEqual(card);
		document.querySelector<HTMLInputElement>("[autocomplete=cc-number]")!.value = "4242 4242 4242 4241";
		expect(typedCard(now)).toBeNull();
		document.body.innerHTML = `<form><input name="order" value="4242424242424242"><input name="date" value="03/31"></form>`;
		expect(typedCard(now)).toBeNull();
	});

	test("reads the card in the submitted form", () => {
		document.body.innerHTML = `
			<form id="first">${fields()}</form>
			<form id="second"><input autocomplete="cc-number" value="5555555555554444"><input autocomplete="cc-exp" value="04/32"><input autocomplete="cc-csc" value="456"></form>
			<form id="other"><button>Pay</button></form>`;
		expect(typedCard(now, document.querySelector("#second")!)).toEqual({
			cardholder: "",
			number: "5555555555554444",
			expMonth: "04",
			expYear: "2032",
			cvv: "456",
		});
		expect(typedCard(now, document.querySelector("#other")!)).toBeNull();
	});

	test("uses the nearest card group when payment controls have no form", () => {
		document.body.innerHTML = `
			<section>${fields("<button id=first-pay>Pay</button>")}</section>
			<section><input autocomplete="cc-number" value="5555555555554444"><input autocomplete="cc-exp" value="04/32"><button id="second-pay">Pay</button></section>
			<button id="outside">Pay</button>`;
		expect(typedCard(now, document.querySelector("#second-pay")!)).toMatchObject({ number: "5555555555554444", expMonth: "04", expYear: "2032" });
		expect(typedCard(now, document.querySelector("#outside")!)).toBeNull();
	});
});

describe("offering a card on the page", () => {
	test("sends it when paying and asks once the payment form is gone", async () => {
		const fake = fakeExtension();
		const sent: { type?: string; card?: unknown }[] = [];
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			sent.push(message as { type?: string });
			respond((message as { type?: string }).type === CARD_RETURN ? { brand: "visa", lastFour: "4242" } : true);
		});
		const roots: ShadowRoot[] = [];
		const attachShadow = Element.prototype.attachShadow;
		Element.prototype.attachShadow = function (init) {
			const root = attachShadow.call(this, init);
			roots.push(root);
			return root;
		};
		document.body.innerHTML = `<div id="pay">${fields(`<button type="button" id="back">Back</button><button type="button" id="go">Pay 20 €</button>`)}</div>`;
		const stop = installCardAssistant(fake.api);
		await Bun.sleep(5);
		try {
			document.querySelector<HTMLElement>("#back")!.click();
			expect(sent).toEqual([]);
			document.querySelector<HTMLElement>("#go")!.click();
			document.querySelector<HTMLElement>("#go")!.click();
			expect(sent).toEqual([{ type: CARD_SUBMIT, card, from: "" }] as object[]);

			await Bun.sleep(1_200);
			expect(roots).toHaveLength(0);
			document.querySelector("#pay")!.remove();
			await Bun.sleep(1_200);
			const offer = roots[0]!;
			expect(offer.textContent).toContain("Save this card in Passky?");
			expect(offer.textContent).toContain("Visa •••• 4242");
			offer.querySelector<HTMLButtonElement>(".primary")!.click();
			await Bun.sleep(5);
			expect(sent.at(-1)).toEqual({ type: CARD_OFFER });
			expect(offer.host.isConnected).toBe(false);
		} finally {
			Element.prototype.attachShadow = attachShadow;
			stop();
		}
	});

	test("waits while the payment form is still there but out of view", async () => {
		const fake = fakeExtension();
		const sent: unknown[] = [];
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => (sent.push((message as { type?: string }).type), respond(true)));
		document.body.innerHTML = `<div>${fields(`<button type="button" id="go">Pay</button>`)}</div>`;
		// Scrolled up, above the button that was just pressed.
		window.scrollTo(0, 800);
		HTMLElement.prototype.getBoundingClientRect = () =>
			({ width: 200, height: 30, top: -500, left: 0, right: 200, bottom: -470, x: 0, y: -500, toJSON: () => ({}) }) as DOMRect;
		const stop = installCardAssistant(fake.api);
		await Bun.sleep(5);
		try {
			document.querySelector<HTMLElement>("#go")!.click();
			await Bun.sleep(1_200);
			expect(sent).toEqual([CARD_SUBMIT]);
			document.body.replaceChildren();
			await Bun.sleep(1_200);
			expect(sent).toContain(CARD_RETURN);
		} finally {
			stop();
		}
	});

	test("captures the card beside the clicked payment button", async () => {
		const fake = fakeExtension();
		const sent: unknown[] = [];
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			sent.push(message);
			respond(true);
		});
		document.body.innerHTML = `
			<form id="first">${fields()}</form>
			<form id="second"><input autocomplete="cc-number" value="5555555555554444"><input autocomplete="cc-exp" value="04/32"><button id="pay" type="button">Pay</button></form>
			<form id="other"><button id="unrelated" type="button">Pay</button></form>`;
		const stop = installCardAssistant(fake.api);
		await Bun.sleep(5);
		try {
			document.querySelector<HTMLElement>("#unrelated")!.click();
			expect(sent).toEqual([]);
			document.querySelector<HTMLElement>("#pay")!.click();
			expect(sent).toEqual([{ type: CARD_SUBMIT, card: { cardholder: "", number: "5555555555554444", expMonth: "04", expYear: "2032", cvv: "" }, from: "" }]);
			document.querySelector("#first")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
			expect(sent.at(-1)).toEqual({ type: CARD_SUBMIT, card, from: "" });
		} finally {
			stop();
		}
	});

	test("captures the clicked card section within one form", async () => {
		const fake = fakeExtension();
		const sent: unknown[] = [];
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => {
			sent.push(message);
			respond(true);
		});
		document.body.innerHTML = `
			<form>
				<section><input autocomplete="cc-number" value="4242424242424242"><input autocomplete="cc-exp" value="03/31"></section>
				<section><input autocomplete="cc-number" value="5555555555554444"><input autocomplete="cc-exp" value="04/32"><button id="pay" type="button">Pay</button></section>
			</form>`;
		const stop = installCardAssistant(fake.api);
		await Bun.sleep(5);
		try {
			document.querySelector<HTMLButtonElement>("#pay")!.click();
			expect(sent).toEqual([{ type: CARD_SUBMIT, card: { cardholder: "", number: "5555555555554444", expMonth: "04", expYear: "2032", cvv: "" }, from: "" }]);
		} finally {
			stop();
		}
	});

	test("reads no card while saving cards is off", async () => {
		const fake = fakeExtension();
		const sent: unknown[] = [];
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => (sent.push(message), respond(true)));
		await setBrowserHelp(fake.api, "saveCards", false);
		document.body.innerHTML = `<form>${fields()}</form>`;
		const number = document.querySelector("[autocomplete=cc-number]")!;
		let read = 0;
		Object.defineProperty(number, "value", { get: () => ((read += 1), "4242 4242 4242 4242") });
		const submit = () => document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		const stop = installCardAssistant(fake.api);
		try {
			await Bun.sleep(5);
			submit();
			expect(sent).toEqual([]);
			expect(read).toBe(0);
			await setBrowserHelp(fake.api, "saveCards", true);
			await Bun.sleep(5);
			submit();
			expect(sent).toHaveLength(1);
		} finally {
			stop();
		}
	});

	test("leaves the card form of the web vault alone", async () => {
		const fake = fakeExtension();
		const sent: unknown[] = [];
		fake.api.runtime.onMessage.addListener((message, _sender, respond) => (sent.push(message), respond(null)));
		document.head.insertAdjacentHTML("beforeend", `<meta name="passky-vault" content="true">`);
		document.body.innerHTML = `<form>${fields()}</form>`;
		const stop = installCardAssistant(fake.api);
		await Bun.sleep(5);
		try {
			document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
			expect(sent).toEqual([]);
		} finally {
			stop();
			document.querySelector("meta[name=passky-vault]")!.remove();
		}
	});
});

describe.skipIf(serverMissing)("saving a card from a website", () => {
	let server: Awaited<ReturnType<typeof startServer>>;
	let counter = 0;
	beforeAll(async () => void (server = await startServer()));
	afterAll(() => server.stop());

	const start = async () => {
		counter += 1;
		const name = `carduser${counter}`;
		const account = await register(
			server.url,
			name,
			`${name}@example.com`,
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);
		const fake = fakeExtension();
		fake.session.set(SESSION_KEY, { snapshot: account.snapshot(), lockAt: Date.now() + 60_000 });
		cardBroker(fake.api);
		const on = (url: string) => fake.setSender({ id: "passky-id", url, tab: { id: 8, url } });
		on("https://shop.example.com/checkout");
		const send = (type: string, value: unknown = card, from = "") =>
			fake.api.runtime.sendMessage(type === CARD_SUBMIT ? { type, card: value, from } : { type });
		const pending = () => [...fake.session.keys()].filter((key) => key.startsWith("passky-card-"));
		return { account, fake, on, send, pending };
	};

	test("offers a new card for review and leaves nothing behind", async () => {
		const { fake, send, pending } = await start();
		expect(await send(CARD_SUBMIT)).toBe(true);
		expect(await send(CARD_OFFER)).toBe(false);
		expect(await send(CARD_RETURN)).toEqual({ brand: "visa", lastFour: "4242" });
		expect(await send(CARD_RETURN)).toBeNull();
		expect(await send(CARD_OFFER)).toBe(true);
		const id = new URL(fake.opened[0]!).searchParams.get("card")!;
		expect(fake.opened[0]).not.toContain("4242");
		expect(await readCardOffer(fake.api, id)).toMatchObject(card);
		expect(await readCardOffer(fake.api, id)).toBeNull();
		expect(pending()).toEqual([]);
		expect([...fake.alarms.keys()].filter((key) => key.startsWith("passky-card-"))).toEqual([]);
	});

	test("puts no card back when Passky gets locked while the server answers", async () => {
		const { account, fake, send, pending } = await start();
		const snapshot = account.snapshot();
		expect(await send(CARD_SUBMIT)).toBe(true);
		const realFetch = globalThis.fetch;
		globalThis.fetch = (async (...request: Parameters<typeof fetch>) => {
			const response = await realFetch(...request);
			fake.session.set(SESSION_KEY, { snapshot: lockedSnapshot(snapshot), lockAt: 0 });
			await clearLoginSecrets(fake.api);
			return response;
		}) as typeof fetch;
		try {
			expect(await send(CARD_RETURN)).toBeNull();
		} finally {
			globalThis.fetch = realFetch;
		}
		expect(pending()).toEqual([]);
		expect([...fake.alarms.keys()]).toEqual([]);
	});

	test("skips a card that is saved and updates one with a new date", async () => {
		const { account, fake, send, pending } = await start();
		// Saved on another device, so this extension does not know it yet.
		await account.add(emptyEntry({ website: "Visa", kind: "card", data: cardData({ ...card, pin: "9999" }) }));
		expect(await send(CARD_SUBMIT)).toBe(true);
		expect(await send(CARD_RETURN)).toBeNull();
		expect(pending()).toEqual([]);

		expect(await send(CARD_SUBMIT, { ...card, expYear: "2035" })).toBe(true);
		expect(await send(CARD_RETURN)).toEqual({ brand: "visa", lastFour: "4242", update: true });
		await send(CARD_OFFER);
		const offer = await readCardOffer(fake.api, new URL(fake.opened[0]!).searchParams.get("card")!);
		expect(offer).toMatchObject({ expYear: "2035", entryId: account.entries[0]!.id });
		expect(readCard(account.entries[0]!.data).pin).toBe("9999");
	});

	test("offers it at the shop after a payment on another website, and nowhere else", async () => {
		const { on, send } = await start();
		on("https://pay.example.net/card");
		expect(await send(CARD_SUBMIT, card, "https://shop.example.com/")).toBe(true);
		on("https://bank.example.org/confirm");
		expect(await send(CARD_RETURN)).toBeNull();
		on("https://shop.example.com/thanks");
		expect(await send(CARD_RETURN)).toMatchObject({ lastFour: "4242" });
	});

	test("keeps no card when that is off, the site is ignored, or Passky is locked", async () => {
		const { account, fake, on, send, pending } = await start();
		expect(await send(CARD_SUBMIT, { ...card, number: "4242424242424241" })).toBe(false);
		on("http://shop.example.com/checkout");
		expect(await send(CARD_SUBMIT)).toBeNull();
		on("https://shop.example.com/checkout");

		await setBrowserHelp(fake.api, "saveCards", false);
		expect(await send(CARD_SUBMIT)).toBe(false);
		await setBrowserHelp(fake.api, "saveCards", true);
		await fake.api.storage.local.set({ [SSO_IGNORED_KEY]: ["example.com"] });
		expect(await send(CARD_SUBMIT)).toBe(false);
		await fake.api.storage.local.set({ [SSO_IGNORED_KEY]: [] });

		expect(await send(CARD_SUBMIT)).toBe(true);
		await send(CARD_CLEAR);
		expect(pending()).toEqual([]);
		expect(await send(CARD_SUBMIT)).toBe(true);
		await clearLoginSecrets(fake.api);
		expect(pending()).toEqual([]);

		fake.session.set(SESSION_KEY, { snapshot: lockedSnapshot(account.snapshot()), lockAt: 0 });
		expect(await send(CARD_SUBMIT)).toBe(false);
		expect(pending()).toEqual([]);
	});
});
