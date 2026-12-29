import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { PasskyApiError, emptyEntry } from "@rabbit-company/passky-api";

import type { Account } from "../../src/core/account.ts";
import { register } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { lockedSnapshot, snapshotKeys } from "../../src/core/snapshot-lock.ts";
import type { AccountSnapshot } from "../../src/core/snapshot.ts";
import { BiometricError, type BiometricMethod, type BiometricProgress, type Biometrics, type SessionStore } from "../../src/platform/platform.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

const fast = { memory: 19_456, iterations: 2, parallelism: 1 };
const password = "correct horse battery staple";
const day = 24 * 60 * 60 * 1000;

setDefaultTimeout(30_000);

let server: Awaited<ReturnType<typeof startServer>>;
let counter = 0;
let root: HTMLElement;
let context: Context;
let fake: ReturnType<typeof fakeBiometrics>;

function fakeBiometrics(options: { enrolled?: boolean; method?: BiometricMethod } = {}) {
	let stored: { locked: unknown; keys: unknown; expiresAt: number } | null = null;
	let finger: ((reason: string | null) => void) | null = null;
	let now = Date.now();
	const calls: string[] = [];
	const unlockable = () => stored !== null && stored.keys !== null && now < stored.expiresAt;

	const scan = async (onProgress: (progress: BiometricProgress) => void) => {
		onProgress({ kind: "touch", attemptsLeft: 3 });
		const reason = await new Promise<string | null>((resolve) => (finger = resolve));
		finger = null;
		if (reason) throw new BiometricError(reason);
	};

	const api: Biometrics = {
		method: options.method ?? "fingerprint",
		status: async () => ({
			available: true,
			enrolled: options.enrolled ?? true,
			method: options.method ?? "fingerprint",
			enabled: stored !== null,
			unlockable: unlockable(),
			expiresAt: stored?.expiresAt ?? null,
		}),
		async enable(snapshot, onProgress) {
			calls.push("enable");
			await scan(onProgress);
			stored = {
				locked: lockedSnapshot(snapshot as AccountSnapshot),
				keys: snapshotKeys(snapshot as AccountSnapshot),
				expiresAt: now + 14 * day,
			};
		},
		async unlock(onProgress, purpose) {
			calls.push(purpose);
			if (!stored) throw new BiometricError("not-enabled");
			if (!unlockable()) throw new BiometricError("expired");
			await scan(onProgress);
			return stored.keys;
		},
		async renew(snapshot) {
			calls.push("renew");
			if (stored)
				stored = {
					...stored,
					keys: snapshotKeys(snapshot as AccountSnapshot),
					expiresAt: now + 14 * day,
				};
		},
		async cancel() {
			calls.push("cancel");
			finger?.("cancelled");
		},
		async disable() {
			calls.push("disable");
			stored = null;
		},
	};

	const session: SessionStore = {
		load: async () => (stored ? { snapshot: stored.locked, lockAt: 0 } : null),
		async save(snapshot) {
			if (!stored) return;
			const keys = snapshotKeys(snapshot as AccountSnapshot);
			stored = {
				...stored,
				locked: lockedSnapshot(snapshot as AccountSnapshot),
				keys: unlockable() ? (keys ?? stored.keys) : null,
			};
		},
		clear: async () => void (stored = null),
	};

	return {
		api,
		session,
		calls,
		get stored() {
			return stored;
		},
		replaceKeys: (keys: unknown) => void (stored = { ...stored!, keys }),
		get scanning() {
			return finger !== null;
		},
		async touch(reason: string | null = null) {
			await until(() => finger !== null);
			finger!(reason);
		},
		travel: (milliseconds: number) => void (now += milliseconds),
	};
}

async function until(check: () => boolean, timeout = 10_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(20);
	}
}

const buttonNamed = (scope: ParentNode, name: string) =>
	[...scope.querySelectorAll<HTMLButtonElement>("button")].find(
		(candidate) => candidate.textContent?.trim() === name || candidate.getAttribute("aria-label") === name,
	);
const openDialog = () => document.querySelector<HTMLDialogElement>("dialog[open]");
const fingerprintButton = () =>
	["fingerprint", "Face ID", "Touch ID"]
		.flatMap((name) => [buttonNamed(root, `Unlock with ${name}`), buttonNamed(root, `Waiting for ${name}`)])
		.find((button) => button !== undefined);
const visible = (element: HTMLElement | undefined) => element !== undefined && !element.hidden && !element.closest("[hidden]");

