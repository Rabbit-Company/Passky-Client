import Ed25519 from "@rabbit-company/ed25519";
import MlDsa from "@rabbit-company/ml-dsa";

import { isPublicSuffix } from "./public-suffix.ts";

export interface StoredPasskey {
	rpId: string;
	credentialId: string;
	userHandle: string;
	userName: string;
	userDisplayName: string;
	privateKey: string;
	algorithm: number;
	created: string;
	/** When the website said that it no longer accepts this passkey, as an ISO 8601 time. */
	siteRemovedAt?: string;
}

export interface PasskeyCreationOptions {
	rp: { id?: string; name?: string };
	user: { id: string; name: string; displayName?: string };
	challenge: string;
	pubKeyCredParams?: { type: string; alg: number }[];
	excludeCredentials?: { id: string }[];
}

export interface PasskeyRequestOptions {
	rpId?: string;
	challenge: string;
	allowCredentials?: { id: string }[];
}

export interface PasskeyRegistration {
	id: string;
	rawId: string;
	type: "public-key";
	authenticatorAttachment: "platform";
	response: {
		clientDataJSON: string;
		attestationObject: string;
		authenticatorData: string;
		publicKey: string;
		publicKeyAlgorithm: number;
		transports: string[];
	};
	clientExtensionResults: Record<string, never>;
}

export interface PasskeyAssertion {
	id: string;
	rawId: string;
	type: "public-key";
	authenticatorAttachment: "platform";
	response: {
		clientDataJSON: string;
		authenticatorData: string;
		signature: string;
		userHandle: string;
	};
	clientExtensionResults: Record<string, never>;
}

export interface PasskeyCaller {
	origin: string;
	rpId?: string;
	clientDataHash?: string;
}

type Caller = string | PasskeyCaller;

const callerOf = (caller: Caller): PasskeyCaller => (typeof caller === "string" ? { origin: caller } : caller);

export type PasskeyProblem = "invalid-origin" | "invalid-rp" | "invalid-options" | "unsupported-algorithm" | "excluded";

export class PasskeyError extends Error {
	constructor(readonly problem: PasskeyProblem) {
		super(problem);
		this.name = "PasskeyError";
	}
}

/**
 * COSE numbers of the algorithms Passky makes passkeys with. The fully specified numbers of RFC 9864 (ESP256, Ed25519 and
 * the others) name the same keys as the older ones next to them. ML-DSA is post-quantum (RFC 9964).
 */
export const passkeyAlgorithms = {
	ES256: -7,
	ESP256: -9,
	ES384: -35,
	ESP384: -51,
	ES512: -36,
	ESP512: -52,
	EdDSA: -8,
	Ed25519: -19,
	ML_DSA_44: -48,
	ML_DSA_65: -49,
	ML_DSA_87: -50,
} as const;

const ES256 = passkeyAlgorithms.ES256;

type EcCurve = "P-256" | "P-384" | "P-521";
type KeyFamily =
	| { kind: "ec"; curve: EcCurve; hash: "SHA-256" | "SHA-384" | "SHA-512"; size: number; coseCurve: number }
	| { kind: "ed25519" }
	| { kind: "ml-dsa"; level: 44 | 65 | 87 };

const p256: KeyFamily = { kind: "ec", curve: "P-256", hash: "SHA-256", size: 32, coseCurve: 1 };
const p384: KeyFamily = { kind: "ec", curve: "P-384", hash: "SHA-384", size: 48, coseCurve: 2 };
const p521: KeyFamily = { kind: "ec", curve: "P-521", hash: "SHA-512", size: 66, coseCurve: 3 };

const families = new Map<number, KeyFamily>([
	[passkeyAlgorithms.ES256, p256],
	[passkeyAlgorithms.ESP256, p256],
	[passkeyAlgorithms.ES384, p384],
	[passkeyAlgorithms.ESP384, p384],
	[passkeyAlgorithms.ES512, p521],
	[passkeyAlgorithms.ESP512, p521],
	[passkeyAlgorithms.EdDSA, { kind: "ed25519" }],
	[passkeyAlgorithms.Ed25519, { kind: "ed25519" }],
	[passkeyAlgorithms.ML_DSA_44, { kind: "ml-dsa", level: 44 }],
	[passkeyAlgorithms.ML_DSA_65, { kind: "ml-dsa", level: 65 }],
	[passkeyAlgorithms.ML_DSA_87, { kind: "ml-dsa", level: 87 }],
]);

