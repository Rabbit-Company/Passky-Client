import { describe, expect, test } from "bun:test";

import { rpIdFor } from "../src/core/passkey.ts";
import { isPublicSuffix } from "../src/core/public-suffix.ts";
import { PUBLIC_SUFFIX_VERSION } from "../src/core/public-suffixes.generated.ts";

describe("public suffixes", () => {
  test("cover country, shared hosting and wildcard rules", () => {
    for (const suffix of [
      "com",
      "co.uk",
      "github.io",
      "blogspot.com",
      "s3.amazonaws.com",
      "anything.kobe.jp",
      "xn--55qx5d.cn",
      "Co.UK.",
    ])
      expect(isPublicSuffix(suffix), suffix).toBe(true);
  });

  test("leave real sites and wildcard exceptions alone", () => {
    for (const site of [
      "example.com",
      "bbc.co.uk",
      "alice.github.io",
      "city.kobe.jp",
      "passky.org",
      "vault.passky.org",
    ])
      expect(isPublicSuffix(site), site).toBe(false);
  });

  test("come from a dated copy of the list", () => {
    expect(PUBLIC_SUFFIX_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}/);
  });
});

describe("passkey sites", () => {
  test("may be the page or a parent that is not a public suffix", () => {
    expect(rpIdFor("https://www.bbc.co.uk", "bbc.co.uk")).toBe("bbc.co.uk");
    expect(rpIdFor("https://alice.github.io", undefined)).toBe(
      "alice.github.io",
    );
    expect(rpIdFor("https://www.city.kobe.jp", "city.kobe.jp")).toBe(
      "city.kobe.jp",
    );
    expect(rpIdFor("http://localhost:3000", undefined)).toBe("localhost");
  });

  test("are refused when they name a public suffix", () => {
    for (const [origin, rpId] of [
      ["https://www.bbc.co.uk", "co.uk"],
      ["https://alice.github.io", "github.io"],
      ["https://evil.blogspot.com", "blogspot.com"],
      ["https://bucket.s3.amazonaws.com", "s3.amazonaws.com"],
      ["https://example.com", "com"],
    ] as const) {
      expect(() => rpIdFor(origin, rpId), rpId).toThrow();
    }
  });
});
