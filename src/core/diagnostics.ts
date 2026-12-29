import Argon2id from "@rabbit-company/argon2id";
import { bcryptPbkdf } from "@rabbit-company/bcrypt-pbkdf";
import Blake2b from "@rabbit-company/blake2b";
import { Ed448, X448 } from "@rabbit-company/curve448";
import Ed25519 from "@rabbit-company/ed25519";
import MlDsa from "@rabbit-company/ml-dsa";
import MlKem from "@rabbit-company/ml-kem";
import { decryptEntry, deriveKeys, encryptEntry, type Entry, type VaultKey } from "@rabbit-company/passky-api";
import { generateTOTP } from "@rabbit-company/totp";
import XWing from "@rabbit-company/x-wing";
import XChaCha20 from "@rabbit-company/xchacha20";
import XChaCha20Poly1305 from "@rabbit-company/xchacha20/poly1305";

import * as known from "./diagnostics-vectors.ts";
import { defaultGeneratorOptions, generatePassword, generateSecret } from "./generator.ts";
import { checkRsaParts, toBigInt } from "./key-material.ts";

export type CheckStatus = "pass" | "fail" | "skip";

export interface Check {
	group: string;
	name: string;
	/** Throws when the device gets a wrong answer. Returns an optional note for the report. */
	run(): Promise<string | void>;
}

export interface CheckResult {
	check: Check;
	status: CheckStatus;
	detail: string;
	ms: number;
}

export interface DiagnosticsInfo {
	version: string;
	build: string;
	platform: string;
	server: string;
	language: string;
	theme: string;
	layout: string;
}

/** Thrown by a check that can not run on this device, as opposed to one that ran and failed. */
export class SkipCheck extends Error {}

const encoder = new TextEncoder();
const checkTimeout = 60_000;

const toHex = (bytes: ArrayBuffer | Uint8Array) =>
	Array.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
const concat = (...parts: Uint8Array[]) => {
	const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
	parts.reduce((offset, part) => (out.set(part, offset), offset + part.length), 0);
	return out;
};
// PKCS#8 headers for a raw 32 byte Ed25519 or X25519 private key (RFC 8410).
const ed25519Pkcs8 = fromHex("302e020100300506032b657004220420");
const x25519Pkcs8 = fromHex("302e020100300506032b656e04220420");
const rsaAlgorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-512" } as const;
const short = (text: string) => (text.length > 24 ? `${text.slice(0, 16)}...${text.slice(-6)}` : text);

function same(label: string, actual: unknown, expected: unknown): void {
	if (actual === expected) return;
	throw new Error(`${label}: expected ${short(String(expected))}, got ${short(String(actual))}`);
}

async function rejects(label: string, work: () => Promise<unknown>): Promise<void> {
	let accepted = false;
	try {
		await work();
		accepted = true;
	} catch {
		// Expected.
	}
	if (accepted) throw new Error(`${label} was accepted`);
}

function needSubtle(): SubtleCrypto {
	if (!globalThis.crypto?.subtle) throw new Error("crypto.subtle is missing (the page is not a secure context?)");
	return crypto.subtle;
}

function sameEntry(label: string, actual: Entry, expected: Entry): void {
	for (const field of Object.keys(expected) as (keyof Entry)[]) same(`${label} ${field}`, actual[field], expected[field]);
}

/** The URL argon2id resolves its worker against: the bundle sits next to argon2id_worker.js. */
function argon2idWorkerUrl(): URL {
	return new URL("./argon2id_worker.js", import.meta.url);
}

async function hashInWorker(url: URL): Promise<string> {
	return new Promise((resolve, reject) => {
		const worker = new Worker(url, { type: "module" });
		const timer = setTimeout(() => finish(() => reject(new Error("the worker did not answer in 30 seconds"))), 30_000);
		const finish = (settle: () => void) => {
			clearTimeout(timer);
			worker.terminate();
			settle();
		};
		worker.onmessage = ({ data }) => finish(() => (data.error ? reject(new Error(String(data.error))) : resolve(data.output)));
		worker.onerror = (event) => finish(() => reject(new Error(event.message || "the worker failed to start")));
		worker.postMessage([encoder.encode(known.argon2id.password), encoder.encode(known.argon2id.salt), 1, 4096, 3, 32]);
	});
}

