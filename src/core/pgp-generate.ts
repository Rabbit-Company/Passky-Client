import {
	fromBigInt,
	generateEcdh,
	generateEcdsa,
	generateEd25519,
	generateEd448,
	generateMlDsa,
	generateMlKem,
	generateRsa,
	generateX25519,
	generateX448,
	KeyCheckError,
	modInverse,
	type NistCurve,
	type RsaBits,
} from "./key-material.ts";

export type PgpVersion = 4 | 6;

/** The key types Passky can generate, from the most secure to the least. */
export const pgpAlgorithms = ["mldsa87-ed448", "mldsa65-ed25519", "ed448", "ecdsa-p521", "ecdsa-p384", "rsa-4096", "rsa-3072"] as const;
export type PgpAlgorithm = (typeof pgpAlgorithms)[number];

/** The post-quantum composites of RFC 9980 exist only as v6 keys. */
export function pgpVersions(algorithm: PgpAlgorithm): readonly PgpVersion[] {
	return algorithm.startsWith("mldsa") ? [6] : [4, 6];
}

export interface PgpKeyOptions {
	name: string;
	email: string;
	algorithm?: PgpAlgorithm;
	version: PgpVersion;
	expiresInYears: number;
	passphrase: string;
	created?: Date;
}

export interface GeneratedPgpKey {
	publicKey: string;
	privateKey: string;
	fingerprint: string;
	userId: string;
}

export class PgpGenerateError extends Error {}

const encoder = new TextEncoder();

const algorithm = {
	rsa: 1,
	ecdh: 18,
	ecdsa: 19,
	x448: 26,
	ed448: 28,
	mldsa65Ed25519: 30,
	mldsa87Ed448: 31,
	mlkem768X25519: 35,
	mlkem1024X448: 36,
} as const;
const curveOid: Record<NistCurve, Uint8Array> = {
	"P-384": Uint8Array.of(0x2b, 0x81, 0x04, 0x00, 0x22),
	"P-521": Uint8Array.of(0x2b, 0x81, 0x04, 0x00, 0x23),
};
const tag = {
	signature: 2,
	secretKey: 5,
	publicKey: 6,
	secretSubkey: 7,
	userId: 13,
	publicSubkey: 14,
} as const;
const signatureType = {
	positiveCertification: 0x13,
	subkeyBinding: 0x18,
	directKey: 0x1f,
} as const;
const subpacketType = {
	creation: 2,
	keyExpiration: 9,
	preferredSymmetric: 11,
	issuer: 16,
	preferredHash: 21,
	preferredCompression: 22,
	primaryUserId: 25,
	keyFlags: 27,
	features: 30,
	issuerFingerprint: 33,
	preferredAead: 39,
} as const;

const SHA256 = 8;
const SHA384 = 9;
const SHA512 = 10;
const AES256 = 9;
const S2K_ITERATED = 3;
const S2K_COUNT = 0xf0;
const CFB_WITH_SHA1 = 254;
/** Every signature uses SHA-512, with the 32 byte salt RFC 9580 sets for it in v6 signatures. */
const SIGNATURE_HASH = SHA512;
const V6_SALT_LENGTH = 32;

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
	const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		result.set(part, offset);
		offset += part.length;
	}
	return result;
}

function u16(value: number): Uint8Array {
	return Uint8Array.of((value >> 8) & 0xff, value & 0xff);
}

function u32(value: number): Uint8Array {
	const bytes = new Uint8Array(4);
	new DataView(bytes.buffer).setUint32(0, value);
	return bytes;
}

function random(length: number): Uint8Array<ArrayBuffer> {
	return crypto.getRandomValues(new Uint8Array(length));
}

async function sha(algorithm: "SHA-1" | "SHA-256" | "SHA-512", ...parts: Uint8Array[]): Promise<Uint8Array<ArrayBuffer>> {
	return new Uint8Array(await crypto.subtle.digest(algorithm, concat(...parts)));
}

function mpi(value: Uint8Array): Uint8Array {
	let start = 0;
	while (start < value.length - 1 && value[start] === 0) start += 1;
	const trimmed = value.subarray(start);
	const bits = trimmed[0] === 0 ? 0 : (trimmed.length - 1) * 8 + (32 - Math.clz32(trimmed[0]!));
	return concat(u16(bits), trimmed);
}