async function start(biometrics = fakeBiometrics()): Promise<void> {
	fake = biometrics;
	root = document.createElement("div");
	document.body.replaceChildren(root);
	context = await startApp(root, testPlatform({ name: "app", biometrics: fake.api, session: fake.session }), "10.0.0");
}

async function signedIn(): Promise<Account> {
	counter += 1;
	const account = await register(
		server.url,
		`fingeruser${counter}`,
		`finger${counter}@example.com`,
		password,
		{ pins: new KdfPins(memoryStore()), securityKeys: null },
		fast,
	);
	await account.add(
		emptyEntry({
			website: "burrowgate.org",
			username: "octocat",
			password: "Secret-1",
		}),
	);
	context.setAccount(account);
	context.show({ name: "main", section: "vault" });
	return account;
}

async function enable(account: Account): Promise<void> {
	await Promise.all([fake.api.enable(account.snapshot(), () => undefined), fake.touch()]);
	fake.calls.length = 0;
}

async function enabledAndLocked(): Promise<Account> {
	const account = await signedIn();
	await enable(account);
	account.lock();
	context.show({ name: "locked" });
	await until(() => visible(fingerprintButton()));
	return account;
}

beforeAll(async () => {
	if (serverMissing) return;
	server = await startServer();
});

afterAll(async () => {
	if (serverMissing) return;
	await server.stop();
});

beforeEach(() => {
	for (const dialog of document.querySelectorAll("dialog")) dialog.remove();
});

