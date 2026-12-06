import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SshKeyError, generateSshKey, parseSshPrivateKey, parseSshPublicKey, sshAlgorithms, type SshAlgorithm } from "../src/core/ssh.ts";

const keygen = Bun.which("ssh-keygen");
const ssh = Bun.which("ssh");
const supported = new Set(ssh === null ? [] : Bun.spawnSync([ssh, "-Q", "key"]).stdout.toString().split("\n"));
const mldsa = supported.has("ssh-mldsa44-ed25519");
const compositeP384 = supported.has("ssh-mldsa87-p384");
const opensshKnows = (algorithm: SshAlgorithm) => (algorithm === "mldsa44-ed25519" ? mldsa : algorithm === "mldsa87-p384" ? compositeP384 : true);
const folder = mkdtempSync(join(tmpdir(), "passky-ssh-"));

afterAll(() => rmSync(folder, { recursive: true, force: true }));

function run(...args: string[]): string {
	const result = Bun.spawnSync([keygen!, ...args], {
		stdout: "pipe",
		stderr: "pipe",
	});
	if (result.exitCode !== 0) throw new Error(result.stderr.toString());
	return result.stdout.toString().trim();
}

function created(name: string, ...args: string[]): { privateKey: string; publicKey: string; fingerprint: string } {
	const path = join(folder, name);
	run("-q", "-f", path, ...args);
	return {
		privateKey: readFileSync(path, "utf8"),
		publicKey: readFileSync(`${path}.pub`, "utf8"),
		fingerprint: run("-l", "-E", "sha256", "-f", path).split(" ")[1]!,
	};
}

