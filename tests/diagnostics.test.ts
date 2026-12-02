import { describe, expect, setDefaultTimeout, test } from "bun:test";

import { diagnosticChecks, report, runCheck, SkipCheck, summarize, type Check, type DiagnosticsInfo } from "../src/core/diagnostics.ts";
import { ErrorCode, PasskyApiError, PasskyError } from "@rabbit-company/passky-api";

import { clearErrors, loggedErrors, recentErrors, recordError, shareErrors, type StoredError } from "../src/core/error-log.ts";

setDefaultTimeout(30_000);

const info: DiagnosticsInfo = {
	version: "10.0.0",
	build: "web",
	platform: "web",
	server: "https://eu.passky.org",
	language: "en (setting: system)",
	theme: "system",
	layout: "full",
};

// Tests run from the sources, where argon2id_worker.js is not next to the bundle as it is in a build.
const needsBuild = new Set(["Argon2id in a Web Worker"]);

describe("diagnostic checks", () => {
	test.each(
		diagnosticChecks()
			.filter((check) => !needsBuild.has(check.name))
			.map((check) => [check.name, check] as const),
	)("%s gets the known answers", async (_name, check) => {
		const result = await runCheck(check);
		expect([result.status, result.detail]).toEqual(["pass", ""]);
	});

	test("have unique names", () => {
		const names = diagnosticChecks().map((check) => check.name);
		expect(new Set(names).size).toBe(names.length);
	});

	test("report a wrong answer, a missing feature and a timing", async () => {
		const failing: Check = {
			group: "Test",
			name: "fails",
			run: async () => {
				throw new TypeError("bad output");
			},
		};
		const skipped: Check = {
			group: "Test",
			name: "skips",
			run: async () => {
				throw new SkipCheck("not here");
			},
		};
		const passing: Check = { group: "Test", name: "passes", run: async () => "with a note" };

		const results = [await runCheck(failing), await runCheck(skipped), await runCheck(passing)];

		expect(results.map((result) => [result.status, result.detail])).toEqual([
			["fail", "TypeError: bad output"],
			["skip", "not here"],
			["pass", "with a note"],
		]);
		expect(results.every((result) => result.ms >= 0)).toBe(true);
		expect(summarize(results)).toEqual({ pass: 1, fail: 1, skip: 1 });
	});
});

describe("the report", () => {
	test("lists the device, the features, every check and recent errors", async () => {
		const check: Check = {
			group: "Test",
			name: "fails",
			run: async () => {
				throw new Error("expected 1, got 2");
			},
		};
		const text = report(info, [await runCheck(check)], ["2026-12-02T10:00:00.000Z Network error"], new Date("2026-12-02T10:30:00Z"));

		expect(text).toStartWith("Passky diagnostics\nCreated: 2026-12-02T10:30:00.000Z\n");
		expect(text).toContain("Passky version: 10.0.0\nBuild: web\nPlatform: web\nServer: https://eu.passky.org\n");
		expect(text).toContain("== Features\nSecure context: ");
		expect(text).toContain("WebAssembly: yes");
		expect(text).toMatch(/== Checks \(0 passed, 1 failed, 0 skipped\)\n\[FAIL\] Test \| fails \(\d+ ms\): expected 1, got 2\n/);
		expect(text).toEndWith("== Recent errors\n2026-12-02T10:00:00.000Z Network error\n");
	});

	test("says when there were no errors", () => {
		expect(report(info, [], [])).toContain("== Recent errors\nnone\n");
	});
});

describe("the error log", () => {
	test("keeps the last fifty errors, shortened", async () => {
		await clearErrors();
		for (let index = 0; index < 55; index++) recordError(new RangeError(`error ${index}`), { now: new Date(Date.UTC(2026, 11, 2, 10, 0, index)) });
		recordError("x".repeat(800), { now: new Date("2026-12-02T11:00:00Z") });

		const errors = await recentErrors();
		expect(errors).toHaveLength(50);
		expect(errors[0]).toBe("2026-12-02T10:00:06.000Z RangeError: error 6");
		expect(errors.at(-1)).toBe(`2026-12-02T11:00:00.000Z ${"x".repeat(500)}`);
	});

	test("says where an error happened and keeps its code, status and field", async () => {
		await clearErrors();
		const now = new Date("2026-12-02T12:00:00Z");
		recordError(new PasskyError(ErrorCode.INVALID_ENTRY_USERNAME), { where: "Saving a passkey", now });
		recordError(new PasskyApiError("VALIDATION_FAILED", "Invalid field", 400, { field: "data" }), { now });

		expect(await recentErrors()).toEqual([
			expect.stringMatching(/^2026-12-02T12:00:00\.000Z Saving a passkey: PasskyError: .+ \| code INVALID_ENTRY_USERNAME$/),
			"2026-12-02T12:00:00.000Z PasskyApiError: Invalid field | code VALIDATION_FAILED | HTTP 400 | field data",
		]);
		expect((await loggedErrors())[0]!.where).toBe("Saving a passkey");

		await clearErrors();
		expect(await recentErrors()).toEqual([]);
	});

	test("shares errors with the other windows through the store", async () => {
		await clearErrors();
		recordError(new Error("before sharing"), { now: new Date("2026-12-02T09:00:00Z") });
		let memory: unknown = [{ time: "2026-12-02T10:00:00.000Z", where: "Saving a passkey", message: "from the passkey window" }, { nonsense: true }];
		shareErrors({ read: async () => structuredClone(memory), write: async (entries: StoredError[]) => void (memory = structuredClone(entries)) });
		try {
			recordError(new Error("from this window"), { now: new Date("2026-12-02T11:00:00Z") });
			recordError(new Error("right after"), { now: new Date("2026-12-02T11:00:01Z") });

			expect(await recentErrors()).toEqual([
				"2026-12-02T09:00:00.000Z before sharing",
				"2026-12-02T10:00:00.000Z Saving a passkey: from the passkey window",
				"2026-12-02T11:00:00.000Z from this window",
				"2026-12-02T11:00:01.000Z right after",
			]);
			expect(memory).toHaveLength(4);

			await clearErrors();
			expect(memory).toEqual([]);
		} finally {
			shareErrors(null);
		}
	});
});