const mlDsaSets = { 44: MlDsa.ML_DSA_44, 65: MlDsa.ML_DSA_65, 87: MlDsa.ML_DSA_87 } as const;
// The last byte of the object identifiers id-ml-dsa-44, 65 and 87 (2.16.840.1.101.3.4.3.17 to 19).
const mlDsaOid = { 44: 0x11, 65: 0x12, 87: 0x13 } as const;
const ED25519_OID = Uint8Array.of(0x06, 0x03, 0x2b, 0x65, 0x70);

/** The name of a passkey's algorithm, such as "ML-DSA-65", or null for one Passky does not know. */
export function passkeyAlgorithmName(algorithm: number): string | null {
	const family = families.get(algorithm);
	if (!family) return null;
	if (family.kind === "ec") return `ECDSA ${family.curve}`;
	if (family.kind === "ed25519") return "Ed25519";
	return `ML-DSA-${family.level}`;
}

const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;
const FLAG_BACKUP_ELIGIBLE = 0x08;
const FLAG_BACKED_UP = 0x10;
const FLAG_ATTESTED_DATA = 0x40;
const SIGN_FLAGS = FLAG_USER_PRESENT | FLAG_USER_VERIFIED | FLAG_BACKUP_ELIGIBLE | FLAG_BACKED_UP;

const encoder = new TextEncoder();

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
	const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		result.set(part, offset);
		offset += part.length;
	}
	return result;
}

export function toBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
	if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new PasskeyError("invalid-options");
	const padded = text
		.replace(/-/g, "+")
		.replace(/_/g, "/")
		.padEnd(Math.ceil(text.length / 4) * 4, "=");
	return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
}