describe.skipIf(!keygen)("SSH keys", () => {
	test.if(opensshKnows(sshAlgorithms[0]))("generated here are accepted by ssh-keygen with the same public key and fingerprint", async () => {
		const generated = await generateSshKey("alice@laptop");
		const path = join(folder, "generated");
		writeFileSync(path, generated.privateKey);
		chmodSync(path, 0o600);

		expect(run("-y", "-f", path)).toBe(generated.publicKey);
		expect(run("-l", "-E", "sha256", "-f", path)).toContain((await parseSshPublicKey(generated.publicKey)).fingerprint);
		expect(await parseSshPrivateKey(generated.privateKey)).toMatchObject({
			format: "openssh",
			encrypted: false,
			comment: "alice@laptop",
		});
		expect(generated.privateKey.split("\n").every((line) => line.length <= 70)).toBe(true);
	});

	test.each(sshAlgorithms.filter(opensshKnows))("generated here (%s) sign and verify with OpenSSH", async (algorithm) => {
		const generated = await generateSshKey(`${algorithm}@laptop`, algorithm);
		const path = join(folder, `generated-${algorithm}`);
		writeFileSync(path, generated.privateKey);
		chmodSync(path, 0o600);
		writeFileSync(`${path}.pub`, `${generated.publicKey}\n`);

		expect(run("-y", "-f", path)).toBe(generated.publicKey);
		const parsed = await parseSshPublicKey(generated.publicKey);
		expect(run("-l", "-E", "sha256", "-f", path)).toContain(parsed.fingerprint);
		expect(parsed.bits).toBe(
			{ "mldsa44-ed25519": null, "mldsa87-p384": null, "ecdsa-p521": 521, "ecdsa-p384": 384, "rsa-4096": 4096, "rsa-3072": 3072 }[algorithm],
		);
		expect((await parseSshPrivateKey(generated.privateKey)).comment).toBe(`${algorithm}@laptop`);

		const message = join(folder, `message-${algorithm}`);
		writeFileSync(message, "hello from passky");
		run("-Y", "sign", "-n", "file", "-f", path, message);
		writeFileSync(join(folder, "allowed"), `tester ${generated.publicKey}\n`);
		const verified = Bun.spawnSync([keygen!, "-Y", "verify", "-n", "file", "-I", "tester", "-f", join(folder, "allowed"), "-s", `${message}.sig`], {
			stdin: Bun.file(message),
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(verified.exitCode).toBe(0);
	});

	test.each(sshAlgorithms.filter(opensshKnows))("generated here (%s) are encrypted with the entered passphrase", async (algorithm) => {
		const passphrase = "correct horse battery staple";
		const generated = await generateSshKey(`${algorithm}@laptop`, algorithm, passphrase);
		const path = join(folder, `protected-${algorithm}`);
		writeFileSync(path, generated.privateKey);
		chmodSync(path, 0o600);

		expect(await parseSshPrivateKey(generated.privateKey)).toMatchObject({ format: "openssh", encrypted: true });
		expect(run("-y", "-P", passphrase, "-f", path)).toBe(generated.publicKey);
		const wrong = Bun.spawnSync([keygen!, "-y", "-P", "wrong passphrase", "-f", path], { stdout: "pipe", stderr: "pipe" });
		expect(wrong.exitCode).not.toBe(0);
	});

	test("generated here differ every time", async () => {
		const first = await generateSshKey("");
		const second = await generateSshKey("");
		expect(first.publicKey).toStartWith("ssh-mldsa87-p384 ");
		expect(first.publicKey).not.toBe(second.publicKey);
		expect(first.publicKey.split(" ")).toHaveLength(2);
	});

	test.each([
		["ed25519", ["-t", "ed25519"], 256],
		["rsa", ["-t", "rsa", "-b", "3072"], 3072],
		["ecdsa", ["-t", "ecdsa", "-b", "256"], 256],
		["ecdsa-384", ["-t", "ecdsa", "-b", "384"], 384],
		["ecdsa-521", ["-t", "ecdsa", "-b", "521"], 521],
		...(mldsa ? ([["mldsa44-ed25519", ["-t", "mldsa44-ed25519"], null]] as const) : []),
		...(compositeP384 ? ([["mldsa87-p384", ["-t", "mldsa87-p384"], null]] as const) : []),
	] as const)("made by ssh-keygen (%s) are read with the right fingerprint", async (name, args, bits) => {
		const key = created(name, ...args, "-N", "", "-C", `${name}@example`);
		const fromPublic = await parseSshPublicKey(key.publicKey);
		const fromPrivate = await parseSshPrivateKey(key.privateKey);

		expect(fromPublic).toMatchObject({
			fingerprint: key.fingerprint,
			comment: `${name}@example`,
			bits,
		});
		expect(fromPrivate).toMatchObject({
			format: "openssh",
			encrypted: false,
			comment: `${name}@example`,
		});
		expect(fromPrivate.publicKey?.fingerprint).toBe(key.fingerprint);
		expect(fromPrivate.publicKey?.line).toBe(key.publicKey.trim());
	});

	test("protected by a passphrase are recognised and still show their public key", async () => {
		const key = created("protected", "-t", "ed25519", "-N", "correct horse", "-C", "secret@example");
		const parsed = await parseSshPrivateKey(key.privateKey);

		expect(parsed.encrypted).toBe(true);
		expect(parsed.publicKey?.fingerprint).toBe(key.fingerprint);
	});

	test("in PEM format are recognised", async () => {
		const plain = created("pem", "-t", "rsa", "-b", "2048", "-m", "PEM", "-N", "");
		const locked = created("pem-locked", "-t", "rsa", "-b", "2048", "-m", "PEM", "-N", "correct horse");

		expect(await parseSshPrivateKey(plain.privateKey)).toMatchObject({
			format: "pem",
			encrypted: false,
			publicKey: null,
		});
		expect(await parseSshPrivateKey(locked.privateKey)).toMatchObject({
			format: "pem",
			encrypted: true,
		});
	});
});

describe("SSH key input", () => {
	test("rejects text that is not a key", async () => {
		for (const text of [
			"",
			"hello",
			"ssh-ed25519",
			"ssh-ed25519 not-base64!",
			"ssh-unknown AAAA",
			"-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----",
			"-----BEGIN PGP PRIVATE KEY BLOCK-----",
		]) {
			await expect(parseSshPrivateKey(text).then(() => parseSshPublicKey(text))).rejects.toBeInstanceOf(SshKeyError);
		}
	});

	test("rejects a public key whose type does not match its content", async () => {
		const generated = await generateSshKey("");
		const [, encoded] = generated.publicKey.split(" ");

		await expect(parseSshPublicKey(`ssh-rsa ${encoded}`)).rejects.toBeInstanceOf(SshKeyError);
	});
});
