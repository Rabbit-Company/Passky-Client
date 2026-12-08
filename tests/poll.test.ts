import { describe, expect, test } from "bun:test";

import { nextPollDelay } from "../src/core/poll.ts";

describe("vault check timing", () => {
	test("waits a random 30 to 60 seconds", () => {
		expect(nextPollDelay(() => 0)).toBe(30_000);
		expect(nextPollDelay(() => 0.999_999)).toBe(59_999);
	});
});