function cborHead(major: number, value: number): Uint8Array {
	if (value < 24) return Uint8Array.of((major << 5) | value);
	if (value < 0x100) return Uint8Array.of((major << 5) | 24, value);
	if (value < 0x10000) return Uint8Array.of((major << 5) | 25, value >> 8, value & 0xff);
	return Uint8Array.of((major << 5) | 26, (value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}

type Cbor = number | string | Uint8Array | [Cbor, Cbor][];

function cbor(value: Cbor): Uint8Array {
	if (typeof value === "number") return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
	if (typeof value === "string") {
		const bytes = encoder.encode(value);
		return concat(cborHead(3, bytes.length), bytes);
	}
	if (value instanceof Uint8Array) return concat(cborHead(2, value.length), value);
	return concat(cborHead(5, value.length), ...value.flatMap(([key, item]) => [cbor(key), cbor(item)]));
}

/** A DER element: the tag, the length in short or long form, and the content. */
function der(tag: number, content: Uint8Array): Uint8Array {
	const length = content.length;
	const head = length < 0x80 ? Uint8Array.of(length) : length < 0x100 ? Uint8Array.of(0x81, length) : Uint8Array.of(0x82, length >> 8, length & 0xff);
	return concat(Uint8Array.of(tag), head, content);
}

/** An ECDSA signature from WebCrypto (r then s, each `size` bytes) in the DER form WebAuthn sends. */
function rawSignatureToDer(raw: Uint8Array, size: number): Uint8Array {
	const integer = (bytes: Uint8Array) => {
		let start = 0;
		while (start < bytes.length - 1 && bytes[start] === 0) start += 1;
		const trimmed = bytes.subarray(start);
		return der(0x02, trimmed[0]! & 0x80 ? concat(Uint8Array.of(0), trimmed) : trimmed);
	};
	return der(0x30, concat(integer(raw.subarray(0, size)), integer(raw.subarray(size, 2 * size))));
}

const subjectPublicKeyInfo = (algorithmId: Uint8Array, publicKey: Uint8Array) =>
	der(0x30, concat(der(0x30, algorithmId), der(0x03, concat(Uint8Array.of(0), publicKey))));

const mlDsaAlgorithmId = (level: 44 | 65 | 87) => Uint8Array.of(0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, mlDsaOid[level]);

/** PKCS#8 around a 32 byte Ed25519 secret (RFC 8410) or ML-DSA seed (RFC 9881), the form Passky keeps them in. */
function seedPkcs8(family: KeyFamily, seed: Uint8Array): Uint8Array {
	const algorithmId = family.kind === "ml-dsa" ? mlDsaAlgorithmId(family.level) : ED25519_OID;
	const privateKey = family.kind === "ml-dsa" ? der(0x80, seed) : der(0x04, seed);
	return der(0x30, concat(Uint8Array.of(0x02, 0x01, 0x00), der(0x30, algorithmId), der(0x04, privateKey)));
}

/** The 32 byte seed in a key `seedPkcs8` made, after checking it is exactly that form. */
function seedFrom(family: KeyFamily, pkcs8: Uint8Array): Uint8Array {
	const expected = seedPkcs8(family, new Uint8Array(32));
	const prefix = expected.subarray(0, expected.length - 32);
	if (pkcs8.length !== expected.length || prefix.some((byte, index) => byte !== pkcs8[index])) throw new PasskeyError("invalid-options");
	return pkcs8.slice(prefix.length);
}

interface NewKey {
	coseKey: Uint8Array;
	spki: Uint8Array;
	pkcs8: Uint8Array;
}

/** Signs the data with a stored key: DER for ECDSA, raw for Ed25519 and ML-DSA (with an empty context). */
async function signWith(family: KeyFamily, pkcs8: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
	if (family.kind === "ec") {
		const key = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "ECDSA", namedCurve: family.curve }, false, ["sign"]);
		const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: family.hash }, key, data));
		return rawSignatureToDer(raw, family.size);
	}
	const seed = seedFrom(family, pkcs8);
	try {
		return family.kind === "ed25519" ? await Ed25519.sign(data, seed) : await mlDsaSets[family.level].sign(data, seed);
	} finally {
		seed.fill(0);
	}
}

/** A new key of the family as a COSE key, SubjectPublicKeyInfo and PKCS#8, after it signed and verified a test message. */
async function newKey(family: KeyFamily, algorithm: number): Promise<NewKey> {
	const check = crypto.getRandomValues(new Uint8Array(32));
	if (family.kind === "ec") {
		const keys = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: family.curve }, true, ["sign", "verify"])) as CryptoKeyPair;
		const point = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey));
		const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", keys.privateKey));
		const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: family.hash }, keys.privateKey, check));
		if (point.length !== 1 + 2 * family.size || !(await crypto.subtle.verify({ name: "ECDSA", hash: family.hash }, keys.publicKey, signature, check)))
			throw new Error("The new passkey failed its self-check");
		return {
			coseKey: cbor([
				[1, 2],
				[3, algorithm],
				[-1, family.coseCurve],
				[-2, point.subarray(1, 1 + family.size)],
				[-3, point.subarray(1 + family.size)],
			]),
			spki: new Uint8Array(await crypto.subtle.exportKey("spki", keys.publicKey)),
			pkcs8,
		};
	}

	const pair = family.kind === "ed25519" ? await Ed25519.generateKeyPair() : await mlDsaSets[family.level].generateKeyPair();
	const verify = family.kind === "ed25519" ? Ed25519.verify : mlDsaSets[family.level].verify;
	const pkcs8 = seedPkcs8(family, pair.secretKey);
	pair.secretKey.fill(0);
	const signature = await signWith(family, new Uint8Array(pkcs8), check);
	if (!(await verify(signature, check, pair.publicKey))) throw new Error("The new passkey failed its self-check");
	return family.kind === "ed25519"
		? {
				coseKey: cbor([
					[1, 1],
					[3, algorithm],
					[-1, 6],
					[-2, pair.publicKey],
				]),
				spki: subjectPublicKeyInfo(ED25519_OID, pair.publicKey),
				pkcs8,
			}
		: {
				coseKey: cbor([
					[1, 7],
					[3, algorithm],
					[-1, pair.publicKey],
				]),
				spki: subjectPublicKeyInfo(mlDsaAlgorithmId(family.level), pair.publicKey),
				pkcs8,
			};
}

