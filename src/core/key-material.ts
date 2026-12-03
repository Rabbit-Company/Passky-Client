/**
 * Key pairs for the SSH and PGP generators. Each one is checked before it is returned, so a broken platform
 * implementation (a bad random generator, a faulty RSA or curve routine) gives an error instead of a weak key:
 * RSA keys are checked number by number, and every key must sign and verify, or agree on a secret, through the
 * exported secret values that will be saved.
 */
import { Ed448, X448 } from "@rabbit-company/curve448";
import MlDsa from "@rabbit-company/ml-dsa";
import MlKem from "@rabbit-company/ml-kem";

export class KeyCheckError extends Error {}

export type RsaBits = 3072 | 4096;
export type NistCurve = "P-384" | "P-521";

const CHECK_MESSAGE = new TextEncoder().encode("Passky key self-check");

const curveInfo: Record<NistCurve, { size: number; order: bigint }> = {
	"P-384": {
		size: 48,
		order: 0xffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973n,
	},
	"P-521": {
		size: 66,
		order: 0x01fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffa51868783bf2f966b7fcc0148f709a5d03bb5c9b8899c47aebb6fb71e91386409n,
	},
};

function fail(what: string): never {
	throw new KeyCheckError(what);
}

function fromBase64Url(text: string | undefined): Uint8Array {
	if (!text) fail("missing key value");
	const base64 = text.replace(/-/g, "+").replace(/_/g, "/");
	return Uint8Array.from(atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4)), (character) => character.charCodeAt(0));
}

function toBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function toBigInt(bytes: Uint8Array): bigint {
	let value = 0n;
	for (const byte of bytes) value = (value << 8n) | BigInt(byte);
	return value;
}

/** Big-endian bytes of a non-negative number, at least `length` bytes long. */
export function fromBigInt(value: bigint, length = 0): Uint8Array {
	let hex = value.toString(16);
	if (hex.length % 2) hex = `0${hex}`;
	const bytes = Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
	if (bytes.length >= length) return bytes;
	const padded = new Uint8Array(length);
	padded.set(bytes, length - bytes.length);
	return padded;
}

function bitLength(value: bigint): number {
	return value === 0n ? 0 : value.toString(2).length;
}

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
	let result = 1n;
	base %= modulus;
	while (exponent > 0n) {
		if (exponent & 1n) result = (result * base) % modulus;
		base = (base * base) % modulus;
		exponent >>= 1n;
	}
	return result;
}

function gcd(a: bigint, b: bigint): bigint {
	while (b) [a, b] = [b, a % b];
	return a;
}

/** The inverse of `value` modulo `modulus`, which must be coprime to it. */
export function modInverse(value: bigint, modulus: bigint): bigint {
	let [oldR, r] = [value % modulus, modulus];
	let [oldS, s] = [1n, 0n];
	while (r) {
		const quotient = oldR / r;
		[oldR, r] = [r, oldR - quotient * r];
		[oldS, s] = [s, oldS - quotient * s];
	}
	if (oldR !== 1n) fail("numbers are not coprime");
	return ((oldS % modulus) + modulus) % modulus;
}

function randomBelow(limit: bigint): bigint {
	const length = Math.ceil(bitLength(limit) / 8) + 8;
	return toBigInt(crypto.getRandomValues(new Uint8Array(length))) % limit;
}

/** Miller-Rabin with random bases. */
export function isProbablePrime(candidate: bigint, rounds = 4): boolean {
	if (candidate < 4n) return candidate === 2n || candidate === 3n;
	if (!(candidate & 1n)) return false;
	for (const small of [3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n]) if (candidate % small === 0n) return candidate === small;

	let odd = candidate - 1n;
	let twos = 0;
	while (!(odd & 1n)) {
		odd >>= 1n;
		twos += 1;
	}
	for (let round = 0; round < rounds; round += 1) {
		const base = 2n + randomBelow(candidate - 3n);
		let x = modPow(base, odd, candidate);
		if (x === 1n || x === candidate - 1n) continue;
		let composite = true;
		for (let step = 1; step < twos; step += 1) {
			x = (x * x) % candidate;
			if (x === candidate - 1n) {
				composite = false;
				break;
			}
		}
		if (composite) return false;
	}
	return true;
}

