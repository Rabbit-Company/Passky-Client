// Takes the screenshots Flathub and the README show: real GNOME windows and pages in light and dark style, with demo data.
//   bun run screenshots
// Runs a headless GNOME Shell on a private D-Bus session, so nothing appears on your screen and your own
// settings are not used. Needs GNOME Shell, python3-gobject, tauri-driver, WebKitWebDriver and Passky Server
// next to this repository. Writes flatpak/screenshots/*.png for Flathub and docs/images/*.png for the README.

import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";

import { Passky, emptyEntry, type Entry, type EntryTimes, type PasskySession, type SharingClient } from "@rabbit-company/passky-api";

import { cardData, noteData } from "../src/core/cards.ts";
import { createPasskey } from "../src/core/passkey.ts";
import { generatePgpKey } from "../src/core/pgp-generate.ts";
import { generateSshKey } from "../src/core/ssh.ts";
import { freePort, startServer } from "../tests/support/server.ts";
import { WebDriver } from "../tests/e2e/webdriver.ts";

const root = join(import.meta.dir, "..");
const output = join(root, "flatpak", "screenshots");
const docs = join(root, "docs", "images");
const application = join(root, "src-tauri", "target", "debug", "passky");
const display = "passky-screenshots";
const password = "Lantern-Orbit-Meadow-2026";
const sshPassphrase = "Harbor-Willow-Canyon-7";

/** Flathub asks for windows of 1000x700 or smaller, shown here at twice the scale. The screen is larger, so GNOME does not maximize the window. */
// The title bar adds about 38 pixels to the height.
const windowSize = { width: 1000, height: 660 };
const compactWindowSize = { width: 420, height: 660 };
/** The README pictures show only the page, at the size of a laptop window and of the browser extension. */
const readmeSize = { width: 1280, height: 800 };
const compactSize = { width: 400, height: 640 };

function run(command: string[], cwd = root): void {
	const result = Bun.spawnSync(command, { cwd, stdout: "inherit", stderr: "inherit" });
	if (result.exitCode !== 0) throw new Error(`${command.join(" ")} failed`);
}

// Talks to GNOME Shell: sets the scale, and takes window screenshots, which the shell only allows for
// a few bus names. The private session bus has nobody else to own them.
const gnome = `
import sys
from gi.repository import Gio, GLib
bus = Gio.bus_get_sync(Gio.BusType.SESSION)
def call(name, path, iface, method, args):
    return bus.call_sync(name, path, iface, method, args, None, 0, -1, None)
if sys.argv[1] == "scale":
    serial, monitors, logical, props = call("org.gnome.Mutter.DisplayConfig", "/org/gnome/Mutter/DisplayConfig", "org.gnome.Mutter.DisplayConfig", "GetCurrentState", None).unpack()
    spec, modes, _ = monitors[0]
    mode = next((m for m in modes if m[6].get("is-current")), modes[0])
    config = [(0, 0, float(sys.argv[2]), 0, True, [(spec[0], mode[0], {})])]
    call("org.gnome.Mutter.DisplayConfig", "/org/gnome/Mutter/DisplayConfig", "org.gnome.Mutter.DisplayConfig", "ApplyMonitorsConfig", GLib.Variant("(uua(iiduba(ssa{sv}))a{sv})", (serial, 1, config, {})))
else:
    call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "RequestName", GLib.Variant("(su)", ("org.gnome.SettingsDaemon.MediaKeys", 4)))
    ok, path = call("org.gnome.Shell.Screenshot", "/org/gnome/Shell/Screenshot", "org.gnome.Shell.Screenshot", "ScreenshotWindow", GLib.Variant("(bbbs)", (True, False, False, sys.argv[2]))).unpack()
    if not ok:
        sys.exit("The window screenshot failed")
`;

function shell(...args: string[]): void {
	run(["python3", "-c", gnome, ...args]);
}

const days = (count: number) => new Date(Date.now() - count * 86_400_000).toISOString();