describe.skipIf(serverMissing)("the lock screen", () => {
	test("waits for a finger as soon as it shows and unlocks without renewing the 14 days", async () => {
		await start();
		const account = await enabledAndLocked();
		const expiresAt = fake.stored!.expiresAt;
		await until(() => root.textContent?.includes("Touch the fingerprint sensor.") === true);

		await fake.touch();
		await until(() => root.textContent?.includes("burrowgate.org") === true);
		expect(account.locked).toBe(false);
		expect(fake.calls).toContain("unlock");
		expect(fake.calls).not.toContain("renew");
		expect(fake.stored!.expiresAt).toBe(expiresAt);
	});

	test("starts the next 14 days after the master password", async () => {
		await start();
		await enabledAndLocked();
		fake.travel(3 * day);
		const before = fake.stored!.expiresAt;
		await until(() => fake.scanning);

		const input = root.querySelector<HTMLInputElement>("input[name=password]")!;
		input.value = password;
		root.querySelector("form")!.requestSubmit();

		await until(() => fake.calls.includes("renew"));
		expect(fake.calls).toContain("cancel");
		expect(fake.stored!.expiresAt).toBe(before + 3 * day);
	});

	test("explains a finger that is not recognized and keeps the password ready", async () => {
		await start();
		const account = await enabledAndLocked();
		await fake.touch("no-match");
		await until(() => root.textContent?.includes("Fingerprint not recognized. Use your master password.") === true);
		expect(account.locked).toBe(true);
		expect(visible(fingerprintButton())).toBe(true);
		expect(root.querySelector("input[name=password]")).not.toBeNull();

		fingerprintButton()!.click();
		await fake.touch();
		await until(() => !account.locked);
	});

	test("asks for the master password once the 14 days are over", async () => {
		await start();
		const account = await signedIn();
		await enable(account);
		fake.travel(15 * day);
		account.lock();
		context.show({ name: "locked" });

		await until(() => root.textContent?.includes("Passky asks for it once each time it starts, and every 14 days") === true);
		expect(visible(fingerprintButton())).toBe(false);
	});

	test("puts the fingerprint above the master password", async () => {
		await start();
		await enabledAndLocked();
		const input = root.querySelector<HTMLInputElement>("input[name=password]")!;
		expect(fingerprintButton()!.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	test("starts the Android prompt by itself and keeps it open when the window loses focus", async () => {
		await start(fakeBiometrics({ method: "android" }));
		const account = await signedIn();
		await enable(account);
		account.lock();
		context.show({ name: "locked" });

		await until(() => fake.scanning);
		window.dispatchEvent(new Event("blur"));
		expect(fake.calls).not.toContain("cancel");
		await fake.touch();
		await until(() => !account.locked);
	});

	test("starts Face ID by itself on an iPhone and speaks of Face ID", async () => {
		await start(fakeBiometrics({ method: "face-id" }));
		const account = await signedIn();
		await enable(account);
		account.lock();
		context.show({ name: "locked" });

		await until(() => fake.scanning);
		expect(visible(buttonNamed(root, "Waiting for Face ID"))).toBe(true);
		window.dispatchEvent(new Event("blur"));
		expect(fake.calls).not.toContain("cancel");
		await fake.touch();
		await until(() => !account.locked);
	});

	test("explains that a changed Face ID needs the master password", async () => {
		await start(fakeBiometrics({ method: "face-id" }));
		const account = await enabledAndLocked();
		await until(() => fake.scanning);
		await fake.touch("invalidated");

		await until(() => root.textContent?.includes("Face ID on this device changed.") === true);
		expect(account.locked).toBe(true);
	});

	test("does not mention a Touch ID keyboard on an iPhone", async () => {
		await start(fakeBiometrics({ method: "ios-touch-id" }));
		const account = await enabledAndLocked();
		await until(() => fake.scanning);
		await fake.touch("invalidated");

		await until(() => root.textContent?.includes("The Touch ID fingerprints on this device changed.") === true);
		expect(root.textContent).not.toContain("Mac");
	});

	test("explains that new fingerprints on the device need the master password", async () => {
		await start(fakeBiometrics({ method: "android" }));
		const account = await enabledAndLocked();
		await until(() => fake.scanning);
		await fake.touch("invalidated");

		await until(() => root.textContent?.includes("The fingerprints on this device changed.") === true);
		expect(visible(fingerprintButton())).toBe(false);
		expect(account.locked).toBe(true);
		expect(root.querySelector("input[name=password]")).not.toBeNull();
	});

	test("speaks of Windows Hello on Windows", async () => {
		await start(fakeBiometrics({ method: "windows-hello" }));
		const account = await signedIn();
		await enable(account);
		account.lock();
		context.show({ name: "locked" });

		await until(() => visible(buttonNamed(root, "Unlock with Windows Hello")));
		await Bun.sleep(50);
		expect(fake.scanning).toBe(false);

		buttonNamed(root, "Unlock with Windows Hello")!.click();
		await until(() => root.textContent?.includes("Confirm it is you with Windows Hello.") === true);
		window.dispatchEvent(new Event("blur"));
		expect(fake.calls).not.toContain("cancel");
		await fake.touch();
		await until(() => !account.locked);

		context.show({ name: "main", section: "settings" });
		await until(() => root.textContent?.includes("Use Windows Hello instead of the master password.") === true);
		expect(root.querySelector("[role=switch][aria-label='Unlock with Windows Hello']")).not.toBeNull();
	});

	test("speaks of Touch ID on macOS and waits for the button", async () => {
		await start(fakeBiometrics({ method: "touch-id" }));
		const account = await signedIn();
		await enable(account);
		account.lock();
		context.show({ name: "locked" });

		await until(() => visible(buttonNamed(root, "Unlock with Touch ID")));
		await Bun.sleep(50);
		expect(fake.scanning).toBe(false);

		buttonNamed(root, "Unlock with Touch ID")!.click();
		await until(() => root.textContent?.includes("Place your finger on Touch ID.") === true);
		window.dispatchEvent(new Event("blur"));
		expect(fake.calls).not.toContain("cancel");
		await fake.touch();
		await until(() => !account.locked);

		context.show({ name: "main", section: "settings" });
		await until(() => root.textContent?.includes("Use Touch ID instead of the master password.") === true);
		expect(root.querySelector("[role=switch][aria-label='Unlock with Touch ID']")).not.toBeNull();
	});

	test("explains that new Touch ID fingerprints need the master password", async () => {
		await start(fakeBiometrics({ method: "touch-id" }));
		const account = await signedIn();
		await enable(account);
		account.lock();
		context.show({ name: "locked" });
		await until(() => visible(buttonNamed(root, "Unlock with Touch ID")));
		buttonNamed(root, "Unlock with Touch ID")!.click();
		await until(() => fake.scanning);
		await fake.touch("invalidated");

		await until(() => root.textContent?.includes("The Touch ID fingerprints on this Mac changed.") === true);
		expect(visible(buttonNamed(root, "Unlock with Touch ID"))).toBe(false);
		expect(account.locked).toBe(true);
	});

	test("stays as before when fingerprint unlock is off", async () => {
		await start();
		const account = await signedIn();
		account.lock();
		context.show({ name: "locked" });
		await Bun.sleep(50);

		expect(visible(fingerprintButton())).toBe(false);
	});

	test("opens the last vault after a restart", async () => {
		await start();
		await enabledAndLocked();
		const biometrics = fake;

		await start(biometrics);
		await until(() => visible(fingerprintButton()));
		expect(root.textContent).toContain("fingeruser");

		await fake.touch();
		await until(() => root.textContent?.includes("burrowgate.org") === true);
	});

	test("signs out when the server session has ended", async () => {
		await start();
		const account = await enabledAndLocked();
		account.refresh = async () => {
			throw new PasskyApiError("UNAUTHORIZED", "Sign in to continue.", 401);
		};
		await fake.touch();
		await until(() => document.body.textContent?.includes("Your session ended") === true);
		expect(context.account).toBeNull();
		expect(fake.stored).toBeNull();
	});

	test("signing out forgets the fingerprint unlock", async () => {
		await start();
		await enabledAndLocked();

		buttonNamed(root, "Sign out")!.click();
		await until(() => fake.stored === null);
		expect(fake.calls).toContain("cancel");
	});
});

describe.skipIf(serverMissing)("showing card details", () => {
	const number = "4242 4242 4242 4242";
	const shown = () => root.textContent?.includes(number) === true;
	const confirmButton = (name = "Confirm with fingerprint") => buttonNamed(openDialog()!, name);

	async function cardOpen(enabled = true): Promise<Account> {
		const account = await signedIn();
		await account.add(
			emptyEntry({
				website: "Travel card",
				kind: "card",
				data: JSON.stringify({ cardholder: "Ana Novak", number: "4242424242424242", expMonth: "03", expYear: "2031", cvv: "321", pin: "" }),
			}),
		);
		if (enabled) await enable(account);
		context.show({ name: "main", section: "vault" });
		[...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")].find((row) => row.textContent?.includes("Travel card"))!.click();
		await until(() => buttonNamed(root, "Show card details") !== undefined);
		buttonNamed(root, "Show card details")!.click();
		return account;
	}

	function enterPassword(): void {
		openDialog()!.querySelector<HTMLInputElement>("input[name=password]")!.value = password;
		openDialog()!.querySelector("form")!.requestSubmit();
	}

	test.each<BiometricMethod>(["fingerprint", "android", "windows-hello", "touch-id", "face-id", "ios-touch-id"])(
		"needs only a touch with %s",
		async (method) => {
			await start(fakeBiometrics({ method }));
			await cardOpen();
			await until(() => fake.scanning);
			expect(shown()).toBe(false);

			await fake.touch();
			await until(shown);
			expect(openDialog()).toBeNull();
			expect(fake.calls).toContain("confirm");
			expect(fake.calls).not.toContain("unlock");
			expect(fake.calls).not.toContain("renew");
		},
	);

	test("still takes the master password and stops the scan", async () => {
		await start();
		await cardOpen();
		await until(() => fake.scanning);

		enterPassword();
		await until(shown);
		expect(fake.calls).toContain("cancel");
		expect(fake.scanning).toBe(false);
	});

	test("moves on to the master password when the fingerprint is cancelled", async () => {
		await start(fakeBiometrics({ method: "android" }));
		await cardOpen();
		await fake.touch("cancelled");
		await until(() => document.activeElement?.getAttribute("name") === "password");
		expect(shown()).toBe(false);
		expect(visible(confirmButton())).toBe(true);

		enterPassword();
		await until(shown);
	});

	test("stays hidden when the finger is not recognized or the dialog is closed", async () => {
		await start();
		await cardOpen();
		await fake.touch("no-match");
		await until(() => openDialog()?.textContent?.includes("Fingerprint not recognized.") === true);
		expect(shown()).toBe(false);

		confirmButton()!.click();
		await until(() => fake.scanning);
		buttonNamed(openDialog()!, "Cancel")!.click();
		await until(() => !fake.scanning);
		expect(shown()).toBe(false);
	});

	test("refuses a fingerprint that opens other keys", async () => {
		await start();
		await cardOpen();
		await until(() => fake.scanning);
		fake.replaceKeys({ authenticationHash: "0".repeat(128), vaultKey: null });
		await fake.touch();
		await until(() => openDialog()?.textContent?.includes("Your master password changed.") === true);
		expect(shown()).toBe(false);
		expect(visible(confirmButton())).toBe(false);
	});

	test("stays hidden when the vault locks while waiting for a finger", async () => {
		await start(fakeBiometrics({ method: "touch-id" }));
		const account = await cardOpen();
		await until(() => fake.scanning);
		account.lock();
		await fake.touch();
		await Bun.sleep(50);
		expect(shown()).toBe(false);
	});

	test("asks only for the master password while fingerprint unlock is off", async () => {
		await start();
		await cardOpen(false);
		await until(() => document.activeElement?.getAttribute("name") === "password");
		expect(visible(confirmButton())).toBe(false);
		expect(fake.calls).not.toContain("confirm");

		enterPassword();
		await until(shown);
	});

	test("asks only for the master password once the 14 days are over", async () => {
		await start();
		const account = await signedIn();
		await enable(account);
		fake.travel(15 * day);
		await cardOpen(false);
		await until(() => document.activeElement?.getAttribute("name") === "password");
		expect(visible(confirmButton())).toBe(false);
		expect(fake.calls).not.toContain("confirm");

		enterPassword();
		await until(shown);
		expect(fake.calls).toContain("renew");
		expect((await fake.api.status()).unlockable).toBe(true);
	});

	test("does not start the next 14 days after a wrong master password", async () => {
		await start();
		await cardOpen();
		await until(() => fake.scanning);
		openDialog()!.querySelector<HTMLInputElement>("input[name=password]")!.value = "not the master password";
		openDialog()!.querySelector("form")!.requestSubmit();
		await until(() => openDialog()?.textContent?.includes("Master password is incorrect.") === true);
		expect(fake.calls).not.toContain("renew");
		expect(shown()).toBe(false);
	});
});

describe.skipIf(serverMissing)("the fingerprint setting", () => {
	const settingsSwitch = () => root.querySelector<HTMLButtonElement>("[role=switch][aria-label='Unlock with fingerprint']");

	test("turns on after the master password and a fingerprint", async () => {
		await start();
		await signedIn();
		context.show({ name: "main", section: "settings" });
		await until(() => settingsSwitch() !== null);
		expect(settingsSwitch()!.getAttribute("aria-checked")).toBe("false");

		settingsSwitch()!.click();
		const dialog = openDialog()!;
		dialog.querySelector<HTMLInputElement>("input[name=password]")!.value = "not the master password";
		dialog.querySelector("form")!.requestSubmit();
		await until(() => dialog.textContent?.includes("Master password is incorrect.") === true);
		expect(fake.calls).not.toContain("enable");

		dialog.querySelector<HTMLInputElement>("input[name=password]")!.value = password;
		dialog.querySelector("form")!.requestSubmit();
		await until(() => dialog.textContent?.includes("Touch the fingerprint sensor.") === true);
		await fake.touch();
		await until(() => fake.stored !== null);
		expect(fake.stored!.keys).not.toBeNull();
		expect(JSON.stringify(fake.stored!.locked)).not.toContain('authenticationHash":"');

		await until(() => settingsSwitch()?.getAttribute("aria-checked") === "true");
		expect(document.body.textContent).toContain("Fingerprint unlock is on.");
	});

	test("shows why the sensor failed and stays off", async () => {
		await start();
		await signedIn();
		context.show({ name: "main", section: "settings" });
		await until(() => settingsSwitch() !== null);
		settingsSwitch()!.click();
		const dialog = openDialog()!;
		dialog.querySelector<HTMLInputElement>("input[name=password]")!.value = password;
		dialog.querySelector("form")!.requestSubmit();
		await fake.touch("timed-out");
		await until(() => dialog.textContent?.includes("No finger was detected") === true);

		buttonNamed(dialog, "Cancel")!.click();
		await until(() => settingsSwitch()?.getAttribute("aria-checked") === "false");
		expect(fake.stored).toBeNull();
	});

	test("turns off again", async () => {
		await start();
		const account = await signedIn();
		await enable(account);
		context.show({ name: "main", section: "settings" });
		await until(() => settingsSwitch()?.getAttribute("aria-checked") === "true");

		settingsSwitch()!.click();
		await until(() => fake.stored === null);
		await until(() => settingsSwitch()?.getAttribute("aria-checked") === "false");
	});

	test("asks to add a fingerprint first when none is enrolled", async () => {
		await start(fakeBiometrics({ enrolled: false }));
		await signedIn();
		context.show({ name: "main", section: "settings" });

		await until(() => root.textContent?.includes("Add a fingerprint in your system settings") === true);
		expect(settingsSwitch()).toBeNull();
	});
});