function encodedLength(length: number): Uint8Array {
	if (length < 192) return Uint8Array.of(length);
	if (length < 8384) return Uint8Array.of(((length - 192) >> 8) + 192, (length - 192) & 0xff);
	return concat(Uint8Array.of(0xff), u32(length));
}

function packet(type: number, body: Uint8Array): Uint8Array {
	return concat(Uint8Array.of(0xc0 | type), encodedLength(body.length), body);
}

function subpacket(type: number, data: Uint8Array): Uint8Array {
	return concat(encodedLength(data.length + 1), Uint8Array.of(type), data);
}

/** One generated key: its algorithm, public key material, secret key material and, for a signing key, its signer. */
interface Material {
	algorithm: number;
	publicMaterial: Uint8Array;
	secretMaterial: Uint8Array;
	/** Signs the data a signature covers; `digest` is its SHA-512 hash. Returns the signature material. */
	sign?(hashed: Uint8Array, digest: Uint8Array): Promise<Uint8Array>;
	wipe(): void;
}

function wiping(...secrets: Uint8Array[]): () => void {
	return () => secrets.forEach((secret) => secret.fill(0));
}

async function rsaMaterial(bits: RsaBits, signing: boolean): Promise<Material> {
	const key = await generateRsa(bits);
	const { n, e, d } = key.parts;
	const [p, q] = key.parts.p < key.parts.q ? [key.parts.p, key.parts.q] : [key.parts.q, key.parts.p];
	return {
		algorithm: algorithm.rsa,
		publicMaterial: concat(mpi(fromBigInt(n)), mpi(fromBigInt(e))),
		secretMaterial: concat(mpi(fromBigInt(d)), mpi(fromBigInt(p)), mpi(fromBigInt(q)), mpi(fromBigInt(modInverse(p, q)))),
		sign: signing ? async (hashed) => mpi(await key.sign(hashed)) : undefined,
		wipe: () => undefined,
	};
}

async function ecdsaMaterial(curve: NistCurve): Promise<Material> {
	const key = await generateEcdsa(curve);
	const oid = curveOid[curve];
	const half = key.secret.length;
	return {
		algorithm: algorithm.ecdsa,
		publicMaterial: concat(Uint8Array.of(oid.length), oid, mpi(key.publicKey)),
		secretMaterial: mpi(key.secret),
		sign: async (hashed) => {
			const signature = await key.sign(hashed);
			return concat(mpi(signature.subarray(0, half)), mpi(signature.subarray(half)));
		},
		wipe: wiping(key.secret),
	};
}

async function ecdhMaterial(curve: NistCurve): Promise<Material> {
	const key = await generateEcdh(curve);
	const oid = curveOid[curve];
	const kdf = Uint8Array.of(3, 1, curve === "P-384" ? SHA384 : SHA512, AES256);
	return {
		algorithm: algorithm.ecdh,
		publicMaterial: concat(Uint8Array.of(oid.length), oid, mpi(key.publicKey), kdf),
		secretMaterial: mpi(key.secret),
		wipe: wiping(key.secret),
	};
}

async function ed448Material(): Promise<Material> {
	const key = await generateEd448();
	return {
		algorithm: algorithm.ed448,
		publicMaterial: key.publicKey,
		secretMaterial: key.secret.slice(),
		sign: (_, digest) => key.sign(digest),
		wipe: wiping(key.secret),
	};
}

async function x448Material(): Promise<Material> {
	const key = await generateX448();
	return { algorithm: algorithm.x448, publicMaterial: key.publicKey, secretMaterial: key.secret.slice(), wipe: wiping(key.secret) };
}

/** RFC 9980 composite signatures: the EdDSA part first, then ML-DSA, both over the same digest. */
async function compositeSigning(level: 65 | 87): Promise<Material> {
	const classic = level === 65 ? await generateEd25519() : await generateEd448();
	const mldsa = await generateMlDsa(level);
	return {
		algorithm: level === 65 ? algorithm.mldsa65Ed25519 : algorithm.mldsa87Ed448,
		publicMaterial: concat(classic.publicKey, mldsa.publicKey),
		secretMaterial: concat(classic.secret, mldsa.secret),
		sign: async (_, digest) => concat(await classic.sign(digest), await mldsa.sign(digest)),
		wipe: wiping(classic.secret, mldsa.secret),
	};
}

