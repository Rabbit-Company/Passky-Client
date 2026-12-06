import { fromBigInt, generateEcdsa, generateEd25519, generateMlDsa, generateRsa, toBigInt, type NistCurve, type RsaBits } from "./key-material.ts";
import { bcryptPbkdf } from "@rabbit-company/bcrypt-pbkdf";

const OPENSSH_MAGIC = "openssh-key-v1\u0000";
const PRIVATE_BEGIN = "-----BEGIN OPENSSH PRIVATE KEY-----";
const PRIVATE_END = "-----END OPENSSH PRIVATE KEY-----";

const MLDSA44_ED25519 = "ssh-mldsa44-ed25519";
const MLDSA87_P384 = "ssh-mldsa87-p384";

const publicKeyTypes = new Set([
	MLDSA44_ED25519,
	MLDSA87_P384,
	"ssh-ed25519",
	"ssh-rsa",
	"ssh-dss",
	"ecdsa-sha2-nistp256",
	"ecdsa-sha2-nistp384",
	"ecdsa-sha2-nistp521",
	"sk-ssh-ed25519@openssh.com",
	"sk-ecdsa-sha2-nistp256@openssh.com",
]);

export interface SshPublicKey {
	type: string;
	line: string;
	comment: string;
	fingerprint: string;
	bits: number | null;
}

export interface SshPrivateKey {
	format: "openssh" | "pem";
	encrypted: boolean;
	publicKey: SshPublicKey | null;
	comment: string;
}

export class SshKeyError extends Error {}

class Reader {
	private offset = 0;

	constructor(private readonly bytes: Uint8Array) {}

	get done(): boolean {
		return this.offset >= this.bytes.length;
	}

	uint32(): number {
		if (this.offset + 4 > this.bytes.length) throw new SshKeyError("truncated");
		const value = new DataView(this.bytes.buffer, this.bytes.byteOffset + this.offset, 4).getUint32(0);
		this.offset += 4;
		return value;
	}

	string(): Uint8Array {
		const length = this.uint32();
		if (this.offset + length > this.bytes.length) throw new SshKeyError("truncated");
		const value = this.bytes.subarray(this.offset, this.offset + length);
		this.offset += length;
		return value;
	}

	text(): string {
		return new TextDecoder().decode(this.string());
	}

	raw(length: number): Uint8Array {
		if (this.offset + length > this.bytes.length) throw new SshKeyError("truncated");
		const value = this.bytes.subarray(this.offset, this.offset + length);
		this.offset += length;
		return value;
	}
}

function writeUint32(value: number): Uint8Array {
	const bytes = new Uint8Array(4);
	new DataView(bytes.buffer).setUint32(0, value);
	return bytes;
}

function writeString(value: Uint8Array | string): Uint8Array {
	const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
	return concat(writeUint32(bytes.length), bytes);
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
	const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		result.set(part, offset);
		offset += part.length;
	}
	return result;
}

function toBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
	return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
	const clean = text.replace(/\s+/g, "");
	if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 === 1) throw new SshKeyError("not base64");
	return Uint8Array.from(atob(clean), (character) => character.charCodeAt(0));
}

function mpintBits(value: Uint8Array): number {
	let start = 0;
	while (start < value.length && value[start] === 0) start += 1;
	if (start === value.length) return 0;
	return (value.length - start - 1) * 8 + (32 - Math.clz32(value[start]!));
}

function keyBits(type: string, blob: Uint8Array): number | null {
	if (type === MLDSA44_ED25519 || type === MLDSA87_P384) return null;
	if (type === "ssh-ed25519" || type === "sk-ssh-ed25519@openssh.com") return 256;
	if (type.includes("nistp256")) return 256;
	if (type.includes("nistp384")) return 384;
	if (type.includes("nistp521")) return 521;

	const reader = new Reader(blob);
	reader.string();
	if (type === "ssh-rsa") {
		reader.string();
		return mpintBits(reader.string());
	}
	if (type === "ssh-dss") return mpintBits(reader.string());

	return null;
}

async function fingerprintOf(blob: Uint8Array): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(blob)));
	return `SHA256:${toBase64(digest).replace(/=+$/, "")}`;
}

async function publicKeyFromBlob(blob: Uint8Array, comment: string): Promise<SshPublicKey> {
	const type = new Reader(blob).text();
	if (!publicKeyTypes.has(type)) throw new SshKeyError("unsupported key type");

	return {
		type,
		line: `${type} ${toBase64(blob)}${comment ? ` ${comment}` : ""}`,
		comment,
		fingerprint: await fingerprintOf(blob),
		bits: keyBits(type, blob),
	};
}