function login(website: string, username: string, ageInDays: number, extra: Partial<Entry> = {}): Entry & EntryTimes {
	return {
		...emptyEntry({ website, username, password: generated(), ...extra }),
		createdAt: days(ageInDays),
		updatedAt: days(Math.floor(ageInDays / 3)),
		passwordChangedAt: days(Math.floor(ageInDays / 3)),
	};
}

function generated(): string {
	const alphabet = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!#$%&*+-=?@";
	const bytes = crypto.getRandomValues(new Uint8Array(20));
	return [...bytes].map((byte) => alphabet[byte % alphabet.length]).join("");
}

async function account(api: Passky, username: string, email: string): Promise<{ session: PasskySession; sharing: SharingClient }> {
	await api.register({ username, email, password });
	const session = (await api.signIn(username, password)).session!;
	return { session, sharing: await session.setUpSharing(password) };
}

/** Ziga's vault, and a folder shared with Rabbit Company and Passky support. */
async function seed(url: string): Promise<void> {
	const api = new Passky(url);
	const ziga = await account(api, "ziga.zajc", "info@passky.org");
	const rabbit = await account(api, "rabbit.company", "info@rabbit-company.com");
	const support = await account(api, "passky.support", "support@passky.org");

	const ssh = await generateSshKey("ziga.zajc@deploy.passky.org", undefined, sshPassphrase);
	const pgp = await generatePgpKey({ name: "Ziga Zajc", email: "info@passky.org", version: 6, expiresInYears: 2, passphrase: "" });
	const { passkey } = await createPasskey(
		{ rp: { id: "github.com" }, user: { id: "emlnYS56YWpj", name: "ziga.zajc", displayName: "Ziga Zajc" }, challenge: "c2NyZWVuc2hvdC1jaGFsbGVuZ2U" },
		"https://github.com",
	);
	const otp = (issuer: string, name: string) =>
		`otpauth://totp/${encodeURIComponent(`${issuer}:${name}`)}?secret=${secret()}&issuer=${encodeURIComponent(issuer)}`;

	await ziga.session.importPasswords([
		login("github.com", "ziga.zajc", 410, { favorite: true, folder: "Development", otp: otp("GitHub", "ziga.zajc") }),
		login("flathub.org", "ziga.zajc", 95, { folder: "Development" }),
		login("passky.org", "info@passky.org", 640, { favorite: true, otp: otp("Passky", "info@passky.org") }),
		login("burrowgate.org", "ziga.zajc", 120, { folder: "Projects" }),
		login("bloggy.io", "ziga.zajc", 60, { folder: "Projects" }),
		login("uptime-monitor.org", "info@rabbit-company.com", 300, { folder: "Projects", otp: otp("Uptime Monitor", "info@rabbit-company.com") }),
		{ ...emptyEntry({ website: "github.com", username: "ziga.zajc", kind: "passkey", data: JSON.stringify(passkey) }), createdAt: days(30) },
		{
			...emptyEntry({ website: "Deploy server", kind: "ssh-key", folder: "Development", password: sshPassphrase, data: JSON.stringify(ssh) }),
			createdAt: days(14),
		},
		{
			...emptyEntry({ website: "Ziga Zajc", kind: "pgp-key", data: JSON.stringify({ publicKey: pgp.publicKey, privateKey: pgp.privateKey }) }),
			createdAt: days(21),
		},
		{
			...emptyEntry({
				website: "Passky release checklist",
				kind: "note",
				data: noteData("Bump the version, write the release notes, publish the release and update Flathub."),
			}),
			createdAt: days(7),
		},
		{
			...emptyEntry({
				website: "Rabbit Company card",
				kind: "card",
				data: cardData({ cardholder: "Ziga Zajc", number: "4242 4242 4242 4242", expMonth: "08", expYear: "2029", cvv: "731", pin: "" }),
			}),
			createdAt: days(200),
		},
	]);

	for (const [person, other] of [
		[ziga, rabbit],
		[ziga, support],
		[rabbit, ziga],
		[support, ziga],
	] as const) {
		if (!(await person.sharing.verifyContact(other.sharing.me.username, other.sharing.contactCode))) throw new Error("Contact verification failed");
	}
	const folder = await ziga.sharing.create("Rabbit Company", [
		{ username: "rabbit.company", role: "editor" },
		{ username: "passky.support", role: "viewer" },
	]);
	await rabbit.sharing.accept(folder);
	await support.sharing.accept(folder);
	await rabbit.sharing.addItem(folder, emptyEntry({ website: "rabbitpay.net", username: "info@rabbit-company.com", password: generated() }));
	await ziga.sharing.addItem(folder, emptyEntry({ website: "uptime-monitor.org", username: "info@rabbit-company.com", password: generated() }));
	await rabbit.sharing.addItem(
		folder,
		emptyEntry({ website: "Office Wi-Fi", kind: "note", data: noteData(`Network: Rabbit Company\nPassword: ${generated()}`) }),
	);
	await support.session.signOut();
	await rabbit.session.signOut();
	await ziga.session.signOut();
}

