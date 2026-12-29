import { describe, expect, test } from "bun:test";

import { checkOnReturn, nextPollDelay, RETURN_CHECK_AFTER } from "../src/core/poll.ts";

describe("vault check timing", () => {
	test("waits a random 15 to 30 seconds", () => {
		expect(nextPollDelay(() => 0)).toBe(15_000);
		expect(nextPollDelay(() => 0.999_999)).toBe(29_999);
	});

	test("checks on return only when the last check was a few seconds ago", () => {
		expect(checkOnReturn(0, 1_000_000)).toBe(true);
		expect(checkOnReturn(1_000_000, 1_000_000 + RETURN_CHECK_AFTER - 1)).toBe(false);
		expect(checkOnReturn(1_000_000, 1_000_000 + RETURN_CHECK_AFTER)).toBe(true);
	});
});
