import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";

import { register } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { snapshotKeys } from "../../src/core/snapshot-lock.ts";
import type { AccountSnapshot } from "../../src/core/snapshot.ts";
import { BiometricError, type Biometrics } from "../../src/platform/platform.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

const fast = { memory: 19_456, iterations: 2, parallelism: 1 };
const password = "correct horse battery staple";

setDefaultTimeout(30_000);

let server: Awaited<ReturnType<typeof startServer>>;
let root: HTMLElement;
let context: Context;

const happyDOM = (
	window as unknown as {
		happyDOM: { setViewport(size: { width: number; height: number }): void };
	}
).happyDOM;

const contentHeights = { register: 820, signIn: 560, locked: 380 };
const customServerHeight = 150;
const measure = HTMLElement.prototype.getBoundingClientRect;

HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
	if (!this.hasAttribute("data-auth-content")) return measure.call(this);
	const address = this.querySelector("input[name=server]");
	const height = this.querySelector("input[name=email]")
		? contentHeights.register
		: this.querySelector("input[name=username]:not([hidden])")
			? contentHeights.signIn + (address && !address.closest("[hidden]") ? customServerHeight : 0)
			: contentHeights.locked;
	return {
		x: 0,
		y: 0,
		top: 0,
		left: 0,
		width: 448,
		height,
		right: 448,
		bottom: height,
		toJSON: () => ({}),
	} as DOMRect;
};

async function resize(width: number, height: number): Promise<void> {
	happyDOM.setViewport({ width, height });
	window.dispatchEvent(new Event("resize"));
	await Bun.sleep(60);
}