function secret(): string {
	const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
	return [...crypto.getRandomValues(new Uint8Array(32))].map((byte) => alphabet[byte % 32]).join("");
}

class App {
	private constructor(
		readonly driver: WebDriver,
		private readonly process: Subprocess,
		private readonly profile: string,
	) {}

	static async open(theme: "light" | "dark"): Promise<App> {
		const profile = mkdtempSync(join(tmpdir(), "passky-screenshots-"));
		const port = freePort();
		const process = Bun.spawn(["tauri-driver", "--port", String(port)], {
			stdout: "ignore",
			stderr: "ignore",
			env: {
				...Bun.env,
				WAYLAND_DISPLAY: display,
				GDK_BACKEND: "wayland",
				GTK_THEME: theme === "dark" ? "Adwaita:dark" : "Adwaita",
				PASSKY_PROFILE_DIR: profile,
			},
		});
		await Bun.sleep(500);
		const driver = await WebDriver.connect(`http://127.0.0.1:${port}`, application).catch((error) => {
			process.kill();
			throw error;
		});
		await driver.setWindowSize(windowSize.width, windowSize.height);
		await driver.waitFor("return !!document.querySelector('form')");
		return new App(driver, process, profile);
	}

	fill(selector: string, value: string): Promise<unknown> {
		return this.driver.execute(
			"const element = document.querySelector(arguments[0]); element.value = arguments[1]; element.dispatchEvent(new Event('input', { bubbles: true })); return true",
			selector,
			value,
		);
	}

	async button(text: string): Promise<void> {
		const clicked = await this.driver.execute<boolean>(
			"const button = [...document.querySelectorAll('button')].find((candidate) => candidate.textContent.trim() === arguments[0] || candidate.getAttribute('aria-label') === arguments[0]); button?.click(); return !!button",
			text,
		);
		if (!clicked) throw new Error(`No button named ${text}`);
	}

	/** Opens the first row that names the item and has the detail, such as its username or type, but not the excluded text. */
	async row(name: string, detail = "", exclude = "\u0000"): Promise<void> {
		const find = (args: string[]) =>
			`[...document.querySelectorAll('li button')].find((row) => [...row.querySelectorAll('*')].some((part) => part.childElementCount === 0 && part.textContent.trim() === ${args[0]}) && row.textContent.includes(${args[1]}) && !row.textContent.includes(${args[2]}))`;
		const literal = [name, detail, exclude].map((value) => JSON.stringify(value));
		await this.driver.waitFor(`return !!${find(literal)}`);
		await this.driver.execute(`${find(["arguments[0]", "arguments[1]", "arguments[2]"])}.click(); return true`, name, detail, exclude);
	}

