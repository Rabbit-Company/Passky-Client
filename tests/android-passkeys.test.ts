import { describe, expect, test } from "bun:test";
import { WebAuthn } from "@rabbit-company/webauthn";

import {
  callerRpId,
  createPasskey,
  signPasskey,
  toBase64Url,
} from "../src/core/passkey.ts";
import {
  androidPasskeyChannel,
  passkeyRequestFrom,
  type AndroidPasskeyBridge,
} from "../src/platform/android-passkeys.ts";

const appOrigin =
  "android:apk-key-hash:3D4lE6kTZmAq0Y9ZqOxQwH3WgVHtPm9U8R8QMkqQ1Ak";

function bridge(found: Awaited<ReturnType<AndroidPasskeyBridge["request"]>>) {
  const calls: string[][] = [];
  const value: AndroidPasskeyBridge = {
    request: async () => found,
    finish: async (json) => void calls.push(["finish", json]),
    cancel: async (name) => void calls.push(["cancel", name]),
  };
  return { value, calls };
}

describe("Android passkey requests", () => {
  test("are turned into Passky requests and refuse broken JSON", () => {
    const create = passkeyRequestFrom(
      "create",
      JSON.stringify({
        rp: { id: "example.com", name: "Example" },
        user: { id: "dXNlcg", name: "ana", displayName: "Ana" },
        challenge: "Y2hhbGxlbmdl",
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        excludeCredentials: [{ id: "abc", type: "public-key" }],
      }),
    );
    expect(create).toEqual({
      kind: "create",
      options: {
        rp: { id: "example.com", name: "Example" },
        user: { id: "dXNlcg", name: "ana", displayName: "Ana" },
        challenge: "Y2hhbGxlbmdl",
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        excludeCredentials: [{ id: "abc" }],
      },
    });

    expect(
      passkeyRequestFrom(
        "get",
        JSON.stringify({
          rpId: "example.com",
          challenge: "Y2hhbGxlbmdl",
          allowCredentials: [{ id: "abc" }],
        }),
      ),
    ).toEqual({
      kind: "get",
      options: {
        rpId: "example.com",
        challenge: "Y2hhbGxlbmdl",
        allowCredentials: [{ id: "abc" }],
      },
    });

    for (const [kind, json] of [
      ["get", "{"],
      ["get", "[]"],
      ["get", JSON.stringify({ rpId: 5, challenge: "x" })],
      ["create", JSON.stringify({ challenge: "x" })],
      ["delete", JSON.stringify({ challenge: "x" })],
    ]) {
      expect(passkeyRequestFrom(kind, json)).toBeNull();
    }
  });

  test("send the answer back to Android or cancel it", async () => {
    const ok = bridge({
      kind: "get",
      requestJson: JSON.stringify({
        rpId: "example.com",
        challenge: "Y2hhbGxlbmdl",
      }),
      origin: "https://example.com",
      clientDataHash: null,
    });
    const channel = (await androidPasskeyChannel(ok.value))!;
    expect(await channel.load()).toMatchObject({
      origin: "https://example.com",
      request: { kind: "get" },
    });
    channel.answer({ status: "ok", response: { id: "abc" } as never });
    channel.answer({
      status: "error",
      name: "InvalidStateError",
      message: "exists",
    });
    channel.answer({ status: "fallback" });
    await Bun.sleep(5);
    expect(ok.calls).toEqual([
      ["finish", JSON.stringify({ id: "abc" })],
      ["cancel", "InvalidStateError"],
      ["cancel", "NotAllowedError"],
    ]);

    const broken = bridge({
      kind: "get",
      requestJson: "{",
      origin: "https://example.com",
    });
    expect(await androidPasskeyChannel(broken.value)).toBeNull();
    expect(broken.calls).toEqual([["cancel", "NotAllowedError"]]);

    expect(await androidPasskeyChannel(bridge(null).value)).toBeNull();
    expect(await androidPasskeyChannel(bridge({}).value)).toBeNull();
  });
});

describe("passkeys for verified Android apps", () => {
  const site = new WebAuthn({
    rpId: "example.com",
    rpName: "Example",
    origins: [appOrigin],
  });

  test("are created and used with the app's origin", async () => {
    const caller = { origin: appOrigin, rpId: "example.com" };
    const { options, challenge } = site.registrationOptions({
      user: {
        id: "alice-handle",
        name: "alice@example.com",
        displayName: "Alice",
      },
      userVerification: "required",
      residentKey: "required",
    });
    const created = await createPasskey(options, caller);
    const credential = await site.verifyRegistration(created.response, {
      challenge,
      userVerification: "required",
    });

    const login = site.authenticationOptions({
      allowCredentials: [{ id: credential.id }],
      userVerification: "required",
    });
    const assertion = await signPasskey(created.passkey, login.options, caller);
    const result = await site.verifyAuthentication(assertion, {
      challenge: login.challenge,
      credential: {
        id: credential.id,
        publicKey: credential.publicKey,
        signCount: credential.signCount,
      },
      userVerification: "required",
    });
    expect(result.credentialId).toBe(credential.id);
  });

  test("must name the same site the app was verified for and no public suffix", () => {
    expect(
      callerRpId({ origin: appOrigin, rpId: "example.com" }, "EXAMPLE.com"),
    ).toBe("example.com");
    expect(() =>
      callerRpId({ origin: appOrigin, rpId: "example.com" }, "other.com"),
    ).toThrow();
    expect(() =>
      callerRpId({ origin: appOrigin, rpId: "github.io" }, undefined),
    ).toThrow();
    expect(() =>
      callerRpId({ origin: appOrigin, rpId: "10.0.0.1" }, undefined),
    ).toThrow();
  });
});

describe("passkeys in browsers that bring their own client data", () => {
  test("sign the hash the browser sent", async () => {
    const origin = "https://login.example.com";
    const site = new WebAuthn({
      rpId: "example.com",
      rpName: "Example",
      origins: [origin],
    });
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

    const login = site.authenticationOptions({
      allowCredentials: [{ id: credential.id }],
      userVerification: "required",
    });
    const browserData = new TextEncoder().encode(
      JSON.stringify({
        type: "webauthn.get",
        challenge: login.options.challenge,
        origin,
        crossOrigin: false,
        androidPackageName: "com.android.chrome",
      }),
    );
    const hash = toBase64Url(
      new Uint8Array(await crypto.subtle.digest("SHA-256", browserData)),
    );

    const assertion = await signPasskey(created.passkey, login.options, {
      origin,
      clientDataHash: hash,
    });
    assertion.response.clientDataJSON = toBase64Url(browserData);
    const result = await site.verifyAuthentication(assertion, {
      challenge: login.challenge,
      credential: {
        id: credential.id,
        publicKey: credential.publicKey,
        signCount: credential.signCount,
      },
      userVerification: "required",
    });
    expect(result.credentialId).toBe(credential.id);

    await expect(
      signPasskey(created.passkey, login.options, {
        origin,
        clientDataHash: "c2hvcnQ",
      }),
    ).rejects.toThrow();
  });
});
