import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
	PgpGenerateError,
	generatePgpKey,
	pgpAlgorithms,
	pgpVersions,
	type GeneratedPgpKey,
	type PgpAlgorithm,
	type PgpVersion,
} from "../src/core/pgp-generate.ts";
import { parsePgpKey } from "../src/core/pgp.ts";

setDefaultTimeout(120_000);

const gpg = Bun.which("gpg");
const sq = Bun.which("sq");
const passphrase = "correct horse battery staple";
const message = "Hello from Passky";

type Case = [PgpAlgorithm, PgpVersion, boolean];

/** Every key type in every format it has, and a passphrase-protected key of each kind of key material. */
const cases: Case[] = [
	...pgpAlgorithms.flatMap((algorithm) => pgpVersions(algorithm).map((version): Case => [algorithm, version, false])),
	["mldsa87-ed448", 6, true],
	["ed448", 4, true],
	["ecdsa-p521", 6, true],
	["rsa-3072", 4, true],
];
/** The v4 key types GnuPG reads. GnuPG writes Ed448 in its own v5 format and can not read the RFC 9580 one. */
const gnupgCases = cases.filter(([algorithm, version]) => version === 4 && algorithm !== "ed448");

const algorithmNames: Record<PgpAlgorithm, Record<PgpVersion, string>> = {
	"mldsa87-ed448": { 4: "", 6: "ML-DSA-87 + Ed448" },
	"mldsa65-ed25519": { 4: "", 6: "ML-DSA-65 + Ed25519" },
	ed448: { 4: "Ed448", 6: "Ed448" },
	"ecdsa-p521": { 4: "ECDSA NIST P-521", 6: "ECDSA NIST P-521" },
	"ecdsa-p384": { 4: "ECDSA NIST P-384", 6: "ECDSA NIST P-384" },
	"rsa-4096": { 4: "RSA 4096", 6: "RSA 4096" },
	"rsa-3072": { 4: "RSA 3072", 6: "RSA 3072" },
};

let folder = "";
const keys = new Map<string, GeneratedPgpKey>();
const name = (algorithm: PgpAlgorithm, version: PgpVersion, protectedKey: boolean) => `${algorithm}-v${version}${protectedKey ? "-protected" : ""}`;

function run(command: string[], input?: string): { ok: boolean; stdout: string; stderr: string } {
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
	for (const [algorithm, version, protectedKey] of cases) {
		keys.set(
			name(algorithm, version, protectedKey),
			await generatePgpKey({
				name: "Alice Tester",
				email: "alice@example.com",
				algorithm,
				version,
				expiresInYears: 0,
				passphrase: protectedKey ? passphrase : "",
			}),
		);
	}
});

afterAll(() => {
	rmSync(folder, { recursive: true, force: true });
});

describe("generated PGP keys", () => {
	test.each(cases)("%s v%d (protected: %p) read back with the right details", async (algorithm, version, protectedKey) => {
		const key = keys.get(name(algorithm, version, protectedKey))!;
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
			algorithm: algorithmNames[algorithm][version],
		});
		expect(privateKey).toMatchObject({
			type: "private",
			version,
			fingerprint: key.fingerprint,
			encrypted: protectedKey,
		});
		expect(key.fingerprint).toHaveLength(version === 6 ? 64 : 40);
	});

	test("list the key types from the most secure, with the post-quantum ones only as v6", () => {
		expect(pgpAlgorithms[0]).toBe("mldsa87-ed448");
		expect(pgpVersions("mldsa87-ed448")).toEqual([6]);
		expect(pgpVersions("mldsa65-ed25519")).toEqual([6]);
		expect(pgpVersions("rsa-3072")).toEqual([4, 6]);
	});

	test("refuse a post-quantum v4 key", async () => {
		const attempt = generatePgpKey({ name: "Alice", email: "", algorithm: "mldsa65-ed25519", version: 4, expiresInYears: 0, passphrase: "" });
		await expect(attempt).rejects.toThrow("unsupported-version");
	});

	test("only v4 armor carries the old checksum line", () => {
		expect(keys.get("ecdsa-p384-v4")!.publicKey).toMatch(/\n=[A-Za-z0-9+/]{4}\n-----END/);
		expect(keys.get("ecdsa-p384-v6")!.publicKey).not.toMatch(/\n=[A-Za-z0-9+/]{4}\n-----END/);
	});

	test("fit in one vault item", () => {
		for (const key of keys.values()) expect(JSON.stringify({ publicKey: key.publicKey, privateKey: key.privateKey }).length).toBeLessThanOrEqual(65_536);
	});

	test("never reuse key material", async () => {
		const again = await generatePgpKey({
			name: "Alice Tester",
			email: "alice@example.com",
			algorithm: "ecdsa-p384",
			version: 4,
			expiresInYears: 0,
			passphrase: "",
		});
		expect(again.fingerprint).not.toBe(keys.get("ecdsa-p384-v4")!.fingerprint);
	});

	test("need a name or an email and refuse broken user IDs", async () => {
		const attempt = (name: string, email: string) =>
			generatePgpKey({
				name,
				email,
				algorithm: "ecdsa-p384",
				version: 4,
				expiresInYears: 0,
				passphrase: "",
			});

		expect((await attempt("", "bob@example.com")).userId).toBe("<bob@example.com>");
		expect((await attempt("Bob", "")).userId).toBe("Bob");
		for (const [badName, badEmail] of [
			["", ""],
			["Bob <evil>", ""],
			["Bob", "not an email"],
			["Bob", "bob@example"],
			["Line\nbreak", ""],
		]) {
			await expect(attempt(badName!, badEmail!)).rejects.toBeInstanceOf(PgpGenerateError);
		}
	});
});