export async function parseSshPublicKey(text: string): Promise<SshPublicKey> {
	const [type, encoded, ...rest] = text.trim().split(/\s+/);
	if (!type || !encoded || !publicKeyTypes.has(type)) throw new SshKeyError("not an SSH public key");

	const blob = fromBase64(encoded);
	if (new Reader(blob).text() !== type) throw new SshKeyError("key type does not match");

	return publicKeyFromBlob(blob, rest.join(" "));
}

function privateComment(section: Uint8Array, type: string): string {
	const reader = new Reader(section);
	if (reader.uint32() !== reader.uint32()) throw new SshKeyError("damaged private key");
	if (reader.text() !== type) throw new SshKeyError("damaged private key");

	const skip =
		type === "ssh-ed25519" || type === MLDSA44_ED25519 || type === MLDSA87_P384
			? 2
			: type === "ssh-rsa"
				? 6
				: type.startsWith("ecdsa-sha2-")
					? 3
					: type === "ssh-dss"
						? 5
						: -1;
	if (skip < 0) return "";
	for (let index = 0; index < skip; index += 1) reader.string();

	return reader.text();
}

export async function parseSshPrivateKey(text: string): Promise<SshPrivateKey> {
	const trimmed = text.trim();

	if (trimmed.startsWith(PRIVATE_BEGIN)) {
		const end = trimmed.indexOf(PRIVATE_END);
		if (end < 0) throw new SshKeyError("incomplete private key");

		const bytes = fromBase64(trimmed.slice(PRIVATE_BEGIN.length, end));
		const reader = new Reader(bytes);
		if (new TextDecoder().decode(reader.raw(OPENSSH_MAGIC.length)) !== OPENSSH_MAGIC) throw new SshKeyError("not an OpenSSH private key");

		const cipher = reader.text();
		reader.text();
		reader.string();
		if (reader.uint32() !== 1) throw new SshKeyError("only single keys are supported");

		const blob = reader.string();
		const section = reader.string();
		const encrypted = cipher !== "none";
		const type = new Reader(blob).text();
		const comment = encrypted ? "" : privateComment(section, type);

		return {
			format: "openssh",
			encrypted,
			publicKey: await publicKeyFromBlob(blob, comment),
			comment,
		};
	}

	const pem = /^-----BEGIN ((?:RSA |EC |DSA |ENCRYPTED )?PRIVATE KEY)-----[\s\S]+-----END \1-----$/.exec(trimmed);
	if (pem) {
		const encrypted = pem[1] === "ENCRYPTED PRIVATE KEY" || /Proc-Type:\s*4,ENCRYPTED/.test(trimmed);
		return { format: "pem", encrypted, publicKey: null, comment: "" };
	}

	throw new SshKeyError("not an SSH private key");
}

export function canGenerateSshKey(): boolean {
	return typeof crypto?.subtle?.generateKey === "function";
}

/** The key types Passky can generate, ordered by cryptographic strength. */
export const sshAlgorithms = ["mldsa87-p384", "mldsa44-ed25519", "ecdsa-p521", "ecdsa-p384", "rsa-4096", "rsa-3072"] as const;
export type SshAlgorithm = (typeof sshAlgorithms)[number];

/** An SSH mpint: big-endian, without leading zeros, with a zero byte in front when the top bit is set. */
function mpint(value: bigint): Uint8Array {
	if (value === 0n) return writeString(new Uint8Array());
	const bytes = fromBigInt(value);
	return writeString(bytes[0]! & 0x80 ? concat(Uint8Array.of(0), bytes) : bytes);
}

interface KeyParts {
	type: string;
	/** The public key blob without its type name. */
	publicFields: Uint8Array;
	/** The private fields that follow the type name in the private section. */
	privateFields: Uint8Array;
	wipe(): void;
}

async function compositeParts(): Promise<KeyParts> {
	const mldsa = await generateMlDsa(44);
	const ed25519 = await generateEd25519();
	const publicKey = concat(mldsa.publicKey, ed25519.publicKey);
	const secret = concat(mldsa.secret, ed25519.secret);
	return {
		type: MLDSA44_ED25519,
		publicFields: writeString(publicKey),
		privateFields: concat(writeString(publicKey), writeString(secret)),
		wipe: () => [mldsa.secret, ed25519.secret, secret].forEach((bytes) => bytes.fill(0)),
	};
}

