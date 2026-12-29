import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import type { Account } from "../../src/core/account.ts";
import { sha1Hex, type BreachLookup } from "../../src/core/breach.ts";
import { register } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import { breachScanRunning } from "../../src/ui/breaches.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

const fast = { memory: 19_456, iterations: 2, parallelism: 1 };
setDefaultTimeout(30_000);

let server: Awaited<ReturnType<typeof startServer>>;
let account: Account;
let root: HTMLElement;
let counter = 0;

const row = (name: string) => [...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")].find((item) => item.textContent?.includes(name));
const overviewLine = (name: string) => [...root.querySelectorAll<HTMLButtonElement>("section button")].find((item) => item.textContent?.startsWith(name));

async function until(check: () => boolean, timeout = 10_000): Promise<void> {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeout) throw new Error("timed out");
		await Bun.sleep(5);
	}
}

/** A Have I Been Pwned that knows only "Secret-1", and remembers what it was asked. */
async function fakeService() {
	const hash = await sha1Hex("Secret-1");
	const asked: string[] = [];
	const lookup: BreachLookup = async (prefix) => {
		asked.push(prefix);
		return new Response(prefix === hash.slice(0, 5) ? `${hash.slice(5)}:7\r\n${"0".repeat(35)}:0` : `${"0".repeat(35)}:0`);
	};
	return { lookup, asked };
}

async function start(lookup: BreachLookup | null): Promise<void> {
	root = document.createElement("div");
	document.body.replaceChildren(root);
	const context = await startApp(root, testPlatform({ breachLookup: lookup }), "10.0.0");
	context.setAccount(account);
	context.show({ name: "main", section: "vault" });
	await until(() => row("burrowgate.org") !== undefined);
}

beforeAll(async () => {
	if (serverMissing) return;
	server = await startServer();
});

afterAll(async () => {
	if (serverMissing) return;
	await server.stop();
});

beforeEach(async () => {
	if (serverMissing) return;
	counter += 1;
	account = await register(
		server.url,
		`breaches${counter}`,
		`breaches${counter}@example.com`,
		"correct horse battery staple",
		{ pins: new KdfPins(memoryStore()), securityKeys: null },
		fast,
	);
	await account.import([
		emptyEntry({ website: "burrowgate.org", username: "ana", password: "Secret-1" }),
		emptyEntry({ website: "lanternfold.net", username: "ana", password: "Secret-1" }),
		emptyEntry({ website: "quillmoor.com", username: "ana", password: "Another-Secret-2" }),
	]);
});

describe.skipIf(serverMissing)("breached passwords", () => {
	test("are found in the background, listed in the security check and named on the item", async () => {
		const service = await fakeService();
		await start(service.lookup);

		await until(() => overviewLine("Breached passwords")?.textContent?.includes("2") === true);
		await until(() => root.querySelector("[role=status]") === null);
		// One question per hash start, and the same password is asked about once.
		expect(service.asked).toHaveLength(2);
		expect(service.asked.every((prefix) => prefix.length === 5)).toBe(true);

		overviewLine("Breached passwords")!.click();
		await until(() => row("quillmoor.com") === undefined);
		expect(row("burrowgate.org")).toBeDefined();
		expect(row("lanternfold.net")).toBeDefined();

		row("burrowgate.org")!.click();
		await until(() => root.querySelector("[data-breached]") !== null);
		expect(root.querySelector("[data-breached]")!.textContent).toContain("found in known data breaches");
	});

	test("are forgotten when the vault locks, and not asked about again after it opens", async () => {
		const service = await fakeService();
		await start(service.lookup);
		await until(() => account.breaches.size === 2);

		await until(() => root.querySelector("[role=status]") === null);
		const asked = service.asked.length;

		account.lock();
		expect(account.breaches.size).toBe(0);

		// Opening the vault again shows the results without asking again, as the items did not change.
		await account.unlock("correct horse battery staple");
		await start(service.lookup);
		await until(() => overviewLine("Breached passwords")?.textContent?.includes("2") === true);
		expect(service.asked).toHaveLength(asked);
	});

	test("stop being checked the moment the vault locks, without waiting for the service", async () => {
		let waiting: AbortSignal | undefined;
		// A service that never answers: only the signal ends the question.
		const lookup: BreachLookup = (_prefix, signal) =>
			new Promise((_resolve, reject) => {
				waiting = signal;
				signal.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError")), { once: true });
			});
		await start(lookup);
		await until(() => waiting !== undefined);
		expect(root.querySelector("[role=status]")).not.toBeNull();

		account.lock();
		expect(waiting!.aborted).toBe(true);
		await until(() => !breachScanRunning(account));
		expect(account.breaches.size).toBe(0);

		// It was stopped, not failed, so the next unlock checks again at once.
		const service = await fakeService();
		await account.unlock("correct horse battery staple");
		await start(service.lookup);
		await until(() => overviewLine("Breached passwords")?.textContent?.includes("2") === true);
	});

	test("are not checked when the check is turned off", async () => {
		const service = await fakeService();
		root = document.createElement("div");
		document.body.replaceChildren(root);
		const store = memoryStore({ settings: JSON.stringify({ breachCheck: false }) });
		const context = await startApp(root, testPlatform({ store, breachLookup: service.lookup }), "10.0.0");
		context.setAccount(account);
		context.show({ name: "main", section: "vault" });
		await until(() => row("burrowgate.org") !== undefined);
		await Bun.sleep(50);

		expect(service.asked).toEqual([]);
		expect(overviewLine("Breached passwords")).toBeUndefined();
	});
});