describe.skipIf(!gpg)("v4 keys in GnuPG", () => {
	const gpgIn = (home: string, secret: string, ...args: string[]) =>
		run([gpg!, "--homedir", home, "--batch", "--yes", "--pinentry-mode", "loopback", "--passphrase", secret, ...args]);

	test.each(gnupgCases)("%s v%d (protected: %p): import, encrypt, decrypt, sign and verify", (algorithm, version, protectedKey) => {
		const home = mkdtempSync(join(folder, "gpg-"));
		chmodSync(home, 0o700);
		const key = keys.get(name(algorithm, version, protectedKey))!;
		const secret = protectedKey ? passphrase : "";

		try {
			expect(gpgIn(home, secret, "--import", file(`${home.split("/").pop()}.asc`, key.privateKey)).ok).toBe(true);
			const listing = gpgIn(home, secret, "--with-colons", "--list-keys").stdout;
			expect(listing).toContain(`fpr:::::::::${key.fingerprint}:`);
			expect(listing).toMatch(/^pub:[^:]*:\d+:(1|19):.*:scESC:/m);
			expect(listing).toMatch(/^sub:[^:]*:\d+:(1|18):.*:e:/m);

			const encrypted = join(home, "message.gpg");
			expect(gpgIn(home, secret, "--trust-model", "always", "-r", key.fingerprint, "-o", encrypted, "-e", file("plain.txt", message)).ok).toBe(true);
			expect(gpgIn(home, secret, "-d", encrypted).stdout).toBe(message);

			const signed = join(home, "message.sig");
			expect(gpgIn(home, secret, "-o", signed, "-s", file("plain.txt", message)).ok).toBe(true);
			expect(gpgIn(home, secret, "--verify", signed).stderr).toContain(`Good signature from "${key.userId}"`);

			if (protectedKey) {
				run(["gpgconf", "--homedir", home, "--kill", "gpg-agent"]);
				expect(gpgIn(home, "a wrong passphrase", "-d", encrypted).ok).toBe(false);
			}
		} finally {
			run(["gpgconf", "--homedir", home, "--kill", "all"]);
		}
	});

	test("read the chosen expiry", async () => {
		const home = mkdtempSync(join(folder, "gpg-"));
		chmodSync(home, 0o700);
		const created = new Date("2026-03-01T12:00:00Z");
		const key = await generatePgpKey({
			name: "Expiring",
			email: "",
			algorithm: "ecdsa-p384",
			version: 4,
			expiresInYears: 2,
			passphrase: "",
			created,
		});

		try {
			gpgIn(home, "", "--import", file("expiring.asc", key.publicKey));
			const listing = gpgIn(home, "", "--with-colons", "--list-keys").stdout;
			const expected = String(Date.parse("2028-03-01T12:00:00Z") / 1000);
			expect(listing).toMatch(new RegExp(`^pub:[^:]*:384:19:[^:]*:${created.getTime() / 1000}:${expected}:`, "m"));
			expect(listing).toMatch(new RegExp(`^sub:[^:]*:384:18:[^:]*:${created.getTime() / 1000}:${expected}:`, "m"));
		} finally {
			run(["gpgconf", "--homedir", home, "--kill", "all"]);
		}
	});
});

describe.skipIf(!sq)("every key in Sequoia", () => {
	const sqWith = (secret: string | null, ...args: string[]) =>
		run([sq!, "--home=none", ...(secret === null ? [] : ["--password-file", file("password.txt", secret)]), ...args]);

	test.each(cases)("%s v%d (protected: %p) encrypt, decrypt, sign and verify", (algorithm, version, protectedKey) => {
		const label = name(algorithm, version, protectedKey);
		const key = keys.get(label)!;
		const certificate = file(`${label}.pub.asc`, key.publicKey);
		const secretKey = file(`${label}.sec.asc`, key.privateKey);
		const secret = protectedKey ? passphrase : null;

		const inspected = sqWith(null, "inspect", secretKey).stdout;
		expect(inspected).toContain(`Fingerprint: ${key.fingerprint}`);
		expect(inspected).toContain("Key flags: certification, signing");
		expect(inspected).toContain("Key flags: transport encryption, data-at-rest encryption");
		expect(inspected).toContain(protectedKey ? "Secret key: Encrypted" : "Secret key: Unencrypted");

		const encrypted = join(folder, `${label}.msg.pgp`);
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
		expect(sqWith(secret, "decrypt", "--recipient-file", secretKey, encrypted).stdout).toBe(message);
		if (protectedKey) expect(sqWith("a wrong passphrase", "decrypt", "--recipient-file", secretKey, encrypted).ok).toBe(false);

		const signed = join(folder, `${label}.signed.pgp`);
		expect(sqWith(secret, "sign", "--signer-file", secretKey, "--message", "--output", signed, "--overwrite", file("plain.txt", message)).ok).toBe(true);
		const verified = sqWith(null, "verify", "--signer-file", certificate, "--message", signed);
		expect(verified.ok).toBe(true);
		expect(verified.stdout).toBe(message);
	});
});