/** RFC 9980 composite encryption keys: the ECDH part first, then ML-KEM. */
async function compositeEncryption(level: 768 | 1024): Promise<Material> {
	const classic = level === 768 ? await generateX25519() : await generateX448();
	const mlkem = await generateMlKem(level);
	return {
		algorithm: level === 768 ? algorithm.mlkem768X25519 : algorithm.mlkem1024X448,
		publicMaterial: concat(classic.publicKey, mlkem.publicKey),
		secretMaterial: concat(classic.secret, mlkem.secret),
		wipe: wiping(classic.secret, mlkem.secret),
	};
}

async function materials(choice: PgpAlgorithm): Promise<{ primary: Material; subkey: Material }> {
	switch (choice) {
		case "mldsa87-ed448":
			return { primary: await compositeSigning(87), subkey: await compositeEncryption(1024) };
		case "mldsa65-ed25519":
			return { primary: await compositeSigning(65), subkey: await compositeEncryption(768) };
		case "ed448":
			return { primary: await ed448Material(), subkey: await x448Material() };
		case "ecdsa-p521":
			return { primary: await ecdsaMaterial("P-521"), subkey: await ecdhMaterial("P-521") };
		case "ecdsa-p384":
			return { primary: await ecdsaMaterial("P-384"), subkey: await ecdhMaterial("P-384") };
		case "rsa-4096":
			return { primary: await rsaMaterial(4096, true), subkey: await rsaMaterial(4096, false) };
		case "rsa-3072":
			return { primary: await rsaMaterial(3072, true), subkey: await rsaMaterial(3072, false) };
	}
}

interface KeyPacket {
	version: PgpVersion;
	material: Material;
	publicBody: Uint8Array;
	fingerprint: Uint8Array;
}

function publicBody(version: PgpVersion, created: number, material: Material): Uint8Array {
	const length = version === 6 ? u32(material.publicMaterial.length) : new Uint8Array();
	return concat(Uint8Array.of(version), u32(created), Uint8Array.of(material.algorithm), length, material.publicMaterial);
}

function hashedKey(version: PgpVersion, body: Uint8Array): Uint8Array {
	return version === 6 ? concat(Uint8Array.of(0x9b), u32(body.length), body) : concat(Uint8Array.of(0x99), u16(body.length), body);
}

async function keyPacket(version: PgpVersion, created: number, material: Material): Promise<KeyPacket> {
	const body = publicBody(version, created, material);
	const fingerprint = version === 6 ? await sha("SHA-256", hashedKey(6, body)) : await sha("SHA-1", hashedKey(4, body));
	return { version, material, publicBody: body, fingerprint };
}

async function deriveS2kKey(passphrase: string, salt: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
	const count = (16 + (S2K_COUNT & 15)) << ((S2K_COUNT >> 4) + 6);
	const unit = concat(salt, encoder.encode(passphrase));
	const total = Math.max(count, unit.length);
	const buffer = new Uint8Array(total);
	for (let offset = 0; offset < total; offset += unit.length) buffer.set(unit.subarray(0, Math.min(unit.length, total - offset)), offset);

	const key = await sha("SHA-256", buffer);
	buffer.fill(0);
	return key;
}

async function cfbEncrypt(keyBytes: Uint8Array<ArrayBuffer>, iv: Uint8Array<ArrayBuffer>, plaintext: Uint8Array): Promise<Uint8Array> {
	const key = await crypto.subtle.importKey("raw", keyBytes, "AES-CBC", false, ["encrypt"]);
	const zero = new Uint8Array(16);
	const output = new Uint8Array(plaintext.length);
	let register = iv;

	for (let offset = 0; offset < plaintext.length; offset += 16) {
		const stream = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv: zero }, key, register)).subarray(0, 16);
		const block = plaintext.subarray(offset, offset + 16);
		for (let index = 0; index < block.length; index += 1) output[offset + index] = block[index]! ^ stream[index]!;
		register = output.subarray(offset, offset + 16);
	}

	return output;
}