export interface RsaParts {
	n: bigint;
	e: bigint;
	d: bigint;
	p: bigint;
	q: bigint;
	dp: bigint;
	dq: bigint;
	qi: bigint;
}

/**
 * Checks an RSA key the way FIPS 186-5 describes a sound one: the modulus has the asked size and is the product of
 * two primes of half that size that are far apart, e is 65537, d is large and inverts e, and the CRT values match.
 */
export function checkRsaParts(parts: RsaParts, bits: number): void {
	const { n, e, d, p, q, dp, dq, qi } = parts;
	if (bitLength(n) !== bits) fail("modulus has the wrong size");
	if (e !== 65537n) fail("public exponent is not 65537");
	if (p * q !== n) fail("primes do not multiply to the modulus");
	if (bitLength(p) !== bits / 2 || bitLength(q) !== bits / 2) fail("primes have the wrong size");
	const distance = p > q ? p - q : q - p;
	if (bitLength(distance) <= bits / 2 - 100) fail("primes are too close");
	if (bitLength(d) <= bits / 2) fail("private exponent is too small");

	const lambda = ((p - 1n) * (q - 1n)) / gcd(p - 1n, q - 1n);
	if ((e * d) % lambda !== 1n) fail("private exponent does not invert the public one");
	if (dp !== d % (p - 1n) || dq !== d % (q - 1n) || (qi * q) % p !== 1n) fail("CRT values do not match");
	if (!isProbablePrime(p) || !isProbablePrime(q)) fail("a factor is not prime");
}

async function pairwiseSignature(
	sign: (data: Uint8Array) => Promise<Uint8Array>,
	verify: (signature: Uint8Array, data: Uint8Array) => Promise<boolean>,
): Promise<void> {
	const signature = await sign(CHECK_MESSAGE);
	const changed = CHECK_MESSAGE.slice();
	changed[0]! ^= 1;
	if (!(await verify(signature, CHECK_MESSAGE)) || (await verify(signature, changed))) fail("the key does not sign and verify");
}

const rsaAlgorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-512" } as const;

export interface RsaKey {
	bits: RsaBits;
	parts: RsaParts;
	/** RSASSA-PKCS1-v1_5 with SHA-512 over `data`. */
	sign(data: Uint8Array): Promise<Uint8Array>;
}

export async function generateRsa(bits: RsaBits): Promise<RsaKey> {
	const pair = (await crypto.subtle.generateKey({ ...rsaAlgorithm, modulusLength: bits, publicExponent: Uint8Array.of(1, 0, 1) }, true, [
		"sign",
		"verify",
	])) as CryptoKeyPair;
	const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
	const value = (name: keyof JsonWebKey) => toBigInt(fromBase64Url(jwk[name] as string | undefined));
	const parts: RsaParts = { n: value("n"), e: value("e"), d: value("d"), p: value("p"), q: value("q"), dp: value("dp"), dq: value("dq"), qi: value("qi") };
	checkRsaParts(parts, bits);

	const size = bits / 8;
	const half = bits / 16;
	const exported: JsonWebKey = {
		kty: "RSA",
		alg: "RS512",
		n: toBase64Url(fromBigInt(parts.n, size)),
		e: toBase64Url(fromBigInt(parts.e)),
		d: toBase64Url(fromBigInt(parts.d, size)),
		p: toBase64Url(fromBigInt(parts.p, half)),
		q: toBase64Url(fromBigInt(parts.q, half)),
		dp: toBase64Url(fromBigInt(parts.dp, half)),
		dq: toBase64Url(fromBigInt(parts.dq, half)),
		qi: toBase64Url(fromBigInt(parts.qi, half)),
	};
	const privateKey = await crypto.subtle.importKey("jwk", exported, rsaAlgorithm, false, ["sign"]);
	const publicKey = await crypto.subtle.importKey("jwk", { kty: "RSA", alg: "RS512", n: exported.n, e: exported.e }, rsaAlgorithm, false, ["verify"]);
	const sign = async (data: Uint8Array) => new Uint8Array(await crypto.subtle.sign(rsaAlgorithm, privateKey, new Uint8Array(data)));
	await pairwiseSignature(sign, async (signature, data) => crypto.subtle.verify(rsaAlgorithm, publicKey, new Uint8Array(signature), new Uint8Array(data)));

	return { bits, parts, sign };
}

