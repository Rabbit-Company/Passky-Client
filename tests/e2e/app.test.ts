import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";

import { Passky, createKdf, emptyEntry } from "@rabbit-company/passky-api";
import { QRCode } from "@rabbit-company/qrcode";

import { VaultFile } from "../../src/vault-file/index.ts";
import { freePort, startServer } from "../support/server.ts";
import { WebDriver } from "./webdriver.ts";

const enabled = Bun.env.PASSKY_E2E === "1";

setDefaultTimeout(30_000);
const application = join(import.meta.dir, "..", "..", "src-tauri", "target", "debug", "passky");
const screenshots = join(import.meta.dir, "..", "..", "dist", "screenshots");
const password = "Correct-Horse-Battery-Staple-2026!";

let server: Awaited<ReturnType<typeof startServer>>;
let driverProcess: Subprocess;
let profile = "";
let driver: WebDriver;

const fill = (selector: string, value: string) =>
	driver.execute(
		"const element = document.querySelector(arguments[0]); element.value = arguments[1]; element.dispatchEvent(new Event('input', { bubbles: true })); return true",
		selector,
		value,
	);

const addLogin = async () => {
	await driver.click("button[aria-label='Add password']");
	await driver.waitFor("return !!document.querySelector('[role=menuitem]')");
	await driver.execute("[...document.querySelectorAll('[role=menuitem]')].find((item) => item.textContent.trim() === 'Login').click(); return true");
};

async function clickButton(text: string): Promise<void> {
	const clicked = await driver.execute<boolean>(
		"const button = [...document.querySelectorAll('button')].find((candidate) => candidate.textContent.trim() === arguments[0] || candidate.getAttribute('aria-label') === arguments[0]); button?.click(); return !!button",
		text,
	);
	if (!clicked) throw new Error(`No button named ${text}`);
}

async function useLocalServer(url: string): Promise<void> {
	if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) throw new Error(`Refusing to use ${url} in e2e tests`);

	const chosen = await driver.execute<boolean>(
		"const custom = [...document.querySelectorAll('[role=radio]')].find((radio) => radio.textContent.trim().startsWith('Custom')); custom?.click(); return !!custom",
	);
	if (!chosen) throw new Error("No custom server choice");
	await fill("input[name=server]", url);
	await expectLocalServer(url);
}

async function expectLocalServer(url: string): Promise<void> {
	const state = await driver.execute<{
		custom: boolean;
		visible: boolean;
		value: string;
	}>(
		"const radio = [...document.querySelectorAll('[role=radio]')].find((candidate) => candidate.getAttribute('aria-checked') === 'true'); const input = document.querySelector('input[name=server]'); return { custom: !!radio && radio.textContent.trim().startsWith('Custom'), visible: !!input && !input.closest('[hidden]'), value: input ? input.value : '' }",
	);
	if (!state.custom || !state.visible || state.value !== url) throw new Error(`The local server is not selected: ${JSON.stringify(state)}`);
}

async function chooseQrImage(text: string): Promise<void> {
	const matrix = QRCode.encode(text).toArray();
	await driver.execute(
		`const matrix = arguments[0];
		const scale = 6;
		const canvas = document.createElement("canvas");
		canvas.width = canvas.height = (matrix.length + 8) * scale;
		const context = canvas.getContext("2d");
		context.fillStyle = "#fff";
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.fillStyle = "#000";
		matrix.forEach((row, y) => row.forEach((dark, x) => dark && context.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale)));
		canvas.toBlob((blob) => {
			const transfer = new DataTransfer();
			transfer.items.add(new File([blob], "qr.png", { type: "image/png" }));
			const input = document.querySelector("dialog[open] input[name=qr-image]");
			input.files = transfer.files;
			input.dispatchEvent(new Event("change"));
		}, "image/png");
		return true;`,
		matrix,
	);
}

