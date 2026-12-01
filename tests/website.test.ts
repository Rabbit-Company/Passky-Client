import { describe, expect, test } from "bun:test";

import {
  hostname,
  initials,
  normalizeWebsite,
  websiteUrl,
} from "../src/core/website.ts";

describe("normalizeWebsite", () => {
  test.each([
    ["https://www.passky.org/", "passky.org"],
    ["http://passky.org//", "passky.org"],
    ["  WWW.Passky.org/login  ", "Passky.org/login"],
    ["android://com.example.app", "com.example.app"],
    ["My Bank", "My-Bank"],
  ])("%p becomes %p", (input, expected) => {
    expect(normalizeWebsite(input)).toBe(expected);
  });
});

describe("hostname", () => {
  test.each([
    ["passky.org", "passky.org"],
    ["https://accounts.google.com/signin?x=1", "accounts.google.com"],
    ["Example.COM:8443/path", "example.com"],
    ["192.168.1.1", "192.168.1.1"],
  ])("finds the host in %p", (input, expected) => {
    expect(hostname(input)).toBe(expected);
  });

  test.each([
    "My-Bank",
    "localhost",
    "x'onerror='alert(1)'",
    "<img src=x>",
    "javascript:alert(1)",
    "",
  ])("has none for %p", (input) => {
    expect(hostname(input)).toBeNull();
  });
});

describe("websiteUrl", () => {
  test("only builds https links for real hosts", () => {
    expect(websiteUrl("passky.org/login")).toBe("https://passky.org/login");
    expect(websiteUrl("http://example.com:8080/a")).toBe(
      "https://example.com:8080/a",
    );
    expect(websiteUrl("javascript:alert(1)")).toBeNull();
    expect(websiteUrl("My Bank")).toBeNull();
  });
});

describe("initials", () => {
  test("uses the first letter of the name", () => {
    expect(initials("www.passky.org")).toBe("P");
    expect(initials("accounts.google.com")).toBe("G");
    expect(initials("My-Bank")).toBe("M");
    expect(initials("")).toBe("?");
  });
});