export function diagnosticChecks(): Check[] {
	return [
		{
			group: "Runtime",
			name: "Secure random numbers",
			async run() {
				if (!globalThis.crypto?.getRandomValues) throw new Error("crypto.getRandomValues is missing");
				const first = crypto.getRandomValues(new Uint8Array(32));
				const second = crypto.getRandomValues(new Uint8Array(32));
				if (toHex(first) === toHex(second) || new Set(first).size < 8) throw new Error("the values are not random");
			},
		},
		{
			group: "Runtime",
			name: "WebAssembly",
			async run() {
				if (typeof WebAssembly !== "object") throw new Error("WebAssembly is not available");
				const { instance } = await WebAssembly.instantiate(new Uint8Array(known.wasmAdd));
				same("2 + 40", (instance.exports.add as (a: number, b: number) => number)(2, 40), 42);
			},
		},
		{
			group: "Runtime",
			name: "Argon2id in a Web Worker",
			async run() {
				if (typeof Worker === "undefined") throw new SkipCheck("Web Workers are not available, so hashing runs on the main thread");
				const url = argon2idWorkerUrl();
				const served = await fetch(url, { method: "HEAD" }).then(
					(response) => response.ok,
					() => false,
				);
				if (!served) throw new Error(`${url.pathname.split("/").pop()} is not served, so hashing runs on the main thread`);
				same("hash", await hashInWorker(url), known.argon2id.small);
			},
		},
		{
			group: "WebCrypto",
			name: "SHA-1, SHA-256 and SHA-512",
			async run() {
				const subtle = needSubtle();
				const message = encoder.encode("abc");
				same("SHA-1", toHex(await subtle.digest("SHA-1", message)), known.abc.sha1);
				same("SHA-256", toHex(await subtle.digest("SHA-256", message)), known.abc.sha256);
				same("SHA-512", toHex(await subtle.digest("SHA-512", message)), known.abc.sha512);
			},
		},
		{
			group: "WebCrypto",
			name: "AES-256-CBC",
			async run() {
				const subtle = needSubtle();
				const key = await subtle.importKey("raw", fromHex(known.aesCbc.key), "AES-CBC", false, ["encrypt", "decrypt"]);
				const iv = fromHex(known.aesCbc.iv);
				const encrypted = new Uint8Array(await subtle.encrypt({ name: "AES-CBC", iv }, key, fromHex(known.aesCbc.plaintext)));
				same("ciphertext", toHex(encrypted.subarray(0, 16)), known.aesCbc.ciphertext);
				same("decrypted", toHex(await subtle.decrypt({ name: "AES-CBC", iv }, key, encrypted)), known.aesCbc.plaintext);
			},
		},
		{
			group: "WebCrypto",
			name: "ECDSA P-256 (passkeys)",
			async run() {
				const subtle = needSubtle();
				const algorithm = { name: "ECDSA", hash: "SHA-256" };
				const keys = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
				const signature = await subtle.sign(algorithm, keys.privateKey, encoder.encode("passky"));
				same("signature", await subtle.verify(algorithm, keys.publicKey, signature, encoder.encode("passky")), true);
				same("signature over other data", await subtle.verify(algorithm, keys.publicKey, signature, encoder.encode("passkx")), false);
				await subtle.exportKey("pkcs8", keys.privateKey);
			},
		},
		{
			group: "WebCrypto",
			name: "RSA (SSH and PGP keys)",
			async run() {
				const subtle = needSubtle();
				const { message, pkcs8, signature } = known.rsa;
				const privateKey = await subtle.importKey("pkcs8", fromBase64(pkcs8), rsaAlgorithm, true, ["sign"]);
				same("signature", btoa(String.fromCharCode(...new Uint8Array(await subtle.sign(rsaAlgorithm, privateKey, encoder.encode(message))))), signature);

				const jwk = await subtle.exportKey("jwk", privateKey);
				const publicKey = await subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e }, rsaAlgorithm, false, ["verify"]);
				same("verified", await subtle.verify(rsaAlgorithm, publicKey, fromBase64(signature), encoder.encode(message)), true);
				same("verified other data", await subtle.verify(rsaAlgorithm, publicKey, fromBase64(signature), encoder.encode("passkz")), false);

				const value = (name: "n" | "e" | "d" | "p" | "q" | "dp" | "dq" | "qi") => toBigInt(fromBase64(jwk[name]!.replace(/-/g, "+").replace(/_/g, "/")));
				checkRsaParts({ n: value("n"), e: value("e"), d: value("d"), p: value("p"), q: value("q"), dp: value("dp"), dq: value("dq"), qi: value("qi") }, 3072);
			},
		},
		{
			group: "WebCrypto",
			name: "ECDSA P-384 and P-521 (SSH and PGP keys)",
			async run() {
				const subtle = needSubtle();
				const message = encoder.encode("passky");
				for (const [namedCurve, vector] of Object.entries(known.nistCurves)) {
					const algorithm = { name: "ECDSA", namedCurve, hash: "SHA-512" };
					const publicKey = await subtle.importKey("raw", fromHex(vector.publicKey), algorithm, false, ["verify"]);
					same(`${namedCurve} verified`, await subtle.verify(algorithm, publicKey, fromHex(vector.signature), message), true);
					same(`${namedCurve} verified other data`, await subtle.verify(algorithm, publicKey, fromHex(vector.signature), encoder.encode("passkz")), false);
					const privateKey = await subtle.importKey("pkcs8", fromBase64(vector.pkcs8), algorithm, false, ["sign"]);
					same(`${namedCurve} round trip`, await subtle.verify(algorithm, publicKey, await subtle.sign(algorithm, privateKey, message), message), true);
				}
			},
		},
		{
			group: "WebCrypto",
			name: "ECDH P-384 and P-521 (PGP keys)",
			async run() {
				const subtle = needSubtle();
				for (const [namedCurve, vector] of Object.entries(known.nistCurves)) {
					const algorithm = { name: "ECDH", namedCurve };
					const privateKey = await subtle.importKey("pkcs8", fromBase64(vector.pkcs8), algorithm, false, ["deriveBits"]);
					const peer = await subtle.importKey("raw", fromHex(vector.peerPublicKey), algorithm, false, []);
					const bits = (vector.sharedSecret.length / 2) * 8;
					same(`${namedCurve} shared secret`, toHex(await subtle.deriveBits({ name: "ECDH", public: peer }, privateKey, bits)), vector.sharedSecret);
				}
			},
		},
		{
			group: "WebCrypto",
			name: "Ed25519 (SSH and PGP keys)",
			async run() {
				const subtle = needSubtle();
				const { secretKey, publicKey, message, signature } = known.ed25519;
				const privateKey = await subtle.importKey("pkcs8", concat(ed25519Pkcs8, fromHex(secretKey)), "Ed25519", false, ["sign"]);
				same("signature", toHex(await subtle.sign("Ed25519", privateKey, fromHex(message))), signature);
				const verifier = await subtle.importKey("raw", fromHex(publicKey), "Ed25519", false, ["verify"]);
				same("verified", await subtle.verify("Ed25519", verifier, fromHex(signature), fromHex(message)), true);
				same("verified other data", await subtle.verify("Ed25519", verifier, fromHex(signature), Uint8Array.of(0x73)), false);
			},
		},
		{
			group: "WebCrypto",
			name: "X25519 (PGP keys)",
			async run() {
				const subtle = needSubtle();
				const { alicePrivate, bobPublic, sharedSecret } = known.x25519;
				const privateKey = await subtle.importKey("pkcs8", concat(x25519Pkcs8, fromHex(alicePrivate)), "X25519", false, ["deriveBits"]);
				const peer = await subtle.importKey("raw", fromHex(bobPublic), "X25519", false, []);
				same("shared secret", toHex(await subtle.deriveBits({ name: "X25519", public: peer }, privateKey, 256)), sharedSecret);
			},
		},
		{
			group: "Libraries",
			name: "BLAKE2b",
			async run() {
				same("BLAKE2b-512", Blake2b.hash("abc"), known.abc.blake2b);
				same("keyed BLAKE2b-256", Blake2b.hash(known.keyedBlake2b.message, known.keyedBlake2b.secret, 32), known.keyedBlake2b.hash);
			},
		},
		{
			group: "Libraries",
			name: "bcrypt PBKDF (SSH key passphrases)",
			async run() {
				const { password, salt, rounds, output } = known.bcryptPbkdf;
				same("derived key", toHex(await bcryptPbkdf(password, encoder.encode(salt), rounds, output.length / 2)), output);
			},
		},
		{
			group: "Libraries",
			name: "Argon2id (64 MiB, as for new accounts)",
			async run() {
				same("hash", await Argon2id.hash(known.argon2id.password, known.argon2id.salt, 4, 16, 3, 32), known.argon2id.standard);
			},
		},
		{
			group: "Libraries",
			name: "Account keys",
			async run() {
				const keys = await deriveKeys(known.account.username, known.account.password, known.account.kdf);
				same("authentication hash", keys.authenticationHash, known.account.authenticationHash);
				same("vault key", keys.vaultKey.format === "xchacha20poly1305" ? toHex(keys.vaultKey.key) : keys.vaultKey.format, known.account.vaultKey);
			},
		},
		{
			group: "Libraries",
			name: "Account keys (legacy accounts)",
			async run() {
				const keys = await deriveKeys(known.account.username, known.account.password, null);
				same("authentication hash", keys.authenticationHash, known.account.legacyAuthenticationHash);
				same("vault key", keys.vaultKey.key, known.account.legacyVaultKey);
			},
		},
		{
			group: "Libraries",
			name: "XChaCha20-Poly1305",
			async run() {
				const { key, associatedData, plaintext, ciphertext } = known.xchacha20poly1305;
				const bytes = fromHex(key);
				same("decrypted", await XChaCha20Poly1305.decrypt(ciphertext, bytes, associatedData), plaintext);
				same(
					"round trip",
					await XChaCha20Poly1305.decrypt(await XChaCha20Poly1305.encrypt(plaintext, bytes, associatedData), bytes, associatedData),
					plaintext,
				);
				const tampered = fromBase64(ciphertext);
				tampered[30] = tampered[30]! ^ 1;
				await rejects("A changed ciphertext", () => XChaCha20Poly1305.decrypt(btoa(String.fromCharCode(...tampered)), bytes, associatedData));
				await rejects("Wrong associated data", () => XChaCha20Poly1305.decrypt(ciphertext, bytes, "other"));
			},
		},
		{
			group: "Libraries",
			name: "XChaCha20 (legacy accounts)",
			async run() {
				const { key, plaintext, ciphertext } = known.legacyXChaCha20;
				same("decrypted", XChaCha20.decrypt(ciphertext, key), plaintext);
				same("round trip", XChaCha20.decrypt(XChaCha20.encrypt(plaintext, key), key), plaintext);
			},
		},
		{
			group: "Libraries",
			name: "Vault items",
			async run() {
				const key: VaultKey = { format: "xchacha20poly1305", key: fromHex(known.account.vaultKey) };
				sameEntry("decrypted", await decryptEntry(known.encryptedEntry, key), known.entry);
				sameEntry("round trip", await decryptEntry(await encryptEntry(known.entry, key), key), known.entry);
			},
		},
		{
			group: "Libraries",
			name: "Vault items (legacy accounts)",
			async run() {
				const key: VaultKey = { format: "legacy", key: known.account.legacyVaultKey };
				sameEntry("decrypted", await decryptEntry(known.legacyEncryptedEntry, key), known.entry);
				sameEntry("round trip", await decryptEntry(await encryptEntry(known.entry, key), key), known.entry);
			},
		},
		{
			group: "Libraries",
			name: "Ed25519 (sharing)",
			async run() {
				const secretKey = fromHex(known.ed25519.secretKey);
				const message = fromHex(known.ed25519.message);
				const publicKey = await Ed25519.publicKey(secretKey);
				const signature = await Ed25519.sign(message, secretKey);
				same("public key", toHex(publicKey), known.ed25519.publicKey);
				same("signature", toHex(signature), known.ed25519.signature);
				same("verified", await Ed25519.verify(signature, message, publicKey), true);
				same("verified other data", await Ed25519.verify(signature, Uint8Array.of(0x73), publicKey), false);
			},
		},
		{
			group: "Libraries",
			name: "Ed448 (PGP keys)",
			async run() {
				const secretKey = fromHex(known.ed448.secretKey);
				const message = fromHex(known.ed448.message);
				const publicKey = await Ed448.publicKey(secretKey);
				same("public key", toHex(publicKey), known.ed448.publicKey);
				same("signature", toHex(await Ed448.sign(message, secretKey)), known.ed448.signature);
				same("verified", await Ed448.verify(fromHex(known.ed448.signature), message, publicKey), true);
				same("verified other data", await Ed448.verify(fromHex(known.ed448.signature), Uint8Array.of(0x04), publicKey), false);
			},
		},
		{
			group: "Libraries",
			name: "X448 (PGP keys)",
			async run() {
				const secretKey = fromHex(known.x448.alicePrivate);
				same("public key", toHex(await X448.publicKey(secretKey)), known.x448.alicePublic);
				same("shared secret", toHex(await X448.sharedSecret(secretKey, fromHex(known.x448.bobPublic))), known.x448.sharedSecret);
			},
		},
		{
			group: "Libraries",
			name: "ML-DSA-44 and ML-DSA-65 (SSH and PGP keys)",
			async run() {
				const { message, context } = known.mlDsa;
				for (const [set, level] of [
					[MlDsa.ML_DSA_44, 44],
					[MlDsa.ML_DSA_65, 65],
				] as const) {
					const vector = known.mlDsa[level];
					const secretKey = fromHex(vector.seed);
					const publicKey = await set.publicKey(secretKey);
					same(`ML-DSA-${level} public key`, toHex(await needSubtle().digest("SHA-256", new Uint8Array(publicKey))), vector.publicKeySha256);
					const signature = fromBase64(vector.signature);
					same(`ML-DSA-${level} verified`, await set.verify(signature, message, publicKey, { context }), true);
					same(`ML-DSA-${level} verified other context`, await set.verify(signature, message, publicKey), false);
					const fresh = await set.sign(message, secretKey, { context });
					same(`ML-DSA-${level} round trip`, await set.verify(fresh, message, publicKey, { context }), true);
				}
			},
		},
		{
			group: "Libraries",
			name: "ML-DSA-87 (sharing and PGP keys)",
			async run() {
				const { seed, message, context } = known.mlDsa87;
				const secretKey = fromHex(seed);
				const publicKey = await MlDsa.ML_DSA_87.publicKey(secretKey);
				same("public key", toHex(await needSubtle().digest("SHA-256", new Uint8Array(publicKey))), known.mlDsa87.publicKeySha256);
				const signature = fromBase64(known.mlDsa87.signature);
				same("verified", await MlDsa.ML_DSA_87.verify(signature, message, publicKey, { context }), true);
				same("verified other data", await MlDsa.ML_DSA_87.verify(signature, "passkz", publicKey, { context }), false);
				same("verified other context", await MlDsa.ML_DSA_87.verify(signature, message, publicKey), false);
				const fresh = await MlDsa.ML_DSA_87.sign(message, secretKey, { context });
				same("round trip", await MlDsa.ML_DSA_87.verify(fresh, message, publicKey, { context }), true);
			},
		},
		{
			group: "Libraries",
			name: "X-Wing (sharing)",
			async run() {
				const secretKey = fromHex(known.xwing.secretKey);
				const publicKey = await XWing.publicKey(secretKey);
				same("public key", toHex(await needSubtle().digest("SHA-256", new Uint8Array(publicKey))), known.xwing.publicKeySha256);
				same("shared secret", toHex(await XWing.decapsulate(fromBase64(known.xwing.ciphertext), secretKey)), known.xwing.sharedSecret);
				const fresh = await XWing.encapsulate(publicKey);
				same("round trip", toHex(await XWing.decapsulate(fresh.ciphertext, secretKey)), toHex(fresh.sharedSecret));
			},
		},
		{
			group: "Libraries",
			name: "ML-KEM-768 and ML-KEM-1024 (PGP keys)",
			async run() {
				for (const [set, level] of [
					[MlKem.ML_KEM_768, 768],
					[MlKem.ML_KEM_1024, 1024],
				] as const) {
					const vector = known.mlKem[level];
					const secretKey = fromHex(vector.seed);
					const publicKey = await set.publicKey(secretKey);
					same(`ML-KEM-${level} public key`, toHex(await needSubtle().digest("SHA-256", new Uint8Array(publicKey))), vector.publicKeySha256);
					same(`ML-KEM-${level} shared secret`, toHex(await set.decapsulate(fromBase64(vector.ciphertext), secretKey)), vector.sharedSecret);
					const fresh = await set.encapsulate(publicKey);
					same(`ML-KEM-${level} round trip`, toHex(await set.decapsulate(fresh.ciphertext, secretKey)), toHex(fresh.sharedSecret));
				}
			},
		},
		{
			group: "Libraries",
			name: "TOTP codes",
			async run() {
				for (const { algorithm, secret, code } of known.totp)
					same(algorithm, await generateTOTP(secret, { digits: 8, algorithm, timeStep: 30, timestamp: 59_000 }), code);
			},
		},
		{
			group: "Libraries",
			name: "Password generator",
			async run() {
				const options = { length: 40, uppercase: true, numbers: true, symbols: false };
				const [first, second] = [generatePassword(options), generatePassword(options)];
				same("length", first.length, 40);
				if (!/^[A-Za-z0-9]+$/.test(first)) throw new Error("unexpected characters");
				if (first === second) throw new Error("the same password twice");
			},
		},
		{
			group: "Libraries",
			name: "Passphrase generator",
			async run() {
				const options = { ...defaultGeneratorOptions, kind: "passphrase" as const, words: 6, separator: "." as const, capitalize: true, wordNumber: true };
				const [first, second] = [generateSecret(options), generateSecret(options)];
				const words = first.split(".");
				same("words", words.length, 6);
				if (!words.every((word) => /^[A-Z][a-z-]+\d?$/.test(word))) throw new Error("unexpected words");
				same("digits", first.replace(/\D/g, "").length, 1);
				if (first === second) throw new Error("the same passphrase twice");
			},
		},
	];
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer in ${ms / 1000} seconds`)), ms)));
	try {
		return await Promise.race([work, timeout]);
	} finally {
		clearTimeout(timer);
	}
}

function describe(caught: unknown): string {
	if (!(caught instanceof Error)) return String(caught);
	return caught.name === "Error" ? caught.message : `${caught.name}: ${caught.message}`;
}

export async function runCheck(check: Check): Promise<CheckResult> {
	const started = performance.now();
	let status: CheckStatus = "pass";
	let detail = "";
	try {
		detail =
			(await withTimeout(
				Promise.resolve().then(() => check.run()),
				checkTimeout,
			)) ?? "";
	} catch (caught) {
		status = caught instanceof SkipCheck ? "skip" : "fail";
		detail = describe(caught);
	}

	return { check, status, detail, ms: Math.round(performance.now() - started) };
}

function yes(value: unknown): string {
	return value ? "yes" : "no";
}

function storageWorks(): boolean {
	try {
		const key = "passky-diagnostics";
		localStorage.setItem(key, "1");
		localStorage.removeItem(key);
		return true;
	} catch {
		return false;
	}
}

interface UserAgentData {
	platform?: string;
	mobile?: boolean;
	brands?: { brand: string; version: string }[];
}

export function environment(info: DiagnosticsInfo): { device: [string, string][]; features: [string, string][] } {
	const nav = globalThis.navigator as (Navigator & { userAgentData?: UserAgentData; deviceMemory?: number }) | undefined;
	const agentData = nav?.userAgentData;
	const brands = agentData?.brands
		?.filter((brand) => !/not.?a.?brand/i.test(brand.brand))
		.map((brand) => `${brand.brand} ${brand.version}`)
		.join(", ");
	const offset = -new Date().getTimezoneOffset() / 60;

	const device: [string, string][] = [
		["Passky version", info.version],
		["Build", info.build],
		["Platform", info.platform],
		["Server", info.server],
		["Origin", globalThis.location?.origin ?? "unknown"],
		["App language", info.language],
		["Browser languages", nav?.languages?.join(", ") || nav?.language || "unknown"],
		["Theme", info.theme],
		["Layout", info.layout],
		["User agent", nav?.userAgent ?? "unknown"],
		["Browser", brands || "unknown"],
		["Operating system", agentData?.platform || nav?.platform || "unknown"],
		["Mobile", agentData ? yes(agentData.mobile) : "unknown"],
		["Time zone", `${Intl.DateTimeFormat().resolvedOptions().timeZone} (UTC${offset >= 0 ? "+" : ""}${offset})`],
		["Screen", globalThis.screen ? `${screen.width}x${screen.height} at ${globalThis.devicePixelRatio ?? 1}x` : "unknown"],
		["Window", `${globalThis.innerWidth ?? 0}x${globalThis.innerHeight ?? 0}`],
		["CPU threads", String(nav?.hardwareConcurrency ?? "unknown")],
		["Memory", nav?.deviceMemory ? `${nav.deviceMemory} GB or more` : "unknown"],
		["Online", yes(nav?.onLine)],
	];

	const features: [string, string][] = [
		["Secure context", yes(globalThis.isSecureContext)],
		["Cross-origin isolated", yes(globalThis.crossOriginIsolated)],
		["WebAssembly", yes(typeof WebAssembly === "object")],
		["WebAssembly streaming", yes(typeof WebAssembly === "object" && typeof WebAssembly.instantiateStreaming === "function")],
		["Web Workers", yes(typeof Worker !== "undefined")],
		["SharedArrayBuffer", yes(typeof SharedArrayBuffer !== "undefined")],
		["WebCrypto", yes(globalThis.crypto?.subtle)],
		["WebAuthn", yes(typeof PublicKeyCredential !== "undefined")],
		["Clipboard API", yes(nav?.clipboard?.writeText)],
		["Local storage", yes(storageWorks())],
		["IndexedDB", yes(typeof indexedDB !== "undefined")],
		["Dialog element", yes(typeof HTMLDialogElement !== "undefined" && "showModal" in HTMLDialogElement.prototype)],
		["ResizeObserver", yes(typeof ResizeObserver !== "undefined")],
		["BigInt", yes(typeof BigInt === "function")],
	];

	return { device, features };
}

export function summarize(results: CheckResult[]): Record<CheckStatus, number> {
	const counts = { pass: 0, fail: 0, skip: 0 };
	for (const result of results) counts[result.status]++;
	return counts;
}

const marks: Record<CheckStatus, string> = { pass: "PASS", fail: "FAIL", skip: "SKIP" };

export function report(info: DiagnosticsInfo, results: CheckResult[], errors: string[], now = new Date()): string {
	const { device, features } = environment(info);
	const counts = summarize(results);
	const table = (rows: [string, string][]) => rows.map(([label, value]) => `${label}: ${value}`);

	return [
		"Passky diagnostics",
		`Created: ${now.toISOString()}`,
		"",
		"== Device",
		...table(device),
		"",
		"== Features",
		...table(features),
		"",
		`== Checks (${counts.pass} passed, ${counts.fail} failed, ${counts.skip} skipped)`,
		...results.map(
			(result) => `[${marks[result.status]}] ${result.check.group} | ${result.check.name} (${result.ms} ms)${result.detail ? `: ${result.detail}` : ""}`,
		),
		"",
		"== Recent errors",
		...(errors.length ? errors : ["none"]),
		"",
	].join("\n");
}