function checksum(bytes: Uint8Array): Uint8Array {
	return u16(bytes.reduce((sum, byte) => (sum + byte) & 0xffff, 0));
}

async function secretBody(key: KeyPacket, passphrase: string): Promise<Uint8Array> {
	if (!passphrase) {
		return key.version === 6
			? concat(key.publicBody, Uint8Array.of(0), key.material.secretMaterial)
			: concat(key.publicBody, Uint8Array.of(0), key.material.secretMaterial, checksum(key.material.secretMaterial));
	}

	const salt = random(8);
	const s2k = concat(Uint8Array.of(S2K_ITERATED, SHA256), salt, Uint8Array.of(S2K_COUNT));
	const iv = random(16);
	const derived = await deriveS2kKey(passphrase, salt);
	const encrypted = await cfbEncrypt(derived, iv, concat(key.material.secretMaterial, await sha("SHA-1", key.material.secretMaterial)));
	derived.fill(0);

	if (key.version === 6) return concat(key.publicBody, Uint8Array.of(CFB_WITH_SHA1, 2 + s2k.length + iv.length, AES256, s2k.length), s2k, iv, encrypted);
	return concat(key.publicBody, Uint8Array.of(CFB_WITH_SHA1, AES256), s2k, iv, encrypted);
}

async function signature(signer: KeyPacket, type: number, hashed: Uint8Array[], data: Uint8Array): Promise<Uint8Array> {
	const { version, material } = signer;
	const hashedArea = concat(...hashed);
	const hashedPart = concat(
		Uint8Array.of(version, type, material.algorithm, SIGNATURE_HASH),
		version === 6 ? u32(hashedArea.length) : u16(hashedArea.length),
		hashedArea,
	);
	const trailer = concat(Uint8Array.of(version, 0xff), u32(hashedPart.length));

	const salt = version === 6 ? random(V6_SALT_LENGTH) : new Uint8Array();
	const input = concat(salt, data, hashedPart, trailer);
	const digest = await sha("SHA-512", input);
	const signed = await material.sign!(input, digest);

	if (version === 6) return packet(tag.signature, concat(hashedPart, u32(0), digest.subarray(0, 2), Uint8Array.of(salt.length), salt, signed));
	const unhashed = subpacket(subpacketType.issuer, signer.fingerprint.subarray(12));
	return packet(tag.signature, concat(hashedPart, u16(unhashed.length), unhashed, digest.subarray(0, 2), signed));
}

function userIdOf(name: string, email: string): string {
	const cleanName = name.trim();
	const cleanEmail = email.trim();
	if (/[<>\r\n]/.test(cleanName)) throw new PgpGenerateError("invalid-user-id");
	if (cleanEmail && !/^[^@<>\s]+@[^@<>\s]+\.[^@<>\s]+$/.test(cleanEmail)) throw new PgpGenerateError("invalid-email");
	if (!cleanName && !cleanEmail) throw new PgpGenerateError("missing-user-id");
	if (!cleanEmail) return cleanName;
	return cleanName ? `${cleanName} <${cleanEmail}>` : `<${cleanEmail}>`;
}

function expirySeconds(created: Date, years: number): number {
	if (years <= 0) return 0;
	const expires = new Date(created);
	expires.setUTCFullYear(expires.getUTCFullYear() + years);
	return Math.round((expires.getTime() - created.getTime()) / 1000);
}

function toBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
	return btoa(binary);
}

function crc24(bytes: Uint8Array): number {
	let crc = 0xb704ce;
	for (const byte of bytes) {
		crc ^= byte << 16;
		for (let bit = 0; bit < 8; bit += 1) {
			crc <<= 1;
			if (crc & 0x1000000) crc ^= 0x1864cfb;
		}
	}
	return crc & 0xffffff;
}

function armor(type: "PUBLIC" | "PRIVATE", bytes: Uint8Array, withChecksum: boolean): string {
	const lines = toBase64(bytes).match(/.{1,64}/g)!;
	const footer = withChecksum ? [`=${toBase64(Uint8Array.of(...u32(crc24(bytes)).subarray(1)))}`] : [];
	return [`-----BEGIN PGP ${type} KEY BLOCK-----`, "", ...lines, ...footer, `-----END PGP ${type} KEY BLOCK-----`, ""].join("\n");
}