export interface EcKey {
	curve: NistCurve;
	/** Uncompressed point: 0x04, x, y. */
	publicKey: Uint8Array;
	/** The private scalar, big-endian at the full field size. */
	secret: Uint8Array;
}

export interface EcdsaKey extends EcKey {
	/** ECDSA with SHA-512 over `data`: r followed by s, each at the field size. */
	sign(data: Uint8Array): Promise<Uint8Array>;
}

async function ecKeys(name: "ECDSA" | "ECDH", curve: NistCurve): Promise<{ publicKey: Uint8Array; secret: Uint8Array; jwk: JsonWebKey }> {
	const { size, order } = curveInfo[curve];
	const pair = (await crypto.subtle.generateKey({ name, namedCurve: curve }, true, name === "ECDSA" ? ["sign", "verify"] : ["deriveBits"])) as CryptoKeyPair;
	const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
	const x = fromBase64Url(jwk.x);
	const y = fromBase64Url(jwk.y);
	const secret = fromBase64Url(jwk.d);
	if (x.length !== size || y.length !== size || secret.length !== size) fail("curve values have the wrong size");
	const scalar = toBigInt(secret);
	if (scalar === 0n || scalar >= order) fail("private scalar is out of range");

	const publicKey = new Uint8Array(1 + 2 * size);
	publicKey[0] = 4;
	publicKey.set(x, 1);
	publicKey.set(y, 1 + size);
	const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
	if (raw.length !== publicKey.length || raw.some((byte, index) => byte !== publicKey[index])) fail("public key exports disagree");
	return { publicKey, secret, jwk: { kty: "EC", crv: curve, x: jwk.x, y: jwk.y, d: jwk.d } };
}

export async function generateEcdsa(curve: NistCurve): Promise<EcdsaKey> {
	const { publicKey, secret, jwk } = await ecKeys("ECDSA", curve);
	const algorithm = { name: "ECDSA", namedCurve: curve, hash: "SHA-512" };
	const privateKey = await crypto.subtle.importKey("jwk", jwk, algorithm, false, ["sign"]);
	const verifier = await crypto.subtle.importKey("raw", new Uint8Array(publicKey), algorithm, false, ["verify"]);
	const sign = async (data: Uint8Array) => new Uint8Array(await crypto.subtle.sign(algorithm, privateKey, new Uint8Array(data)));
	await pairwiseSignature(sign, async (signature, data) => crypto.subtle.verify(algorithm, verifier, new Uint8Array(signature), new Uint8Array(data)));
	return { curve, publicKey, secret, sign };
}

export async function generateEcdh(curve: NistCurve): Promise<EcKey> {
	const { publicKey, secret, jwk } = await ecKeys("ECDH", curve);
	const algorithm = { name: "ECDH", namedCurve: curve };
	const privateKey = await crypto.subtle.importKey("jwk", jwk, algorithm, false, ["deriveBits"]);
	const peer = (await crypto.subtle.generateKey(algorithm, false, ["deriveBits"])) as CryptoKeyPair;
	const ownPublic = await crypto.subtle.importKey("raw", new Uint8Array(publicKey), algorithm, false, []);
	const ours = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: peer.publicKey }, privateKey, null));
	const theirs = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: ownPublic }, peer.privateKey, null));
	if (ours.length === 0 || ours.some((byte, index) => byte !== theirs[index])) fail("the key does not agree on a secret");
	return { curve, publicKey, secret };
}

export interface EdKey {
	publicKey: Uint8Array;
	secret: Uint8Array;
	sign(data: Uint8Array): Promise<Uint8Array>;
}

export interface AgreementKey {
	publicKey: Uint8Array;
	secret: Uint8Array;
}

const ED25519_PKCS8 = Uint8Array.of(0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20);
const X25519_PKCS8 = Uint8Array.of(0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20);

function pkcs8(prefix: Uint8Array, secret: Uint8Array): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(prefix.length + secret.length);
	bytes.set(prefix);
	bytes.set(secret, prefix.length);
	return bytes;
}

async function rawPair(name: "Ed25519" | "X25519"): Promise<{ publicKey: Uint8Array; secret: Uint8Array }> {
	const pair = (await crypto.subtle.generateKey({ name }, true, name === "Ed25519" ? ["sign", "verify"] : ["deriveBits"])) as CryptoKeyPair;
	const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
	const exported = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
	const secret = exported.slice(exported.length - 32);
	exported.fill(0);
	if (publicKey.length !== 32) fail("public key has the wrong size");
	return { publicKey, secret };
}