	async signIn(url: string): Promise<void> {
		await this.driver.execute(
			"[...document.querySelectorAll('[role=radio]')].find((radio) => radio.textContent.trim().startsWith('Custom')).click(); return true",
		);
		await this.fill("input[name=server]", url);
		await this.fill("input[name=username]", "ziga.zajc");
		await this.fill("input[name=password]", password);
		await this.driver.execute("document.querySelector('form button[type=submit]').click(); return true");
		await this.driver.waitFor("return !!document.querySelector('aside')", 60_000);
	}

	/** Shows the official server instead of the local test server. */
	async useOfficialName(url: string): Promise<void> {
		await this.driver.execute(
			`const local = arguments[0];
			const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
			while (walker.nextNode()) if (walker.currentNode.nodeValue.includes(local)) walker.currentNode.nodeValue = walker.currentNode.nodeValue.replace(local, "eu.passky.org");
			return true`,
			new URL(url).host,
		);
	}

	async size(width: number, height: number): Promise<void> {
		await this.driver.setWindowSize(width, height);
		await Bun.sleep(500);
	}

	private async settle(url: string): Promise<void> {
		await this.useOfficialName(url);
		// The top left corner, so no row or button looks hovered.
		await this.driver.moveMouse(1, 1);
		await Bun.sleep(700);
	}

	/** The whole GNOME window with its title bar and shadow, for Flathub. */
	async window(name: string, url: string): Promise<void> {
		await this.settle(url);
		shell("shot", join(output, `${name}.png`));
		console.log(`flatpak/screenshots/${name}.png`);
	}

	/** Only the page, for the README. */
	async page(name: string, url: string): Promise<void> {
		await this.settle(url);
		await this.driver.screenshot(join(docs, `${name}.png`));
		console.log(`docs/images/${name}.png`);
	}

	/** The vault list in the narrow layout, without an item open. */
	async compactList(): Promise<void> {
		await this.button("Vault");
		await Bun.sleep(300);
		if (await this.driver.execute<boolean>("return !!document.querySelector('article') && document.querySelector('article').offsetParent !== null")) {
			await this.button("Back");
		}
		await this.driver.waitFor("return document.querySelectorAll('ul[role=list] > li').length > 0 && !document.querySelector('article')?.offsetParent");
	}

	async close(): Promise<void> {
		if (this.process.killed) return;
		await this.driver.close();
		await Bun.sleep(300);
		this.process.kill();
		await this.process.exited;
		rmSync(this.profile, { recursive: true, force: true });
	}
}

/** The settings page from top to bottom, in as few pictures as it fits in, at most three. */
async function settingsParts(app: App, url: string, theme: "light" | "dark"): Promise<void> {
	await app.button("Settings");
	await app.driver.waitFor(
		"return [...document.querySelectorAll('section[aria-label=\"Active sessions\"] button')].some((button) => button.textContent.trim() === 'Revoke')",
	);
	await Bun.sleep(500);
	const { viewport, content } = await app.driver.execute<{ viewport: number; content: number }>(
		"const main = document.querySelector('main'); return { viewport: main.clientHeight, content: main.scrollHeight }",
	);
	const parts = Math.ceil(content / viewport);
	if (parts > 3) throw new Error(`The settings page needs ${parts} pictures at ${readmeSize.width}x${readmeSize.height}.`);
	const bottom = content - viewport;
	const positions = parts === 1 ? [0] : parts === 2 ? [0, bottom] : [0, Math.round(bottom / 2), bottom];
	for (const [index, top] of positions.entries()) {
		await app.driver.execute("document.querySelector('main').scrollTop = arguments[0]; return true", top);
		await app.page(`settings-${index + 1}-${theme}`, url);
	}
}