/**
 * Makes a key with the first algorithm in the site's list that Passky supports, as WebAuthn asks: the site lists them
 * from the one it prefers most. A key that cannot be made on this device, or fails its self-check, gives way to the next
 * one in the list. With no list, WebAuthn's default is ES256.
 */
async function keyForSite(parameters: PasskeyCreationOptions["pubKeyCredParams"]): Promise<{ algorithm: number; key: NewKey }> {
	const wanted =
		parameters && parameters.length > 0 ? parameters.filter((parameter) => parameter.type === "public-key").map((parameter) => parameter.alg) : [ES256];
	const supported = [...new Set(wanted)].filter((algorithm) => families.has(algorithm));
	if (supported.length === 0) throw new PasskeyError("unsupported-algorithm");
	for (const algorithm of supported) {
		try {
			return { algorithm, key: await newKey(families.get(algorithm)!, algorithm) };
		} catch {
			// This device can not make that key, so the next algorithm the site accepts is tried.
		}
	}
	throw new PasskeyError("unsupported-algorithm");
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
	return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

function originHost(origin: string): URL {
	let url: URL;
	try {
		url = new URL(origin);
	} catch {
		throw new PasskeyError("invalid-origin");
	}
	const local = url.hostname === "localhost";
	if (url.origin !== origin || !(url.protocol === "https:" || (url.protocol === "http:" && local))) throw new PasskeyError("invalid-origin");
	return url;
}

export function rpIdFor(origin: string, requested: string | undefined): string {
	const host = originHost(origin).hostname;
	const rpId = (requested ?? host).toLowerCase();
	const ip = /^[\d.]+$/.test(rpId) || rpId.includes(":");
	if (ip || (rpId !== "localhost" && isPublicSuffix(rpId))) throw new PasskeyError("invalid-rp");
	if (host !== rpId && !host.endsWith(`.${rpId}`)) throw new PasskeyError("invalid-rp");
	return rpId;
}

export function callerRpId(caller: Caller, requested: string | undefined): string {
	const { origin, rpId: verified } = callerOf(caller);
	if (verified === undefined) return rpIdFor(origin, requested);

	const rpId = verified.toLowerCase();
	const ip = /^[\d.]+$/.test(rpId) || rpId.includes(":");
	if (ip || isPublicSuffix(rpId) || (requested !== undefined && requested.toLowerCase() !== rpId)) throw new PasskeyError("invalid-rp");
	return rpId;
}

function clientData(type: "webauthn.create" | "webauthn.get", challenge: string, origin: string): Uint8Array<ArrayBuffer> {
	fromBase64Url(challenge);
	return encoder.encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
}

/** A passkey saved in the vault, or null when the item holds something else. */
export function readPasskey(data: string): StoredPasskey | null {
	try {
		const value = JSON.parse(data) as Partial<StoredPasskey>;
		const text = (field: keyof StoredPasskey) => typeof value[field] === "string";
		return text("rpId") && text("credentialId") && text("userHandle") && text("privateKey") && typeof value.algorithm === "number"
			? (value as StoredPasskey)
			: null;
	} catch {
		return null;
	}
}

/**
 * Makes a new passkey. A silent one is the upgrade a website asks for right after a password sign-in. Nobody approved
 * it just now, so its flags say that the user was neither present nor verified, which is what websites expect then.
 */
export async function createPasskey(
	options: PasskeyCreationOptions,
	caller: Caller,
	existing: readonly StoredPasskey[] = [],
	{ silent = false }: { silent?: boolean } = {},
): Promise<{ passkey: StoredPasskey; response: PasskeyRegistration }> {
	const { origin } = callerOf(caller);
	const rpId = callerRpId(caller, options.rp.id);
	if (!options.user?.id || typeof options.user.name !== "string") throw new PasskeyError("invalid-options");

	const excluded = new Set((options.excludeCredentials ?? []).map((descriptor) => descriptor.id));
	if (existing.some((passkey) => passkey.rpId === rpId && excluded.has(passkey.credentialId))) throw new PasskeyError("excluded");

	const { algorithm, key } = await keyForSite(options.pubKeyCredParams);
	const { coseKey, spki, pkcs8 } = key;
	const credentialId = crypto.getRandomValues(new Uint8Array(16));

	const authenticatorData = concat(
		await sha256(encoder.encode(rpId)),
		Uint8Array.of((silent ? FLAG_BACKUP_ELIGIBLE | FLAG_BACKED_UP : SIGN_FLAGS) | FLAG_ATTESTED_DATA),
		new Uint8Array(4),
		new Uint8Array(16),
		Uint8Array.of(credentialId.length >> 8, credentialId.length & 0xff),
		credentialId,
		coseKey,
	);
	const attestationObject = cbor([
		["fmt", "none"],
		["attStmt", []],
		["authData", authenticatorData],
	]);

	const passkey: StoredPasskey = {
		rpId,
		credentialId: toBase64Url(credentialId),
		userHandle: options.user.id,
		userName: options.user.name,
		userDisplayName: options.user.displayName ?? options.user.name,
		privateKey: toBase64Url(pkcs8),
		algorithm,
		created: new Date().toISOString(),
	};
	pkcs8.fill(0);

	return {
		passkey,
		response: {
			id: passkey.credentialId,
			rawId: passkey.credentialId,
			type: "public-key",
			authenticatorAttachment: "platform",
			response: {
				clientDataJSON: toBase64Url(clientData("webauthn.create", options.challenge, origin)),
				attestationObject: toBase64Url(attestationObject),
				authenticatorData: toBase64Url(authenticatorData),
				publicKey: toBase64Url(spki),
				publicKeyAlgorithm: algorithm,
				transports: ["internal", "hybrid"],
			},
			clientExtensionResults: {},
		},
	};
}

export function matchingPasskeys(passkeys: readonly StoredPasskey[], options: PasskeyRequestOptions, caller: Caller): StoredPasskey[] {
	const rpId = callerRpId(caller, options.rpId);
	const allowed = new Set((options.allowCredentials ?? []).map((descriptor) => descriptor.id));
	// A passkey the website said it no longer accepts is offered only when the website asks for it by its ID.
	return passkeys.filter((passkey) => passkey.rpId === rpId && (allowed.size === 0 ? !passkey.siteRemovedAt : allowed.has(passkey.credentialId)));
}

export async function signPasskey(passkey: StoredPasskey, options: PasskeyRequestOptions, caller: Caller): Promise<PasskeyAssertion> {
	const { origin, clientDataHash } = callerOf(caller);
	const rpId = callerRpId(caller, options.rpId);
	if (passkey.rpId !== rpId) throw new PasskeyError("invalid-rp");

	const family = families.get(passkey.algorithm);
	if (!family) throw new PasskeyError("unsupported-algorithm");

	const authenticatorData = concat(await sha256(encoder.encode(rpId)), Uint8Array.of(SIGN_FLAGS), new Uint8Array(4));
	const clientDataJSON = clientData("webauthn.get", options.challenge, origin);
	const hash = clientDataHash ? fromBase64Url(clientDataHash) : await sha256(clientDataJSON);
	if (hash.length !== 32) throw new PasskeyError("invalid-options");
	const signature = await signWith(family, fromBase64Url(passkey.privateKey), concat(authenticatorData, hash));

	return {
		id: passkey.credentialId,
		rawId: passkey.credentialId,
		type: "public-key",
		authenticatorAttachment: "platform",
		response: {
			clientDataJSON: toBase64Url(clientDataJSON),
			authenticatorData: toBase64Url(authenticatorData),
			signature: toBase64Url(signature),
			userHandle: passkey.userHandle,
		},
		clientExtensionResults: {},
	};
}