/** The P-384 point and scalar use SSH string and mpint encodings inside the composite fields. */
async function compositeP384Parts(): Promise<KeyParts> {
	const mldsa = await generateMlDsa(87);
	const ecdsa = await generateEcdsa("P-384");
	const publicKey = concat(mldsa.publicKey, writeString(ecdsa.publicKey));
	const secret = concat(mldsa.secret, mpint(toBigInt(ecdsa.secret)));
	return {
		type: MLDSA87_P384,
		publicFields: writeString(publicKey),
		privateFields: concat(writeString(publicKey), writeString(secret)),
		wipe: () => [mldsa.secret, ecdsa.secret, secret].forEach((bytes) => bytes.fill(0)),
	};
}

async function ecdsaParts(curve: NistCurve): Promise<KeyParts> {
	const key = await generateEcdsa(curve);
	const name = curve === "P-384" ? "nistp384" : "nistp521";
	const publicFields = concat(writeString(name), writeString(key.publicKey));
	return {
		type: `ecdsa-sha2-${name}`,
		publicFields,
		privateFields: concat(publicFields, mpint(toBigInt(key.secret))),
		wipe: () => key.secret.fill(0),
	};
}

async function rsaParts(bits: RsaBits): Promise<KeyParts> {
	const { parts } = await generateRsa(bits);
	return {
		type: "ssh-rsa",
		publicFields: concat(mpint(parts.e), mpint(parts.n)),
		privateFields: concat(mpint(parts.n), mpint(parts.e), mpint(parts.d), mpint(parts.qi), mpint(parts.p), mpint(parts.q)),
		wipe: () => undefined,
	};
}

function partsFor(algorithm: SshAlgorithm): Promise<KeyParts> {
	switch (algorithm) {
		case "mldsa44-ed25519":
			return compositeParts();
		case "mldsa87-p384":
			return compositeP384Parts();
		case "ecdsa-p521":
			return ecdsaParts("P-521");
		case "ecdsa-p384":
			return ecdsaParts("P-384");
		case "rsa-4096":
			return rsaParts(4096);
		case "rsa-3072":
			return rsaParts(3072);
	}
}

/**
 * Creates a new key pair in the OpenSSH formats. A passphrase encrypts the private section with AES-256-CTR and
 * OpenSSH's bcrypt PBKDF. An empty passphrase leaves it unencrypted.
 * The key material is checked before it is returned (see key-material.ts).
 */
export async function generateSshKey(
	comment: string,
	algorithm: SshAlgorithm = sshAlgorithms[0],
	passphrase = "",
): Promise<{ privateKey: string; publicKey: string }> {
	const parts = await partsFor(algorithm);
	const blob = concat(writeString(parts.type), parts.publicFields);
	const check = crypto.getRandomValues(new Uint8Array(4));
	let section = concat(check, check, writeString(parts.type), parts.privateFields, writeString(comment));
	const blockSize = passphrase ? 16 : 8;
	const padding = blockSize - (section.length % blockSize);
	section = concat(
		section,
		Uint8Array.from({ length: padding }, (_, index) => index + 1),
	);
	let body: Uint8Array | undefined;
	let derived: Uint8Array | undefined;
	try {
		let cipher = "none";
		let kdf = "none";
		let options = new Uint8Array();
		if (passphrase) {
			const salt = crypto.getRandomValues(new Uint8Array(16));
			const rounds = 32;
			derived = await bcryptPbkdf(passphrase, salt, rounds, 48);
			const keyBytes = new Uint8Array(derived.subarray(0, 32));
			const iv = new Uint8Array(derived.subarray(32));
			try {
				const key = await crypto.subtle.importKey("raw", keyBytes, "AES-CTR", false, ["encrypt"]);
				const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CTR", counter: iv, length: 128 }, key, section));
				section.fill(0);
				section = encrypted;
			} finally {
				keyBytes.fill(0);
				iv.fill(0);
			}
			cipher = "aes256-ctr";
			kdf = "bcrypt";
			options = concat(writeString(salt), writeUint32(rounds));
		}

		body = concat(
			new TextEncoder().encode(OPENSSH_MAGIC),
			writeString(cipher),
			writeString(kdf),
			writeString(options),
			writeUint32(1),
			writeString(blob),
			writeString(section),
		);
		const encoded = toBase64(body)
			.match(/.{1,70}/g)!
			.join("\n");
		return {
			privateKey: `${PRIVATE_BEGIN}\n${encoded}\n${PRIVATE_END}\n`,
			publicKey: `${parts.type} ${toBase64(blob)}${comment ? ` ${comment}` : ""}`,
		};
	} finally {
		parts.wipe();
		parts.privateFields.fill(0);
		section.fill(0);
		derived?.fill(0);
		body?.fill(0);
	}
}
