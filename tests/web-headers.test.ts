import { describe, expect, test } from "bun:test";

import { contentSecurityPolicy, webHeaders } from "../scripts/build.ts";

describe("the web vault headers", () => {
	const headers = webHeaders();

	test("apply to every path", () => {
		expect(headers.split("\n")[0]).toBe("/*");
	});

	test("keep other sites from framing the vault", () => {
		expect(headers).toContain(`Content-Security-Policy: ${contentSecurityPolicy}; frame-ancestors 'none'`);
		expect(headers).toContain("X-Frame-Options: DENY");
	});

	test("allow security keys only on the vault itself", () => {
		expect(headers).toContain("publickey-credentials-get=(self)");
		expect(headers).toContain("publickey-credentials-create=(self)");
	});

	test("indent every header under the path", () => {
		for (const line of headers.trim().split("\n").slice(1)) expect(line).toMatch(/^ {2}[A-Za-z-]+: \S/);
	});
});
