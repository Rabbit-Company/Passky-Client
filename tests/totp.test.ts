import { describe, expect, test } from "bun:test";

import { otpCode, parseOtp } from "../src/core/totp.ts";

const sha1 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const sha256 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA";
const sha512 =
  "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA";

describe("otpCode", () => {
  test.each([
    [sha1, "SHA1", 59, "94287082"],
    [sha1, "SHA1", 1111111109, "07081804"],
    [sha1, "SHA1", 1234567890, "89005924"],
    [sha1, "SHA1", 2000000000, "69279037"],
    [sha256, "SHA256", 59, "46119246"],
    [sha512, "SHA512", 59, "90693936"],
  ])(
    "matches the RFC 6238 vector for %s %s at %d",
    async (secret, algorithm, seconds, expected) => {
      const settings = parseOtp(
        `otpauth://totp/Test?secret=${secret}&digits=8&algorithm=${algorithm}`,
      )!;

      expect((await otpCode(settings, seconds * 1000)).code).toBe(expected);
    },
  );

  test("reports the seconds left in the current period", async () => {
    const settings = parseOtp(sha1)!;

    expect((await otpCode(settings, 59_000)).remaining).toBe(1);
    expect((await otpCode(settings, 60_000)).remaining).toBe(30);
  });
});

describe("parseOtp", () => {
  test("reads a full otpauth link", () => {
    expect(
      parseOtp(
        "otpauth://totp/Passky:me%40passky.org?secret=JBSWY3DPEHPK3PXP&issuer=Passky&digits=8&period=60&algorithm=SHA256",
      ),
    ).toEqual({
      secret: "JBSWY3DPEHPK3PXP",
      digits: 8,
      period: 60,
      algorithm: "SHA-256",
      issuer: "Passky",
      account: "me@passky.org",
    });
  });

  test("accepts a plain key with spaces, dashes, padding and lower case", () => {
    expect(parseOtp(" jbsw y3dp-ehpk 3pxp== ")).toMatchObject({
      secret: "JBSWY3DPEHPK3PXP",
      digits: 6,
      period: 30,
      algorithm: "SHA-1",
    });
  });

  test("takes the issuer from the label when the parameter is missing", () => {
    expect(
      parseOtp("otpauth://totp/GitHub:octocat?secret=JBSWY3DPEHPK3PXP"),
    ).toMatchObject({ issuer: "GitHub", account: "octocat" });
  });

  test.each([
    "",
    "not a secret",
    "JBSWY3DP",
    "JBSWY3DPEHPK3PX1",
    "otpauth://hotp/Test?secret=JBSWY3DPEHPK3PXP&counter=1",
    "otpauth://totp/Test",
    "otpauth://totp/Test?secret=JBSWY3DPEHPK3PXP&digits=4",
    "otpauth://totp/Test?secret=JBSWY3DPEHPK3PXP&period=0",
    "otpauth://totp/Test?secret=JBSWY3DPEHPK3PXP&algorithm=MD5",
    "https://evil.example/?secret=JBSWY3DPEHPK3PXP",
  ])("rejects %p", (input) => {
    expect(parseOtp(input)).toBeNull();
  });
});