async function inside(): Promise<void> {
	let failed = () => {};
	const open: App[] = [];
	const compositor = Bun.spawn(["gnome-shell", "--headless", "--virtual-monitor", "3840x2400", "--wayland", "--no-x11", "--wayland-display", display], {
		stdout: "ignore",
		stderr: "ignore",
	});
	const server = await startServer();
	try {
		const socket = join(Bun.env.XDG_RUNTIME_DIR ?? "", display);
		for (let attempt = 0; attempt < 100 && !existsSync(socket); attempt += 1) await Bun.sleep(100);
		await Bun.sleep(2000);
		shell("scale", "2");

		await seed(server.url);
		mkdirSync(output, { recursive: true });

		failed = () => shell("shot", join(output, "failed.png"));
		const otpShown = "return /\\d{3} \\d{3}/.test(document.querySelector('article')?.textContent ?? '')";

		for (const theme of ["light", "dark"] as const) {
			const app = await App.open(theme);
			open.push(app);
			await app.signIn(server.url);

			// The README shows each picture in the style of the reader's GitHub theme.
			await app.size(readmeSize.width, readmeSize.height);
			await app.row("github.com", "ziga.zajc", "Passkey");
			await app.driver.waitFor(otpShown);
			await app.page(`vault-${theme}`, server.url);
			await app.button("Sharing");
			await app.row("Rabbit Company");
			await app.driver.waitFor("return document.body.textContent.includes('rabbitpay.net')");
			await app.page(`sharing-${theme}`, server.url);
			await app.button("Generator");
			await Bun.sleep(500);
			await app.page(`generator-${theme}`, server.url);
			await app.button("Import and export");
			await Bun.sleep(500);
			await app.page(`import-export-${theme}`, server.url);
			await settingsParts(app, server.url, theme);
			await app.size(compactSize.width, compactSize.height);
			await app.compactList();
			await app.page(`compact-${theme}`, server.url);

			// Flathub: the default style first, then the dark style.
			await app.size(windowSize.width, windowSize.height);
			await app.button("Vault");
			await app.row("github.com", "ziga.zajc", "Passkey");
			await app.driver.waitFor(otpShown);
			if (theme === "light") {
				await app.window("vault", server.url);
			} else {
				await app.button("Sharing");
				await app.row("Rabbit Company");
				await app.driver.waitFor("return document.body.textContent.includes('rabbitpay.net')");
				await app.window("sharing", server.url);
				await app.button("Vault");
				await app.row("Deploy server");
				await app.driver.waitFor("return document.body.textContent.includes('SHA256:')");
				await app.window("ssh-key", server.url);
				await app.button("Generator");
				await Bun.sleep(500);
				await app.window("generator", server.url);
				await app.size(compactWindowSize.width, compactWindowSize.height);
				await app.compactList();
				await app.window("compact", server.url);
			}
			await app.close();
		}
	} catch (error) {
		failed();
		throw error;
	} finally {
		for (const app of open) await app.close().catch(() => undefined);
		await server.stop();
		compositor.kill();
		await compositor.exited;
	}
}

if (process.argv.includes("--inside")) {
	await inside();
} else {
	run(["bun", "run", "build"]);
	run(["cargo", "build", "--manifest-path", "src-tauri/Cargo.toml"]);
	const settings = mkdtempSync(join(tmpdir(), "passky-screenshots-config-"));
	try {
		const result = Bun.spawnSync(["dbus-run-session", "--", process.execPath, import.meta.path, "--inside"], {
			cwd: root,
			stdout: "inherit",
			stderr: "pipe",
			// Default GNOME settings, not yours.
			env: { ...Bun.env, GSETTINGS_BACKEND: "memory", XDG_CONFIG_HOME: settings },
		});
		if (result.exitCode !== 0) {
			// The session's own services are noisy, so only the script's error is shown.
			const errors = result.stderr
				.toString()
				.split("\n")
				.filter((line) => !/dbus-daemon|^\s*$|WARNING|Message:/.test(line));
			throw new Error(`Taking the screenshots failed:\n${errors.slice(-30).join("\n")}`);
		}
	} finally {
		rmSync(settings, { recursive: true, force: true });
	}
}
