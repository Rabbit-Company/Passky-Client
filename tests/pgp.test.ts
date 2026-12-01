import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  PgpKeyError,
  formatFingerprint,
  parsePgpKey,
} from "../src/core/pgp.ts";

const gpg = Bun.which("gpg");
let home = "";

function run(...args: string[]): string {
  const result = Bun.spawnSync(
    [
      gpg!,
      "--homedir",
      home,
      "--batch",
      "--yes",
      "--pinentry-mode",
      "loopback",
      ...args,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString();
}

function created(userId: string, algorithm: string, passphrase = "") {
  run(
    "--passphrase",
    passphrase,
    "--quick-gen-key",
    userId,
    algorithm,
    "default",
    "never",
  );
  const listing = run("--with-colons", "--list-keys", userId).split("\n");
  const fingerprint = listing
    .find((line) => line.startsWith("fpr:"))!
    .split(":")[9]!;
  const created = Number(
    listing.find((line) => line.startsWith("pub:"))!.split(":")[5],
  );

  return {
    fingerprint,
    created,
    publicKey: run("--armor", "--export", fingerprint),
    privateKey: run(
      "--passphrase",
      passphrase,
      "--armor",
      "--export-secret-keys",
      fingerprint,
    ),
  };
}

beforeAll(() => {
  if (gpg) home = mkdtempSync(join(tmpdir(), "passky-gpg-"));
});

afterAll(() => {
  if (home)
    (Bun.spawnSync(["gpgconf", "--homedir", home, "--kill", "all"], {
      stdout: "ignore",
      stderr: "ignore",
    }),
      rmSync(home, { recursive: true, force: true }));
});

describe.skipIf(!gpg)("PGP keys made by GnuPG", () => {
  test.each([
    ["Alice <alice@example.com>", "ed25519", "EdDSA Ed25519"],
    ["Bob <bob@example.com>", "rsa3072", "RSA 3072"],
    ["Carol <carol@example.com>", "nistp256", "ECDSA NIST P-256"],
  ])(
    "%s (%s) are read with the same fingerprint as gpg",
    async (userId, algorithm, label) => {
      const key = created(userId, algorithm);

      const publicKey = await parsePgpKey(key.publicKey);
      expect(publicKey).toMatchObject({
        type: "public",
        version: 4,
        fingerprint: key.fingerprint,
        keyId: key.fingerprint.slice(-16),
        algorithm: label,
        userIds: [userId],
        encrypted: false,
      });
      expect(publicKey.created.getTime()).toBe(key.created * 1000);

      const privateKey = await parsePgpKey(key.privateKey);
      expect(privateKey).toMatchObject({
        type: "private",
        fingerprint: key.fingerprint,
        userIds: [userId],
        encrypted: false,
      });
    },
  );

  test("with a passphrase are recognised as protected", async () => {
    const key = created("Dave <dave@example.com>", "ed25519", "correct horse");

    expect(await parsePgpKey(key.privateKey)).toMatchObject({
      type: "private",
      fingerprint: key.fingerprint,
      encrypted: true,
    });
  });

  test("count their subkeys", async () => {
    const key = created("Erin <erin@example.com>", "ed25519");
    run(
      "--passphrase",
      "",
      "--quick-add-key",
      key.fingerprint,
      "cv25519",
      "encr",
      "never",
    );

    expect(
      (await parsePgpKey(run("--armor", "--export", key.fingerprint))).subkeys,
    ).toBe(1);
  });
});

describe("PGP key input", () => {
  test("rejects text that is not a PGP key", async () => {
    for (const text of [
      "",
      "hello",
      "-----BEGIN PGP PUBLIC KEY BLOCK-----\n\n@@@@\n-----END PGP PUBLIC KEY BLOCK-----",
      "-----BEGIN PGP MESSAGE-----\n\nAAAA\n-----END PGP MESSAGE-----",
      "ssh-ed25519 AAAA",
    ]) {
      await expect(parsePgpKey(text)).rejects.toBeInstanceOf(PgpKeyError);
    }
  });

  test.skipIf(!gpg)("rejects armor whose checksum does not match", async () => {
    const key = created("Frank <frank@example.com>", "ed25519");
    const lines = key.publicKey.trim().split("\n");
    const checksumLine = lines.findIndex((line) =>
      /^=[A-Za-z0-9+/]{4}$/.test(line),
    );
    if (checksumLine < 0) return;
    lines[checksumLine] = lines[checksumLine] === "=AAAA" ? "=BBBB" : "=AAAA";

    await expect(parsePgpKey(lines.join("\n"))).rejects.toThrow("checksum");
  });

  test("groups fingerprints for reading", () => {
    expect(formatFingerprint("ABCDEF0123456789ABCD")).toBe(
      "ABCD EF01 2345 6789 ABCD",
    );
  });
});