export async function generateEd25519(): Promise<EdKey> {
	const { publicKey, secret } = await rawPair("Ed25519");
	const encoded = pkcs8(ED25519_PKCS8, secret);
	const privateKey = await crypto.subtle.importKey("pkcs8", encoded, "Ed25519", false, ["sign"]);
	encoded.fill(0);
	const verifier = await crypto.subtle.importKey("raw", new Uint8Array(publicKey), "Ed25519", false, ["verify"]);
	const sign = async (data: Uint8Array) => new Uint8Array(await crypto.subtle.sign("Ed25519", privateKey, new Uint8Array(data)));
	await pairwiseSignature(sign, async (signature, data) => crypto.subtle.verify("Ed25519", verifier, new Uint8Array(signature), new Uint8Array(data)));
	return { publicKey, secret, sign };
}

export async function generateX25519(): Promise<AgreementKey> {
	const { publicKey, secret } = await rawPair("X25519");
	const encoded = pkcs8(X25519_PKCS8, secret);
	const privateKey = await crypto.subtle.importKey("pkcs8", encoded, "X25519", false, ["deriveBits"]);
	encoded.fill(0);
	const peer = (await crypto.subtle.generateKey({ name: "X25519" }, false, ["deriveBits"])) as CryptoKeyPair;
	const ownPublic = await crypto.subtle.importKey("raw", new Uint8Array(publicKey), "X25519", false, []);
	const ours = new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: peer.publicKey }, privateKey, 256));
	const theirs = new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: ownPublic }, peer.privateKey, 256));
	if (ours.some((byte, index) => byte !== theirs[index])) fail("the key does not agree on a secret");
	return { publicKey, secret };
}

export async function generateEd448(): Promise<EdKey> {
	const { publicKey, secretKey } = await Ed448.generateKeyPair();
	const sign = (data: Uint8Array) => Ed448.sign(data, secretKey);
	await pairwiseSignature(sign, (signature, data) => Ed448.verify(signature, data, publicKey));
	return { publicKey, secret: secretKey, sign };
}

export async function generateX448(): Promise<AgreementKey> {
	const own = await X448.generateKeyPair();
	const peer = await X448.generateKeyPair();
	const ours = await X448.sharedSecret(own.secretKey, peer.publicKey);
	const theirs = await X448.sharedSecret(peer.secretKey, own.publicKey);
	if (ours.some((byte, index) => byte !== theirs[index])) fail("the key does not agree on a secret");
	return { publicKey: own.publicKey, secret: own.secretKey };
}

export type MlDsaLevel = 44 | 65 | 87;

export interface MlDsaKey {
	level: MlDsaLevel;
	publicKey: Uint8Array;
	/** The 32 byte FIPS 204 seed. */
	secret: Uint8Array;
	sign(data: Uint8Array, context?: Uint8Array): Promise<Uint8Array>;
}

const mlDsaSets = { 44: MlDsa.ML_DSA_44, 65: MlDsa.ML_DSA_65, 87: MlDsa.ML_DSA_87 } as const;

export async function generateMlDsa(level: MlDsaLevel): Promise<MlDsaKey> {
	const set = mlDsaSets[level];
	const { publicKey, secretKey } = await set.generateKeyPair();
	const sign = (data: Uint8Array, context?: Uint8Array) => set.sign(data, secretKey, { context });
	await pairwiseSignature(sign, (signature, data) => set.verify(signature, data, publicKey));
	return { level, publicKey, secret: secretKey, sign };
}

export type MlKemLevel = 768 | 1024;

const mlKemSets = { 768: MlKem.ML_KEM_768, 1024: MlKem.ML_KEM_1024 } as const;

export async function generateMlKem(level: MlKemLevel): Promise<AgreementKey> {
	const set = mlKemSets[level];
	const { publicKey, secretKey } = await set.generateKeyPair();
	const { ciphertext, sharedSecret } = await set.encapsulate(publicKey);
	const received = await set.decapsulate(ciphertext, secretKey);
	if (received.some((byte, index) => byte !== sharedSecret[index])) fail("the key does not agree on a secret");
	sharedSecret.fill(0);
	received.fill(0);
	return { publicKey, secret: secretKey };
}