async function until(check: () => boolean, timeout = 10_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

const field = (name: string) => root.querySelector<HTMLInputElement>(`input[name=${name}]`)!;
const labelOf = (name: string) => root.querySelector<HTMLLabelElement>(`label[for="${field(name).id}"]`)!;
const compact = (name = "username") => labelOf(name).classList.contains("sr-only");
const radio = (label: string) =>
	[...root.querySelectorAll<HTMLButtonElement>("[role=radio]")].find((candidate) => candidate.textContent?.trim().startsWith(label))!;

function type(name: string, value: string): void {
	field(name).value = value;
	field(name).dispatchEvent(new Event("input", { bubbles: true }));
}

async function start(overrides: Parameters<typeof testPlatform>[0] = {}): Promise<void> {
	root = document.createElement("div");
	document.body.replaceChildren(root);
	context = await startApp(root, testPlatform(overrides), "10.0.0");
}

beforeAll(async () => {
	if (serverMissing) return;
	server = await startServer();
});

afterAll(async () => {
	if (serverMissing) return;
	HTMLElement.prototype.getBoundingClientRect = measure;
	await server.stop();
});

beforeEach(async () => {
	await resize(1024, 768);
});

afterEach(async () => {
	await resize(1024, 768);
});

describe.skipIf(serverMissing)("the compact layout", () => {
	test("is used only when the page would need a scroll bar", async () => {
		await start();
		expect(compact()).toBe(false);

		await resize(1024, 500);
		expect(compact()).toBe(true);
		expect(field("username").placeholder).toBe("Username");

		await resize(1024, 720);
		expect(compact()).toBe(false);
	});

	test("decides for every page by its own height", async () => {
		await start();
		expect(compact()).toBe(false);

		context.show({ name: "register" });
		expect(compact()).toBe(true);

		await resize(1024, 900);
		expect(compact()).toBe(false);

		context.show({ name: "sign-in" });
		expect(compact()).toBe(false);
	});

	test("is the same for every kind of server, and goes by the one that needs the most room", async () => {
		await resize(1024, 720);
		await start();
		expect(compact()).toBe(false);
		type("username", "switcher");
		for (const choice of ["Custom", "Europe", "America", "Custom"]) {
			radio(choice).click();
			await Bun.sleep(60);
			expect(compact()).toBe(false);
			expect(radio(choice).getAttribute("aria-checked")).toBe("true");
		}
		expect(field("username").value).toBe("switcher");

		radio("Europe").click();
		await resize(1024, 640);
		expect(compact()).toBe(true);
		for (const choice of ["Custom", "America", "Europe"]) {
			radio(choice).click();
			await Bun.sleep(60);
			expect(compact()).toBe(true);
		}

		await resize(1024, 720);
		expect(compact()).toBe(false);
		expect(radio("Europe").getAttribute("aria-checked")).toBe("true");
		expect(field("username").value).toBe("switcher");
	});

	test("starts compact when only the form that is shown would fit", async () => {
		await resize(1024, 640);
		await start();
		expect(radio("Europe").getAttribute("aria-checked")).toBe("true");
		expect(compact()).toBe(true);

		const store = memoryStore();
		await store.set("settings", JSON.stringify({ server: "https://passky.example.com" }));
		await start({ store });
		expect(radio("Custom").getAttribute("aria-checked")).toBe("true");
		expect(compact()).toBe(true);
		expect(field("server").value).toBe("https://passky.example.com");
	});

	test("is used in phone sized windows", async () => {
		await start();
		await resize(470, 900);
		expect(compact()).toBe(true);

		await resize(500, 900);
		expect(compact()).toBe(false);
	});

	test("starts compact when the window is already small", async () => {
		await resize(390, 844);
		await start();
		expect(compact()).toBe(true);
	});

	test("is always used by the browser extension", async () => {
		await start({ name: "extension" });
		expect(compact()).toBe(true);
	});

	test("keeps what was typed, the chosen server and the focus while switching", async () => {
		await resize(1024, 900);
		await start();
		context.show({ name: "register" });
		expect(compact()).toBe(false);
		radio("Custom").click();
		type("server", "https://passky.example.com");
		type("username", "resizer");
		type("email", "resizer@example.com");
		type("password", "a long and strong master password 2026");
		field("email").focus();

		await resize(1024, 700);
		expect(compact()).toBe(true);
		expect(field("server").value).toBe("https://passky.example.com");
		expect(radio("Custom").getAttribute("aria-checked")).toBe("true");
		expect(field("username").value).toBe("resizer");
		expect(field("email").value).toBe("resizer@example.com");
		expect(field("password").value).toBe("a long and strong master password 2026");
		await until(() => document.activeElement === field("email"));
	});

	test("shows the register hints only while their field is focused", async () => {
		await resize(1024, 900);
		await start();
		context.show({ name: "register" });

		for (const name of ["username", "email", "password"]) {
			const hint = document.getElementById(field(name).getAttribute("aria-describedby")!)!;
			expect(hint.textContent).not.toBe("");
			expect(hint.classList.contains("hidden")).toBe(true);
			expect(hint.classList.contains("group-focus-within:block")).toBe(true);
			expect(hint.parentElement!.classList.contains("group")).toBe(true);
		}
	});

	test("leaves the vault alone", async () => {
		await start();
		const account = await register(
			server.url,
			"compactvault",
			"compactvault@example.com",
			password,
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			fast,
		);
		context.setAccount(account);
		context.show({ name: "main", section: "vault" });
		const vault = root.firstElementChild;

		await resize(400, 700);
		expect(root.firstElementChild).toBe(vault);
	});

	test("restarts a waiting fingerprint scan only once on the lock screen", async () => {
		const calls: string[] = [];
		let stored: unknown = null;
		let release: (() => void) | null = null;
		const biometrics: Biometrics = {
			method: "fingerprint",
			status: async () => ({
				available: true,
				enrolled: true,
				method: "fingerprint",
				enabled: stored !== null,
				unlockable: stored !== null,
				expiresAt: null,
			}),
			enable: async (snapshot) => void (stored = snapshotKeys(snapshot as AccountSnapshot)),
			async unlock() {
				calls.push("unlock");
				await new Promise<void>((resolve) => (release = resolve));
				throw new BiometricError("cancelled");
			},
			renew: async () => undefined,
			async cancel() {
				calls.push("cancel");
				release?.();
			},
			disable: async () => void (stored = null),
		};

		await start({ name: "app", biometrics });
		const account = await register(
			server.url,
			"compactlock",
			"compactlock@example.com",
			password,
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			fast,
		);
		context.setAccount(account);
		await biometrics.enable(account.snapshot(), () => undefined);
		account.lock();
		context.show({ name: "locked" });
		await until(() => calls.length === 1);

		expect(compact("password")).toBe(false);

		await resize(1024, 300);
		await until(() => calls.length === 3);
		expect(calls).toEqual(["unlock", "cancel", "unlock"]);
		expect(compact("password")).toBe(true);
	});
});
