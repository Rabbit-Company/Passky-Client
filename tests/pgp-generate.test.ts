import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  PgpGenerateError,
  generatePgpKey,
  type GeneratedPgpKey,
  type PgpVersion,
} from "../src/core/pgp-generate.ts";
import { parsePgpKey } from "../src/core/pgp.ts";

setDefaultTimeout(60_000);

const gpg = Bun.which("gpg");
const sq = Bun.which("sq");
const passphrase = "correct horse battery staple";
const message = "Hello from Passky";

let folder = "";
const keys = new Map<string, GeneratedPgpKey>();

const name = (version: PgpVersion, protectedKey: boolean) =>
  `v${version}${protectedKey ? "-protected" : ""}`;

function run(
  command: string[],
  input?: string,
): { ok: boolean; stdout: string; stderr: string } {
  const result = Bun.spawnSync(command, {
    stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    ok: result.exitCode === 0,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

function file(fileName: string, content: string): string {
  const path = join(folder, fileName);
  writeFileSync(path, content);
  return path;
}

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "passky-pgp-generate-"));
  for (const version of [4, 6] as const) {
    for (const protectedKey of [false, true]) {
      keys.set(
        name(version, protectedKey),
        await generatePgpKey({
          name: "Alice Tester",
          email: "alice@example.com",
          version,
          expiresInYears: 0,
          passphrase: protectedKey ? passphrase : "",
        }),
      );
    }
  }
});

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("generated PGP keys", () => {
  test.each([
    [4, false],
    [4, true],
    [6, false],
    [6, true],
  ] as const)(
    "v%d (protected: %p) read back with the right details",
    async (version, protectedKey) => {
      const key = keys.get(name(version, protectedKey))!;
      const publicKey = await parsePgpKey(key.publicKey);
      const privateKey = await parsePgpKey(key.privateKey);

      expect(key.userId).toBe("Alice Tester <alice@example.com>");
      expect(publicKey).toMatchObject({
        type: "public",
        version,
        fingerprint: key.fingerprint,
        userIds: [key.userId],
        subkeys: 1,
        encrypted: false,
      });
      expect(privateKey).toMatchObject({
        type: "private",
        version,
        fingerprint: key.fingerprint,
        encrypted: protectedKey,
      });
      expect(publicKey.algorithm).toBe(
        version === 6 ? "Ed25519" : "EdDSA Ed25519",
      );
      expect(key.fingerprint).toHaveLength(version === 6 ? 64 : 40);
    },
  );

  test("only v4 armor carries the old checksum line", () => {
    expect(keys.get("v4")!.publicKey).toMatch(/\n=[A-Za-z0-9+/]{4}\n-----END/);
    expect(keys.get("v6")!.publicKey).not.toMatch(
      /\n=[A-Za-z0-9+/]{4}\n-----END/,
    );
  });

  test("never reuse key material", async () => {
    const again = await generatePgpKey({
      name: "Alice Tester",
      email: "alice@example.com",
      version: 4,
      expiresInYears: 0,
      passphrase: "",
    });
    expect(again.fingerprint).not.toBe(keys.get("v4")!.fingerprint);
  });

  test("need a name or an email and refuse broken user IDs", async () => {
    const attempt = (name: string, email: string) =>
      generatePgpKey({
        name,
        email,
        version: 4,
        expiresInYears: 0,
        passphrase: "",
      });

    expect((await attempt("", "bob@example.com")).userId).toBe(
      "<bob@example.com>",
    );
    expect((await attempt("Bob", "")).userId).toBe("Bob");
    for (const [badName, badEmail] of [
      ["", ""],
      ["Bob <evil>", ""],
      ["Bob", "not an email"],
      ["Bob", "bob@example"],
      ["Line\nbreak", ""],
    ]) {
      await expect(attempt(badName!, badEmail!)).rejects.toBeInstanceOf(
        PgpGenerateError,
      );
    }
  });
});