/**
 * Creates a primary signing key with an encryption subkey, self-signed with SHA-512. The key material is checked before
 * it is used (see key-material.ts).
 */
export async function generatePgpKey(options: PgpKeyOptions): Promise<GeneratedPgpKey> {
	const { version } = options;
	const choice = options.algorithm ?? pgpAlgorithms[0];
	if (!pgpVersions(choice).includes(version)) throw new PgpGenerateError("unsupported-version");
	const userId = userIdOf(options.name, options.email);
	const createdAt = options.created ?? new Date();
	const created = Math.floor(createdAt.getTime() / 1000);
	const expires = expirySeconds(new Date(created * 1000), options.expiresInYears);

	let generated: { primary: Material; subkey: Material };
	try {
		generated = await materials(choice);
	} catch (caught) {
		throw new PgpGenerateError(caught instanceof KeyCheckError ? "key-check-failed" : "unsupported");
	}
	const primary = await keyPacket(version, created, generated.primary);
	const subkey = await keyPacket(version, created, generated.subkey);

	const common = [
		subpacket(subpacketType.creation, u32(created)),
		subpacket(subpacketType.issuerFingerprint, concat(Uint8Array.of(version), primary.fingerprint)),
	];
	const expiry = expires > 0 ? [subpacket(subpacketType.keyExpiration, u32(expires))] : [];
	const preferences = [
		subpacket(subpacketType.preferredSymmetric, Uint8Array.of(9, 8, 7)),
		subpacket(subpacketType.preferredHash, Uint8Array.of(10, 9, 8)),
		...(version === 6
			? [subpacket(subpacketType.preferredAead, Uint8Array.of(9, 2))]
			: [subpacket(subpacketType.preferredCompression, Uint8Array.of(2, 3, 1))]),
		subpacket(subpacketType.features, Uint8Array.of(version === 6 ? 0x09 : 0x01)),
	];
	const primaryFlags = subpacket(subpacketType.keyFlags, Uint8Array.of(0x03));
	const userIdBytes = encoder.encode(userId);
	const primaryData = hashedKey(version, primary.publicBody);
	const userIdData = concat(primaryData, Uint8Array.of(0xb4), u32(userIdBytes.length), userIdBytes);

	const certification =
		version === 6
			? await signature(primary, signatureType.positiveCertification, [...common, subpacket(subpacketType.primaryUserId, Uint8Array.of(1))], userIdData)
			: await signature(
					primary,
					signatureType.positiveCertification,
					[...common, primaryFlags, ...expiry, ...preferences, subpacket(subpacketType.primaryUserId, Uint8Array.of(1))],
					userIdData,
				);
	const directKey =
		version === 6 ? await signature(primary, signatureType.directKey, [...common, primaryFlags, ...expiry, ...preferences], primaryData) : new Uint8Array();
	const binding = await signature(
		primary,
		signatureType.subkeyBinding,
		[...common, subpacket(subpacketType.keyFlags, Uint8Array.of(0x0c)), ...expiry],
		concat(primaryData, hashedKey(version, subkey.publicBody)),
	);

	const userIdPacket = packet(tag.userId, userIdBytes);
	const publicBlock = concat(
		packet(tag.publicKey, primary.publicBody),
		directKey,
		userIdPacket,
		certification,
		packet(tag.publicSubkey, subkey.publicBody),
		binding,
	);
	const privateBlock = concat(
		packet(tag.secretKey, await secretBody(primary, options.passphrase)),
		directKey,
		userIdPacket,
		certification,
		packet(tag.secretSubkey, await secretBody(subkey, options.passphrase)),
		binding,
	);

	for (const material of [generated.primary, generated.subkey]) {
		material.wipe();
		material.secretMaterial.fill(0);
	}

	return {
		publicKey: armor("PUBLIC", publicBlock, version === 4),
		privateKey: armor("PRIVATE", privateBlock, version === 4),
		fingerprint: [...primary.fingerprint]
			.map((byte) => byte.toString(16).padStart(2, "0"))
			.join("")
			.toUpperCase(),
		userId,
	};
}