describe.skipIf(!enabled)("Passky in the Tauri webview", () => {
	beforeAll(async () => {
		if (!existsSync(application)) throw new Error("Build the app first with: cd src-tauri && cargo build");
		mkdirSync(screenshots, { recursive: true });

		server = await startServer();
		const port = freePort();
		profile = mkdtempSync(join(tmpdir(), "passky-e2e-"));
		driverProcess = Bun.spawn(["tauri-driver", "--port", String(port)], {
			stdout: "ignore",
			stderr: "ignore",
			env: { ...Bun.env, PASSKY_PROFILE_DIR: profile },
		});
		await Bun.sleep(500);

		driver = await WebDriver.connect(`http://127.0.0.1:${port}`, application);
		await driver.setWindowSize(1100, 900);
		await driver.waitFor("return !!document.querySelector('form')");
		const guard = await driver.execute<string>("return fetch('http://192.0.2.1/').then(() => 'reached', (error) => String(error))");
		if (!guard.includes("Blocked in a test profile")) throw new Error(`The network guard is not active: ${guard}`);
		if (!readdirSync(profile).includes("webview")) throw new Error("The app ignored PASSKY_PROFILE_DIR, refusing to touch the real profile");
		await driver.execute("localStorage.clear(); window.__stale = true; setTimeout(() => location.reload(), 0); return true");
		await driver.waitFor("return !window.__stale && document.readyState === 'complete' && !!document.querySelector('form')");
	});

	afterAll(async () => {
		await driver?.execute("localStorage.clear(); return true").catch(() => undefined);
		await driver?.close();
		await Bun.sleep(500);
		driverProcess?.kill();
		await driverProcess?.exited;
		await server?.stop();
		if (profile) rmSync(profile, { recursive: true, force: true });
	});

	test("registers an account on a custom server", async () => {
		await clickButton("Create account");
		await driver.waitFor("return !!document.querySelector('input[name=email]')");
		await useLocalServer(server.url);
		await fill("input[name=username]", "e2etauri");
		await fill("input[name=email]", "e2e@example.com");
		await fill("input[name=password]", password);
		await fill("input[name=confirm]", password);
		await expectLocalServer(server.url);
		await driver.click("form button[type=submit]");

		await driver.waitFor("return !!document.querySelector('aside')");
		expect(await driver.text("aside")).toContain("e2etauri");
	});

	test("adds a password containing markup and shows it as text", async () => {
		await addLogin();
		await driver.waitFor("return !!document.querySelector('dialog[open] input[name=website]')");
		await fill("dialog[open] input[name=website]", "x'onerror='document.title=\"PWNED\"'");
		await fill("dialog[open] input[name=entry-username]", "<img src=x onerror=\"document.title='PWNED'\">");
		await fill("dialog[open] input[name=entry-password]", "Secret-Password-1!");
		await driver.click("dialog[open] button[type=submit]");
		await driver.waitFor("return !document.querySelector('dialog[open]') && document.querySelectorAll('ul[role=list] li button').length > 0");
		await driver.click("ul[role=list] li button");
		await Bun.sleep(300);

		expect(await driver.execute("return document.title")).toBe("Passky");
		expect(await driver.execute("return document.querySelectorAll('main img:not([src^=\"assets\"])').length")).toBe(0);
		expect(await driver.text("article")).toContain("<img src=x onerror=");
		await driver.screenshot(join(screenshots, "tauri-vault.png"));
	});

	test("organises a password in a folder with a live two factor code", async () => {
		await addLogin();
		await driver.waitFor("return !!document.querySelector('dialog[open] select[name=folder-choice]')");
		await fill("dialog[open] input[name=website]", "burrowgate.org");
		await fill("dialog[open] input[name=entry-username]", "octocat");
		await fill("dialog[open] input[name=entry-password]", "Secret-Password-2!");
		await driver.execute(
			"const select = document.querySelector('dialog[open] select[name=folder-choice]'); select.value = '\\u0000new'; select.dispatchEvent(new Event('change')); return true",
		);
		await fill("dialog[open] input[name=folder]", "Work");
		await fill("dialog[open] input[name=otp]", "otpauth://totp/GitHub:octocat?secret=JBSWY3DPEHPK3PXP&issuer=GitHub");
		await driver.click("dialog[open] button[role=switch]");
		await driver.click("dialog[open] button[type=submit]");
		await driver.waitFor("return !document.querySelector('dialog[open]')");

		await driver.execute("[...document.querySelectorAll('[role=tab]')].find((tab) => tab.textContent.startsWith('Work')).click(); return true");
		await driver.waitFor("return document.querySelectorAll('ul[role=list] > li').length === 1");
		await driver.click("ul[role=list] li button");
		await driver.waitFor("return /\\d{3} \\d{3}/.test(document.querySelector('article')?.textContent ?? '')");

		expect(await driver.text("article")).toContain("Work");
		expect(await driver.execute("return document.querySelector('article button[aria-pressed=true]') !== null")).toBe(true);
		await driver.screenshot(join(screenshots, "tauri-folders.png"));
		await driver.execute("[...document.querySelectorAll('[role=tab]')].find((tab) => tab.textContent.startsWith('All')).click(); return true");
	});

	test("reads a two factor QR code from an image", async () => {
		const setup = "otpauth://totp/Rabbit%20Company:ziga?secret=JBSWY3DPEHPK3PXP&issuer=rabbit-company.com";

		await addLogin();
		await driver.waitFor("return !!document.querySelector('dialog[open] input[name=qr-image]')");
		await chooseQrImage(setup);
		await driver.waitFor("return document.querySelector('dialog[open] input[name=otp]').value.startsWith('otpauth://')");

		expect(await driver.execute("return document.querySelector('dialog[open] input[name=otp]').value")).toBe(setup);
		expect(await driver.execute("return document.querySelector('dialog[open] input[name=website]').value")).toBe("rabbit-company.com");
		expect(await driver.execute("return document.querySelector('dialog[open] input[name=entry-username]').value")).toBe("ziga");

		await fill("dialog[open] input[name=entry-password]", "Rabbit-Secret-1!");
		await driver.click("dialog[open] button[type=submit]");
		await driver.waitFor("return !document.querySelector('dialog[open]')");
	});

	test("moves a password by dragging it onto a folder", async () => {
		await driver.execute(
			`const row = [...document.querySelectorAll("ul[role=list] > li")].find((item) => item.textContent.includes("rabbit-company.com"));
			const target = [...document.querySelectorAll("[role=tab]")].find((tab) => tab.textContent.startsWith("Work"));
			const transfer = new DataTransfer();
			row.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
			target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }));
			target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
			return true;`,
		);
		await driver.waitFor("return [...document.querySelectorAll('[role=tab]')].some((tab) => tab.textContent === 'Work2')");
	});

	test("finds the password with search", async () => {
		await fill("input[type=search]", "onerror");
		await Bun.sleep(100);
		expect(await driver.execute("return document.querySelectorAll('ul[role=list] li').length")).toBe(1);

		await fill("input[type=search]", "nothing matches this");
		await Bun.sleep(100);
		expect(await driver.text("ul[role=list]")).toContain("Nothing matches");
		await fill("input[type=search]", "");
	});

	test("shares a folder with a verified contact", async () => {
		const bobName = "e2esharebob";
		const passky = new Passky(server.url);
		await passky.register({
			username: bobName,
			email: "bob@example.com",
			password,
			kdf: createKdf({ memory: 19_456, iterations: 2, parallelism: 1 }),
		});
		const bob = await (await passky.signIn(bobName, password)).session!.setUpSharing(password);

		await clickButton("Sharing");
		await driver.waitFor("return [...document.querySelectorAll('button')].some((button) => button.textContent.trim() === 'Set up sharing')");
		await driver.screenshot(join(screenshots, "tauri-sharing-setup.png"));
		await clickButton("Set up sharing");
		await driver.waitFor("return !!document.querySelector('dialog[open] input[name=password]')");
		await fill("dialog[open] input[name=password]", password);
		await driver.click("dialog[open] button[type=submit]");
		await driver.waitFor("return !!document.querySelector(\"[aria-label='Your contact code']\")");
		const code = await driver.text("[aria-label='Your contact code']");
		expect(code).toMatch(/^\d{5}( \d{5}){5}$/);

		expect(await bob.verifyContact("e2etauri", code)).toBe(true);
		const folderId = await bob.create("Family", [{ username: "e2etauri", role: "editor" }]);
		await bob.addItem(
			folderId,
			emptyEntry({
				website: "bank.example",
				username: "ana.novak",
				password: "9f3b7c21d6e4",
			}),
		);

		await clickButton("Vault");
		await clickButton("Sharing");
		await driver.waitFor(`return document.body.textContent.includes('Verify ${bobName} to open this invitation.')`);
		await driver.screenshot(join(screenshots, "tauri-sharing-invitation.png"));

		await clickButton(`Verify ${bobName}`);
		await driver.waitFor("return !!document.querySelector('dialog[open] input[name=code]')");
		await driver.screenshot(join(screenshots, "tauri-sharing-verify.png"));
		await chooseQrImage(bob.contactQr);
		await driver.waitFor("return [...document.querySelectorAll('button')].some((button) => button.textContent.trim() === 'Accept')");
		await clickButton("Accept");
		await driver.waitFor("return [...document.querySelectorAll('li button')].some((row) => row.textContent.includes('Family'))");
		await driver.screenshot(join(screenshots, "tauri-sharing.png"));

		await driver.execute("[...document.querySelectorAll('li button')].find((row) => row.textContent.includes('Family')).click(); return true");
		await driver.waitFor("return document.body.textContent.includes('bank.example')");
		expect(await driver.text("main")).toContain(`Changed by ${bobName}`);
		await driver.screenshot(join(screenshots, "tauri-sharing-folder.png"));
		await clickButton("Vault");
	});

	test("generates a PGP key in the webview without saving it", async () => {
		await driver.click("button[aria-label='Add password']");
		await driver.waitFor("return !!document.querySelector('[role=menuitem]')");
		const opened = await driver.execute<boolean>(
			"const item = [...document.querySelectorAll('[role=menuitem]')].find((candidate) => candidate.textContent.trim() === 'PGP key'); item?.click(); return !!item",
		);
		if (!opened) throw new Error("No PGP key menu item");
		await driver.waitFor("return !!document.querySelector('dialog[open] input[name=pgp-name]')");

		await clickButton("Generate a new PGP key");
		await fill("dialog[open] input[name=pgp-name]", "Webview Tester");
		await fill("dialog[open] input[name=pgp-email]", "webview@example.com");
		await clickButton("Generate");
		await driver.waitFor("return document.querySelector('dialog[open] textarea[name=private-key]').value.includes('BEGIN PGP PRIVATE KEY BLOCK')");
		expect(await driver.execute<string>("return document.querySelector('dialog[open] textarea[name=public-key]').value")).toStartWith(
			"-----BEGIN PGP PUBLIC KEY BLOCK-----",
		);

		await clickButton("Cancel");
		await driver.waitFor("return !document.querySelector('dialog[open]')");
	});

	test("locks and unlocks with the master password", async () => {
		await clickButton("Lock");
		await driver.waitFor("return document.querySelector('h1')?.textContent === 'Vault locked'");
		expect(await driver.execute("return document.body.textContent.includes('Secret-Password-1!')")).toBe(false);

		await fill("input[name=password]", "wrong master password");
		await driver.click("form button[type=submit]");
		await driver.waitFor("return document.querySelector('[role=alert]:not([hidden])') !== null");

		await fill("input[name=password]", password);
		await driver.click("form button[type=submit]");
		await driver.waitFor("return !!document.querySelector('aside')");
		expect(await driver.execute("return document.querySelectorAll('ul[role=list] li button').length")).toBeGreaterThan(0);
	});

	test("signs out and signs back in through the form", async () => {
		await clickButton("Lock");
		await clickButton("Sign out");
		await driver.waitFor("return document.querySelector('h1')?.textContent === 'Sign in to Passky'");
		expect(await driver.execute("return document.querySelector('input[name=username]').value")).toBe("e2etauri");

		await fill("input[name=password]", password);
		await expectLocalServer(server.url);
		await driver.click("form button[type=submit]");
		await driver.waitFor("return !!document.querySelector('aside')");

		expect(await driver.execute("return document.querySelectorAll('ul[role=list] > li').length")).toBe(3);
		expect(await driver.text("ul[role=list]")).toContain("onerror");
	});

	test("refuses security key requests for other websites before touching a key", async () => {
		const call = async (command: string, args: Record<string, unknown>) => {
			await driver.execute(
				`window.__keyResult = undefined;
				const [command, args] = arguments;
				setTimeout(() => {
					const internals = window.__TAURI_INTERNALS__;
					const status = "__CHANNEL__:" + internals.transformCallback(() => {});
					internals.invoke(command, { ...args, status }).then((value) => (window.__keyResult = { ok: value }), (error) => (window.__keyResult = { error }));
				}, 0);
				return true`,
				command,
				args,
			);
			await driver.waitFor("return window.__keyResult !== undefined", 10_000);
			return JSON.parse(await driver.execute<string>("return JSON.stringify(window.__keyResult)")) as { ok?: unknown; error?: unknown };
		};

		const challenge = "q5H5JhBmn0Zk3SWS0vKpE-aRWQJbWaGUoS7eKkt5L9s";

		expect(
			await call("security_key_authenticate", {
				server: "https://eu.passky.org",
				options: {
					rpId: "example.com",
					challenge,
					allowCredentials: [{ type: "public-key", id: "AQID" }],
				},
			}),
		).toEqual({ error: "wrong-server" });
		expect(
			await call("security_key_register", {
				server: "https://eu.passky.org",
				options: {
					rp: { id: "evilpassky.org", name: "x" },
					user: { id: "AAEC", name: "a" },
					challenge,
					pubKeyCredParams: [{ type: "public-key", alg: -7 }],
				},
			}),
		).toEqual({ error: "wrong-server" });
		expect(
			await call("security_key_authenticate", {
				server: "https://eu.passky.org",
				options: {
					rpId: "passky.org",
					challenge: "AAAA",
					allowCredentials: [{ type: "public-key", id: "AQID" }],
				},
			}),
		).toEqual({ error: "invalid-options" });
		expect(
			await call("security_key_authenticate", {
				server: "https://eu.passky.org",
				options: { rpId: "passky.org", challenge, allowCredentials: [] },
			}),
		).toEqual({ error: "invalid-options" });
	});

	test("refuses to sign in when the server offers weaker security", async () => {
		const requests: string[] = [];
		const fake = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			fetch: (request) => {
				const path = new URL(request.url).pathname;
				const cors = { "access-control-allow-origin": "*" };
				requests.push(path);
				if (path === "/api/v1/server")
					return Response.json(
						{
							version: "10.0.0",
							location: "US",
							accounts: { count: 1, max: null },
							passwords: { count: 0, maxPerAccount: null },
							features: { securityKeys: false, usernameReminder: false },
						},
						{ headers: cors },
					);
				if (path === "/api/v1/accounts/e2etauri/kdf") return Response.json({ kdf: null }, { headers: cors });
				return Response.json({ error: { code: "NOT_FOUND", message: "Not found" } }, { status: 404, headers: cors });
			},
		});
		const pinned = await driver.execute<string | null>("return localStorage.getItem('passky:kdf:' + arguments[0].toLowerCase() + ':e2etauri')", server.url);
		expect(pinned).toStartWith("$argon2id$");
		await driver.execute(
			"localStorage.setItem('passky:kdf:' + arguments[0] + ':e2etauri', arguments[1]); return true",
			`http://127.0.0.1:${fake.port}`,
			pinned,
		);

		await clickButton("Lock");
		await clickButton("Sign out");
		await driver.waitFor("return !!document.querySelector('input[name=username]')");
		await useLocalServer(`http://127.0.0.1:${fake.port}`);
		await fill("input[name=username]", "e2etauri");
		await fill("input[name=password]", password);
		await expectLocalServer(`http://127.0.0.1:${fake.port}`);
		await driver.click("form button[type=submit]");
		await driver.waitFor("return document.querySelector('[role=alert]:not([hidden])') !== null");

		expect(await driver.text("[role=alert]")).toContain("weaker security");
		expect(requests).toEqual(["/api/v1/server", "/api/v1/accounts/e2etauri/kdf"]);
		fake.stop(true);
	});

	test("keeps a local vault as an encrypted file in its own folder", async () => {
		const chooseLocal = () =>
			driver.execute<boolean>(
				"const local = [...document.querySelectorAll('[role=radio]')].find((radio) => radio.textContent.trim().startsWith('Local')); local?.click(); return !!local",
			);
		const file = join(profile, "vaults", "E2E Vault.passky");
		const backups = join(profile, "vaults", "backups", "E2E Vault");

		await clickButton("Create account");
		await driver.waitFor("return !!document.querySelector('input[name=vault-name]')");
		expect(await chooseLocal()).toBe(true);
		await driver.waitFor("return document.querySelector('input[name=vault-name]').value !== ''");
		await fill("input[name=vault-name]", "E2E Vault");
		await fill("input[name=password]", password);
		await fill("input[name=confirm]", password);
		await driver.click("input[name=understand]");
		await driver.click("form button[type=submit]");

		await driver.waitFor("return !!document.querySelector('aside')");
		expect(await driver.text("aside")).toContain("E2E Vault");
		expect(await driver.text("aside")).toContain("Local vault");
		expect(await driver.text("aside")).not.toContain("Sharing");
		expect(existsSync(file)).toBe(true);
		expect(existsSync(backups)).toBe(false);

		await addLogin();
		await driver.waitFor("return !!document.querySelector('dialog[open] input[name=website]')");
		await fill("dialog[open] input[name=website]", "lanternfold.net");
		await fill("dialog[open] input[name=entry-username]", "ana");
		await fill("dialog[open] input[name=entry-password]", "Secret-Password-3!");
		await driver.click("dialog[open] button[type=submit]");
		await driver.waitFor("return !document.querySelector('dialog[open]') && document.querySelectorAll('ul[role=list] li button').length === 1");

		// The file holds the login, readable only with the master password, and the file from before is kept.
		const saved = readFileSync(file, "utf8");
		expect(saved).not.toContain("lanternfold");
		const opened = await VaultFile.open(saved, password);
		expect((await opened.decrypt()).entries.map((entry) => entry.website)).toEqual(["lanternfold.net"]);
		expect(readdirSync(backups).length).toBe(1);

		// After signing out, the sign in screen offers the vault again and the master password opens it.
		await clickButton("Lock");
		await clickButton("Sign out");
		await driver.waitFor("return !!document.querySelector('select[name=vault]')");
		expect(await driver.execute("return document.querySelector('select[name=vault]').value")).toBe("E2E Vault");
		await fill("input[name=password]", "Not-The-Master-Password-1!");
		await driver.click("form button[type=submit]");
		await driver.waitFor("return document.querySelector('[role=alert]:not([hidden])') !== null");
		expect(await driver.text("[role=alert]")).toContain("Master password is incorrect.");

		await fill("input[name=password]", password);
		await driver.click("form button[type=submit]");
		await driver.waitFor("return document.querySelectorAll('ul[role=list] li button').length === 1");
		expect(await driver.text("ul[role=list]")).toContain("lanternfold.net");
		await driver.screenshot(join(screenshots, "tauri-local-vault.png"));
	});
});