describe.skipIf(!gpg)("v4 keys in GnuPG", () => {
  const gpgIn = (home: string, secret: string, ...args: string[]) =>
    run([
      gpg!,
      "--homedir",
      home,
      "--batch",
      "--yes",
      "--pinentry-mode",
      "loopback",
      "--passphrase",
      secret,
      ...args,
    ]);

  test.each([false, true])(
    "import, encrypt, decrypt, sign and verify (protected: %p)",
    (protectedKey) => {
      const home = mkdtempSync(join(folder, "gpg-"));
      chmodSync(home, 0o700);
      const key = keys.get(name(4, protectedKey))!;
      const secret = protectedKey ? passphrase : "";

      try {
        expect(
          gpgIn(
            home,
            secret,
            "--import",
            file(`${home.split("/").pop()}.asc`, key.privateKey),
          ).ok,
        ).toBe(true);
        const listing = gpgIn(
          home,
          secret,
          "--with-colons",
          "--list-keys",
        ).stdout;
        expect(listing).toContain(`fpr:::::::::${key.fingerprint}:`);
        expect(listing).toMatch(/^pub:[^:]*:255:22:.*:scESC:/m);
        expect(listing).toMatch(/^sub:[^:]*:255:18:.*:e:/m);

        const encrypted = join(home, "message.gpg");
        expect(
          gpgIn(
            home,
            secret,
            "--trust-model",
            "always",
            "-r",
            key.fingerprint,
            "-o",
            encrypted,
            "-e",
            file("plain.txt", message),
          ).ok,
        ).toBe(true);
        expect(gpgIn(home, secret, "-d", encrypted).stdout).toBe(message);

        const signed = join(home, "message.sig");
        expect(
          gpgIn(home, secret, "-o", signed, "-s", file("plain.txt", message))
            .ok,
        ).toBe(true);
        expect(gpgIn(home, secret, "--verify", signed).stderr).toContain(
          `Good signature from "${key.userId}"`,
        );

        if (protectedKey) {
          run(["gpgconf", "--homedir", home, "--kill", "gpg-agent"]);
          expect(gpgIn(home, "a wrong passphrase", "-d", encrypted).ok).toBe(
            false,
          );
        }
      } finally {
        run(["gpgconf", "--homedir", home, "--kill", "all"]);
      }
    },
  );

  test("read the chosen expiry", async () => {
    const home = mkdtempSync(join(folder, "gpg-"));
    chmodSync(home, 0o700);
    const created = new Date("2026-03-01T12:00:00Z");
    const key = await generatePgpKey({
      name: "Expiring",
      email: "",
      version: 4,
      expiresInYears: 2,
      passphrase: "",
      created,
    });

    try {
      gpgIn(home, "", "--import", file("expiring.asc", key.publicKey));
      const listing = gpgIn(home, "", "--with-colons", "--list-keys").stdout;
      const expected = String(Date.parse("2028-03-01T12:00:00Z") / 1000);
      expect(listing).toMatch(
        new RegExp(
          `^pub:[^:]*:255:22:[^:]*:${created.getTime() / 1000}:${expected}:`,
          "m",
        ),
      );
      expect(listing).toMatch(
        new RegExp(
          `^sub:[^:]*:255:18:[^:]*:${created.getTime() / 1000}:${expected}:`,
          "m",
        ),
      );
    } finally {
      run(["gpgconf", "--homedir", home, "--kill", "all"]);
    }
  });
});

describe.skipIf(!sq)("v4 and v6 keys in Sequoia", () => {
  const sqWith = (secret: string | null, ...args: string[]) =>
    run([
      sq!,
      "--home=none",
      ...(secret === null
        ? []
        : ["--password-file", file("password.txt", secret)]),
      ...args,
    ]);

  test.each([
    [4, false],
    [4, true],
    [6, false],
    [6, true],
  ] as const)(
    "v%d (protected: %p) encrypt, decrypt, sign and verify",
    (version, protectedKey) => {
      const key = keys.get(name(version, protectedKey))!;
      const certificate = file(
        `${name(version, protectedKey)}.pub.asc`,
        key.publicKey,
      );
      const secretKey = file(
        `${name(version, protectedKey)}.sec.asc`,
        key.privateKey,
      );
      const secret = protectedKey ? passphrase : null;

      const inspected = sqWith(null, "inspect", secretKey).stdout;
      expect(inspected).toContain(`Fingerprint: ${key.fingerprint}`);
      expect(inspected).toContain("Key flags: certification, signing");
      expect(inspected).toContain(
        "Key flags: transport encryption, data-at-rest encryption",
      );
      expect(inspected).toContain(
        protectedKey ? "Secret key: Encrypted" : "Secret key: Unencrypted",
      );

      const encrypted = join(folder, `${name(version, protectedKey)}.msg.pgp`);
      const encryption = sqWith(
        null,
        "encrypt",
        "--for-file",
        certificate,
        "--without-signature",
        "--output",
        encrypted,
        "--overwrite",
        file("plain.txt", message),
      );
      expect(encryption.ok).toBe(true);
      expect(
        sqWith(secret, "decrypt", "--recipient-file", secretKey, encrypted)
          .stdout,
      ).toBe(message);
      if (protectedKey)
        expect(
          sqWith(
            "a wrong passphrase",
            "decrypt",
            "--recipient-file",
            secretKey,
            encrypted,
          ).ok,
        ).toBe(false);

      const signed = join(folder, `${name(version, protectedKey)}.signed.pgp`);
      expect(
        sqWith(
          secret,
          "sign",
          "--signer-file",
          secretKey,
          "--message",
          "--output",
          signed,
          "--overwrite",
          file("plain.txt", message),
        ).ok,
      ).toBe(true);
      const verified = sqWith(
        null,
        "verify",
        "--signer-file",
        certificate,
        "--message",
        signed,
      );
      expect(verified.ok).toBe(true);
      expect(verified.stdout).toBe(message);
    },
  );
});
