import { describe, expect, test } from "bun:test";
import { WebAuthn } from "@rabbit-company/webauthn";

import {
  PasskeyError,
  createPasskey,
  matchingPasskeys,
  rpIdFor,
  signPasskey,
} from "../src/core/passkey.ts";

const origin = "https://login.example.com";
const site = new WebAuthn({
  rpId: "example.com",
  rpName: "Example",
  origins: [origin],
});

async function registered() {
  const { options, challenge } = site.registrationOptions({
    user: {
      id: "alice-handle",
      name: "alice@example.com",
      displayName: "Alice",
    },
    userVerification: "required",
    residentKey: "required",
  });
  const created = await createPasskey(options, origin);
  const credential = await site.verifyRegistration(created.response, {
    challenge,
    userVerification: "required",
  });
  return { created, credential };
}

describe("passkeys created by Passky", () => {
  test("are accepted by a WebAuthn relying party", async () => {
    const { created, credential } = await registered();

    expect(credential.id).toBe(created.passkey.credentialId);
    expect(credential.algorithm).toBe(-7);
    expect(credential.userVerified).toBe(true);
    expect(credential.backupEligible).toBe(true);
    expect(created.passkey).toMatchObject({
      rpId: "example.com",
      userName: "alice@example.com",
      userDisplayName: "Alice",
    });
  });

  test("sign in again and again with a valid signature", async () => {
    const { created, credential } = await registered();

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const { options, challenge } = site.authenticationOptions({
        allowCredentials: [{ id: credential.id }],
        userVerification: "required",
      });
      const assertion = await signPasskey(created.passkey, options, origin);
      const result = await site.verifyAuthentication(assertion, {
        challenge,
        credential: {
          id: credential.id,
          publicKey: credential.publicKey,
          signCount: credential.signCount,
        },
        userVerification: "required",
      });
      expect(result.credentialId).toBe(credential.id);
      expect(result.userVerified).toBe(true);
    }
  });

  test("are refused by the site for another challenge or origin", async () => {
    const { created, credential } = await registered();
    const { options } = site.authenticationOptions({
      allowCredentials: [{ id: credential.id }],
    });
    const assertion = await signPasskey(created.passkey, options, origin);
    const stored = {
      id: credential.id,
      publicKey: credential.publicKey,
      signCount: credential.signCount,
    };

    const other = site.authenticationOptions({
      allowCredentials: [{ id: credential.id }],
    });
    await expect(
      site.verifyAuthentication(assertion, {
        challenge: other.challenge,
        credential: stored,
      }),
    ).rejects.toThrow();

    const elsewhere = await signPasskey(
      created.passkey,
      { ...options, rpId: "example.com" },
      "https://evil.example.com",
    );
    const strict = new WebAuthn({
      rpId: "example.com",
      rpName: "Example",
      origins: [origin],
    });
    await expect(
      strict.verifyAuthentication(elsewhere, {
        challenge: options.challenge,
        credential: stored,
      }),
    ).rejects.toThrow();
  });

  test("never reuse the key of another passkey", async () => {
    const first = await registered();
    const second = await registered();
    expect(second.created.passkey.credentialId).not.toBe(
      first.created.passkey.credentialId,
    );
    expect(second.created.passkey.privateKey).not.toBe(
      first.created.passkey.privateKey,
    );
  });

  test("refuse a credential the site already knows", async () => {
    const { created } = await registered();
    const { options } = site.registrationOptions({
      user: { id: "alice-handle", name: "alice@example.com" },
      excludeCredentials: [{ id: created.passkey.credentialId }],
    });
    await expect(
      createPasskey(options, origin, [created.passkey]),
    ).rejects.toMatchObject({ problem: "excluded" });
  });

  test("need an algorithm Passky supports", async () => {
    const { options } = site.registrationOptions({
      user: { id: "bob", name: "bob" },
    });
    await expect(
      createPasskey(
        { ...options, pubKeyCredParams: [{ type: "public-key", alg: -8 }] },
        origin,
      ),
    ).rejects.toBeInstanceOf(PasskeyError);
  });
});

describe("choosing which passkeys a site may use", () => {
  test("only the site and its parent domains, over https", () => {
    expect(rpIdFor("https://login.example.com", "example.com")).toBe(
      "example.com",
    );
    expect(rpIdFor("https://login.example.com", undefined)).toBe(
      "login.example.com",
    );
    expect(rpIdFor("http://localhost:3000", undefined)).toBe("localhost");

    for (const [pageOrigin, rpId] of [
      ["https://example.com", "other.com"],
      ["https://example.com", "com"],
      ["https://notexample.com", "example.com"],
      ["http://example.com", "example.com"],
      ["https://192.168.1.10", "192.168.1.10"],
      ["https://example.com/path", "example.com"],
    ] as const) {
      expect(() => rpIdFor(pageOrigin, rpId)).toThrow(PasskeyError);
    }
  });

  test("matches the allowed credentials or every passkey of the site", async () => {
    const { created } = await registered();
    const other = { ...created.passkey, credentialId: "other-id" };
    const foreign = {
      ...created.passkey,
      rpId: "another.com",
      credentialId: "foreign-id",
    };
    const all = [created.passkey, other, foreign];

    expect(
      matchingPasskeys(
        all,
        { challenge: "AAAA", rpId: "example.com" },
        origin,
      ).map((passkey) => passkey.credentialId),
    ).toEqual([created.passkey.credentialId, "other-id"]);
    expect(
      matchingPasskeys(
        all,
        {
          challenge: "AAAA",
          rpId: "example.com",
          allowCredentials: [{ id: "other-id" }],
        },
        origin,
      ).map((passkey) => passkey.credentialId),
    ).toEqual(["other-id"]);
  });
});
