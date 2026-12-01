import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  KeyItemError,
  keyAlgorithm,
  keyFingerprint,
  prepareKeyItem,
  readKeyData,
  summarizeKeyItem,
  unprotectedPrivateKey,
} from "../src/core/items.ts";
import { generateSshKey } from "../src/core/ssh.ts";

const gpg = Bun.which("gpg");
const home = gpg ? mkdtempSync(join(tmpdir(), "passky-items-")) : "";

afterAll(() => {
  if (!home) return;
  Bun.spawnSync(["gpgconf", "--homedir", home, "--kill", "all"], {
    stdout: "ignore",
    stderr: "ignore",
  });
  rmSync(home, { recursive: true, force: true });
});

function gpgRun(...args: string[]): string {
  const result = Bun.spawnSync(
    [
      gpg!,
      "--homedir",
      home,
      "--batch",
      "--yes",
      "--pinentry-mode",
      "loopback",
      "--passphrase",
      "",
      ...args,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString();
}

function pgpKey(userId: string) {
  gpgRun("--quick-gen-key", userId, "ed25519", "default", "never");
  return {
    publicKey: gpgRun("--armor", "--export", userId),
    privateKey: gpgRun("--armor", "--export-secret-keys", userId),
  };
}

async function problem(work: Promise<unknown>): Promise<string> {
  const error = await work.then(
    () => null,
    (caught) => caught,
  );
  expect(error).toBeInstanceOf(KeyItemError);
  return (error as KeyItemError).problem;
}

describe("SSH key items", () => {
  test("fill in the public key from an OpenSSH private key", async () => {
    const key = await generateSshKey("deploy@ci");
    const prepared = await prepareKeyItem("ssh-key", {
      publicKey: "",
      privateKey: key.privateKey,
    });

    expect(readKeyData(prepared.data)).toEqual({
      publicKey: key.publicKey,
      privateKey: key.privateKey,
    });
    expect(keyAlgorithm(prepared.summary)).toBe("ED25519");
    expect(keyFingerprint(prepared.summary)).toStartWith("SHA256:");
    expect(unprotectedPrivateKey(prepared.summary)).toBe(true);
  });

  test("keep a public key on its own", async () => {
    const key = await generateSshKey("");
    const prepared = await prepareKeyItem("ssh-key", {
      publicKey: key.publicKey,
      privateKey: "",
    });

    expect(readKeyData(prepared.data)).toEqual({
      publicKey: key.publicKey,
      privateKey: "",
    });
    expect(unprotectedPrivateKey(prepared.summary)).toBe(false);
  });

  test("refuse keys that do not belong together or are not keys", async () => {
    const first = await generateSshKey("");
    const second = await generateSshKey("");

    expect(
      await problem(
        prepareKeyItem("ssh-key", {
          publicKey: second.publicKey,
          privateKey: first.privateKey,
        }),
      ),
    ).toBe("keys-do-not-match");
    expect(
      await problem(
        prepareKeyItem("ssh-key", { publicKey: "", privateKey: "" }),
      ),
    ).toBe("missing-key");
    expect(
      await problem(
        prepareKeyItem("ssh-key", { publicKey: "hello", privateKey: "" }),
      ),
    ).toBe("invalid-public-key");
    expect(
      await problem(
        prepareKeyItem("ssh-key", {
          publicKey: "",
          privateKey:
            "-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----",
        }),
      ),
    ).toBe("invalid-private-key");
  });

  test("refuse content that does not fit in an item", async () => {
    const key = await generateSshKey("x".repeat(40_000));
    expect(
      await problem(
        prepareKeyItem("ssh-key", {
          publicKey: "",
          privateKey: key.privateKey,
        }),
      ),
    ).toBe("too-large");
  });

  test("summarise stored content and survive damaged data", async () => {
    const key = await generateSshKey("laptop");
    const summary = await summarizeKeyItem(
      "ssh-key",
      JSON.stringify({ publicKey: "", privateKey: key.privateKey }),
    );

    expect(summary.kind === "ssh-key" ? summary.publicKey?.line : null).toBe(
      key.publicKey,
    );
    expect(await summarizeKeyItem("ssh-key", "not json")).toEqual({
      kind: "ssh-key",
      publicKey: null,
      privateKey: null,
    });
    expect(readKeyData('{"publicKey":5}')).toEqual({
      publicKey: "",
      privateKey: "",
    });
  });
});

describe.skipIf(!gpg)("PGP key items", () => {
  test("keep matching public and private keys", async () => {
    const key = pgpKey("Alice <alice@example.com>");
    const prepared = await prepareKeyItem("pgp-key", key);

    expect(prepared.summary.kind).toBe("pgp-key");
    expect(keyAlgorithm(prepared.summary)).toBe("EdDSA Ed25519");
    expect(keyFingerprint(prepared.summary)).toMatch(/^[0-9A-F]{40}$/);
    expect(unprotectedPrivateKey(prepared.summary)).toBe(true);
  });

  test("refuse swapped or mismatched blocks", async () => {
    const alice = pgpKey("Bob <bob@example.com>");
    const carol = pgpKey("Carol <carol@example.com>");

    expect(
      await problem(
        prepareKeyItem("pgp-key", {
          publicKey: alice.privateKey,
          privateKey: "",
        }),
      ),
    ).toBe("invalid-public-key");
    expect(
      await problem(
        prepareKeyItem("pgp-key", {
          publicKey: "",
          privateKey: alice.publicKey,
        }),
      ),
    ).toBe("invalid-private-key");
    expect(
      await problem(
        prepareKeyItem("pgp-key", {
          publicKey: alice.publicKey,
          privateKey: carol.privateKey,
        }),
      ),
    ).toBe("keys-do-not-match");
  });
});
