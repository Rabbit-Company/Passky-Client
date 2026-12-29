import { afterEach, describe, expect, test } from "bun:test";

import { BREACH_RETRIES, BreachCheckError, breachLookup, checkPasswords, readRange, sha1Hex, type BreachLookup } from "../src/core/breach.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

// SHA-1 of "password" is 5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8.
const PASSWORD_SUFFIX = "1E4C9B93F3F0682250B6CF8331B7EE68FD8";

function fakeService(answers: Record<string, string | Response | Error>) {
	const asked: string[] = [];
	const lookup: BreachLookup = async (prefix) => {
		asked.push(prefix);
		const answer = answers[prefix] ?? "";
		if (answer instanceof Error) throw answer;
		return answer instanceof Response ? answer : new Response(answer);
	};
	return { lookup, asked };
}

const noWait = async () => undefined;

describe("the breach check", () => {
	test("hashes like Have I Been Pwned and reads its answers without the padding", async () => {
		expect(await sha1Hex("password")).toBe("5BAA6" + PASSWORD_SUFFIX);
		const counts = readRange(`${PASSWORD_SUFFIX}:10434004\r\n${"0".repeat(35)}:0\r\nbroken\r\n${"a".repeat(35)}:3`);
		expect([...counts]).toEqual([
			[PASSWORD_SUFFIX, 10434004],
			["A".repeat(35), 3],
		]);
	});

	test("sends only the start of the hash, padded, with no cookies, no referrer and nothing cached", async () => {
		const requests: { url: string; init: RequestInit }[] = [];
		globalThis.fetch = (async (url: string, init: RequestInit) => {
			requests.push({ url, init });
			return new Response("");
		}) as typeof fetch;

		await breachLookup("5BAA6", new AbortController().signal);
		expect(requests[0]!.url).toBe("https://api.pwnedpasswords.com/range/5BAA6");
		expect(requests[0]!.init).toMatchObject({ headers: { "Add-Padding": "true" }, credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" });
	});

	test("asks once per hash start, one at a time, and only about passwords with no result yet", async () => {
		const service = fakeService({ "5BAA6": `${PASSWORD_SUFFIX}:42` });
		const results = new Map([["checked before", 0]]);
		let changes = 0;
		await checkPasswords(["password", "password", "checked before", "", "a far longer and unusual passphrase"], results, {
			lookup: service.lookup,
			signal: new AbortController().signal,
			wait: noWait,
			changed: () => changes++,
		});

		expect(service.asked).toHaveLength(2);
		expect(service.asked[0]).toBe("5BAA6");
		expect(service.asked.every((prefix) => /^[0-9A-F]{5}$/.test(prefix))).toBe(true);
		expect(results.get("password")).toBe(42);
		expect(results.get("a far longer and unusual passphrase")).toBe(0);
		expect(changes).toBe(2);

		await checkPasswords(["password"], results, { lookup: service.lookup, signal: new AbortController().signal, wait: noWait });
		expect(service.asked).toHaveLength(2);
	});

	test("waits when the service asks, and stops for now when it keeps asking or can not be reached", async () => {
		const waits: number[] = [];
		const wait = async (milliseconds: number) => void waits.push(milliseconds);
		let busy = 1;
		const lookup: BreachLookup = async () =>
			busy-- > 0 ? new Response("", { status: 429, headers: { "Retry-After": "3" } }) : new Response(`${PASSWORD_SUFFIX}:1`);
		const results = new Map<string, number>();
		await checkPasswords(["password"], results, { lookup, signal: new AbortController().signal, wait, pause: 0 });
		expect(waits).toEqual([3000]);
		expect(results.get("password")).toBe(1);

		const tooBusy: BreachLookup = async () => new Response("", { status: 429, headers: { "Retry-After": "3600" } });
		waits.length = 0;
		await expect(checkPasswords(["other"], results, { lookup: tooBusy, signal: new AbortController().signal, wait })).rejects.toBeInstanceOf(BreachCheckError);
		expect(waits).toEqual(Array(BREACH_RETRIES).fill(60_000));
		expect(results.has("other")).toBe(false);

		const offline = fakeService({ "5BAA6": new TypeError("Failed to fetch") });
		await expect(
			checkPasswords(["password", "x"], new Map(), { lookup: offline.lookup, signal: new AbortController().signal, wait: noWait }),
		).rejects.toBeInstanceOf(BreachCheckError);
	});

	test("saves nothing once the vault locked or the check was stopped", async () => {
		const service = fakeService({ "5BAA6": `${PASSWORD_SUFFIX}:42` });
		const results = new Map<string, number>();
		let locked = false;
		const lookup: BreachLookup = async (prefix, signal) => {
			locked = true;
			return service.lookup(prefix, signal);
		};
		await checkPasswords(["password", "another"], results, { lookup, signal: new AbortController().signal, stopped: () => locked, wait: noWait });
		expect(results.size).toBe(0);
		expect(service.asked).toHaveLength(1);

		const controller = new AbortController();
		controller.abort();
		await checkPasswords(["password"], results, { lookup: service.lookup, signal: controller.signal, wait: noWait });
		expect(results.size).toBe(0);
		expect(service.asked).toHaveLength(1);
	});
});
