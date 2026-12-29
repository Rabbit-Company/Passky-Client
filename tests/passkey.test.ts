import { describe, expect, test } from "bun:test";
import Ed25519 from "@rabbit-company/ed25519";
import MlDsa from "@rabbit-company/ml-dsa";
import { WebAuthn } from "@rabbit-company/webauthn";

import {
	PasskeyError,
	createPasskey,
	fromBase64Url,
	matchingPasskeys,
	passkeyAlgorithmName,
	passkeyAlgorithms,
	rpIdFor,
	signPasskey,
	toBase64Url,
	type StoredPasskey,
} from "../src/core/passkey.ts";

const origin = "https://login.example.com";
const site = new WebAuthn({
	rpId: "example.com",
	rpName: "Example",
	origins: [origin],
});

async function registered() {
	const { options, challenge } = site.registrationOptions({
		user: {
			id: "alice-handle",
			name: "alice@example.com",
			displayName: "Alice",
		},
		userVerification: "required",
		residentKey: "required",
	});
	const created = await createPasskey(options, origin);
	const credential = await site.verifyRegistration(created.response, {
		challenge,
		userVerification: "required",
	});
	return { created, credential };
}

describe("passkeys created by Passky", () => {
	test("are accepted by a WebAuthn relying party", async () => {
		const { created, credential } = await registered();

		expect(credential.id).toBe(created.passkey.credentialId);
		expect(credential.algorithm).toBe(-7);
		expect(credential.userVerified).toBe(true);
		expect(credential.backupEligible).toBe(true);
		expect(created.passkey).toMatchObject({
			rpId: "example.com",
			userName: "alice@example.com",
			userDisplayName: "Alice",
		});
	});

	test("sign in again and again with a valid signature", async () => {
		const { created, credential } = await registered();

		for (let attempt = 0; attempt < 3; attempt += 1) {
			const { options, challenge } = site.authenticationOptions({
				allowCredentials: [{ id: credential.id }],
				userVerification: "required",
			});
			const assertion = await signPasskey(created.passkey, options, origin);
			const result = await site.verifyAuthentication(assertion, {
				challenge,
				credential: {
					id: credential.id,
					publicKey: credential.publicKey,
					signCount: credential.signCount,
				},
				userVerification: "required",
			});
			expect(result.credentialId).toBe(credential.id);
			expect(result.userVerified).toBe(true);
		}
	});

	test("are refused by the site for another challenge or origin", async () => {
		const { created, credential } = await registered();
		const { options } = site.authenticationOptions({
			allowCredentials: [{ id: credential.id }],
		});
		const assertion = await signPasskey(created.passkey, options, origin);
		const stored = {
			id: credential.id,
			publicKey: credential.publicKey,
			signCount: credential.signCount,
		};

		const other = site.authenticationOptions({
			allowCredentials: [{ id: credential.id }],
		});
		await expect(
			site.verifyAuthentication(assertion, {
				challenge: other.challenge,
				credential: stored,
			}),
		).rejects.toThrow();

		const elsewhere = await signPasskey(created.passkey, { ...options, rpId: "example.com" }, "https://evil.example.com");
		const strict = new WebAuthn({
			rpId: "example.com",
			rpName: "Example",
			origins: [origin],
		});
		await expect(
			strict.verifyAuthentication(elsewhere, {
				challenge: options.challenge,
				credential: stored,
			}),
		).rejects.toThrow();
	});

	test("never reuse the key of another passkey", async () => {
		const first = await registered();
		const second = await registered();
		expect(second.created.passkey.credentialId).not.toBe(first.created.passkey.credentialId);
		expect(second.created.passkey.privateKey).not.toBe(first.created.passkey.privateKey);
	});

	test("refuse a credential the site already knows", async () => {
		const { created } = await registered();
		const { options } = site.registrationOptions({
			user: { id: "alice-handle", name: "alice@example.com" },
			excludeCredentials: [{ id: created.passkey.credentialId }],
		});
		await expect(createPasskey(options, origin, [created.passkey])).rejects.toMatchObject({ problem: "excluded" });
	});

	test("need an algorithm Passky supports", async () => {
		const { options } = site.registrationOptions({
			user: { id: "bob", name: "bob" },
		});
		await expect(createPasskey({ ...options, pubKeyCredParams: [{ type: "public-key", alg: -257 }] }, origin)).rejects.toBeInstanceOf(PasskeyError);
	});
});

/** Reads the small CBOR maps of a COSE key: integer keys with integer or byte string values. */
function coseKeyOf(authenticatorData: Uint8Array): Map<number, number | Uint8Array> {
	let offset = 32 + 1 + 4 + 16;
	const idLength = (authenticatorData[offset]! << 8) | authenticatorData[offset + 1]!;
	offset += 2 + idLength;
	const head = () => {
		const first = authenticatorData[offset++]!;
		const major = first >> 5;
		const info = first & 31;
		let value = info;
		if (info === 24) value = authenticatorData[offset++]!;
		else if (info === 25) value = (authenticatorData[offset++]! << 8) | authenticatorData[offset++]!;
		return { major, value };
	};
	const item = (): number | Uint8Array => {
		const { major, value } = head();
		if (major === 0) return value;
		if (major === 1) return -1 - value;
		if (major === 2) return authenticatorData.slice(offset, (offset += value));
		throw new Error(`Unexpected CBOR major type ${major}`);
	};
	const { major, value: size } = head();
	expect(major).toBe(5);
	const map = new Map<number, number | Uint8Array>();
	for (let index = 0; index < size; index += 1) map.set(item() as number, item());
	expect(offset).toBe(authenticatorData.length);
	return map;
}

/** DER ECDSA signature to the r and s WebCrypto verifies. */
function derToRaw(signature: Uint8Array, size: number): Uint8Array<ArrayBuffer> {
	const raw = new Uint8Array(2 * size);
	let offset = signature[1]! & 0x80 ? 2 + (signature[1]! & 0x7f) : 2;
	for (const part of [0, 1]) {
		expect(signature[offset]).toBe(0x02);
		const length = signature[offset + 1]!;
		const value = signature.subarray(offset + 2, offset + 2 + length);
		const trimmed = value[0] === 0 && value.length > size ? value.subarray(1) : value;
		raw.set(trimmed, part * size + size - trimmed.length);
		offset += 2 + length;
	}
	return raw;
}

const concatBytes = (...parts: Uint8Array[]) => {
	const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		result.set(part, offset);
		offset += part.length;
	}
	return result;
};

async function makeWith(algorithms: number[], user = "carol") {
	const { options } = site.registrationOptions({ user: { id: `${user}-handle`, name: user } });
	return createPasskey({ ...options, pubKeyCredParams: algorithms.map((alg) => ({ type: "public-key", alg })) }, origin);
}

/** Signs in with the passkey and checks the signature against the public key the site was given. */
async function signsInFor(passkey: StoredPasskey, spki: string): Promise<void> {
	const { options } = site.authenticationOptions({ allowCredentials: [{ id: passkey.credentialId }] });
	const assertion = await signPasskey(passkey, options, origin);
	const data = concatBytes(
		fromBase64Url(assertion.response.authenticatorData),
		new Uint8Array(await crypto.subtle.digest("SHA-256", fromBase64Url(assertion.response.clientDataJSON))),
	);
	const signature = fromBase64Url(assertion.response.signature);
	const publicKey = fromBase64Url(spki);
	const name = passkeyAlgorithmName(passkey.algorithm)!;

	if (name.startsWith("ECDSA")) {
		const curve = name.slice(6);
		const size = { "P-256": 32, "P-384": 48, "P-521": 66 }[curve]!;
		const hash = { "P-256": "SHA-256", "P-384": "SHA-384", "P-521": "SHA-512" }[curve]!;
		const key = await crypto.subtle.importKey("spki", publicKey, { name: "ECDSA", namedCurve: curve }, false, ["verify"]);
		expect(await crypto.subtle.verify({ name: "ECDSA", hash }, key, derToRaw(signature, size), data)).toBe(true);
		expect(await crypto.subtle.verify({ name: "ECDSA", hash }, key, derToRaw(signature, size), concatBytes(data, Uint8Array.of(1)))).toBe(false);
	} else if (name === "Ed25519") {
		expect(publicKey.length).toBe(44);
		expect(signature.length).toBe(64);
		expect(await Ed25519.verify(signature, data, publicKey.slice(12))).toBe(true);
		expect(await Ed25519.verify(signature, concatBytes(data, Uint8Array.of(1)), publicKey.slice(12))).toBe(false);
	} else {
		const set = { "ML-DSA-44": MlDsa.ML_DSA_44, "ML-DSA-65": MlDsa.ML_DSA_65, "ML-DSA-87": MlDsa.ML_DSA_87 }[name]!;
		const raw = publicKey.slice(publicKey.length - { "ML-DSA-44": 1312, "ML-DSA-65": 1952, "ML-DSA-87": 2592 }[name]!);
		expect(await set.verify(signature, data, raw)).toBe(true);
		expect(await set.verify(signature, concatBytes(data, Uint8Array.of(1)), raw)).toBe(false);
	}
}

describe("passkey algorithms", () => {
	for (const [name, alg] of Object.entries({ ES256: -7, ES384: -35, ES512: -36, EdDSA: -8 })) {
		test(`a relying party accepts ${name} passkeys and their sign ins`, async () => {
			const { options, challenge } = site.registrationOptions({ user: { id: `${name}-handle`, name } });
			const created = await createPasskey({ ...options, pubKeyCredParams: [{ type: "public-key", alg }] }, origin);
			const credential = await site.verifyRegistration(created.response, { challenge });
			expect(credential.algorithm).toBe(alg);
			expect(created.passkey.algorithm).toBe(alg);

			for (let attempt = 0; attempt < 2; attempt += 1) {
				const request = site.authenticationOptions({ allowCredentials: [{ id: credential.id }] });
				const assertion = await signPasskey(created.passkey, request.options, origin);
				const result = await site.verifyAuthentication(assertion, {
					challenge: request.challenge,
					credential: { id: credential.id, publicKey: credential.publicKey, signCount: credential.signCount },
				});
				expect(result.credentialId).toBe(credential.id);
			}
		});
	}

	const coseShape: Record<string, { kty: number; size: number; crv?: number; spki: number }> = {
		ESP256: { kty: 2, crv: 1, size: 32, spki: 91 },
		ESP384: { kty: 2, crv: 2, size: 48, spki: 120 },
		ESP512: { kty: 2, crv: 3, size: 66, spki: 158 },
		Ed25519: { kty: 1, crv: 6, size: 32, spki: 44 },
		ML_DSA_44: { kty: 7, size: 1312, spki: 1312 + 22 },
		ML_DSA_65: { kty: 7, size: 1952, spki: 1952 + 22 },
		ML_DSA_87: { kty: 7, size: 2592, spki: 2592 + 22 },
	};
	for (const [name, shape] of Object.entries(coseShape)) {
		test(`${name} passkeys carry a correct COSE key and sign in`, async () => {
			const alg = passkeyAlgorithms[name as keyof typeof passkeyAlgorithms];
			const created = await makeWith([alg]);
			const cose = coseKeyOf(fromBase64Url(created.response.response.authenticatorData));
			expect(cose.get(1)).toBe(shape.kty);
			expect(cose.get(3)).toBe(alg);
			expect(created.response.response.publicKeyAlgorithm).toBe(alg);
			expect(fromBase64Url(created.response.response.publicKey).length).toBe(shape.spki);
			if (shape.kty === 7) {
				expect((cose.get(-1) as Uint8Array).length).toBe(shape.size);
			} else {
				expect(cose.get(-1)).toBe(shape.crv);
				expect((cose.get(-2) as Uint8Array).length).toBe(shape.size);
				if (shape.kty === 2) expect((cose.get(-3) as Uint8Array).length).toBe(shape.size);
			}
			for (let attempt = 0; attempt < 3; attempt += 1) await signsInFor(created.passkey, created.response.response.publicKey);
		});
	}

	test("the ML-DSA public key in the SubjectPublicKeyInfo is the one in the COSE key", async () => {
		const created = await makeWith([passkeyAlgorithms.ML_DSA_65]);
		const cose = coseKeyOf(fromBase64Url(created.response.response.authenticatorData));
		const spki = fromBase64Url(created.response.response.publicKey);
		expect(toBase64Url(spki.slice(spki.length - 1952))).toBe(toBase64Url(cose.get(-1) as Uint8Array));
		// SEQUENCE, the algorithm identifier with id-ml-dsa-65, then the BIT STRING.
		expect([...spki.subarray(0, 4)]).toEqual([0x30, 0x82, 0x07, 0xb2]);
		expect([...spki.subarray(4, 17)]).toEqual([0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x12]);
	});

	test("use the first algorithm in the site's list that Passky supports", async () => {
		expect((await makeWith([-8, -7])).passkey.algorithm).toBe(-8);
		expect((await makeWith([-7, -8])).passkey.algorithm).toBe(-7);
		expect((await makeWith([-257, -50, -7])).passkey.algorithm).toBe(-50);
		expect((await makeWith([-37, -257, -35])).passkey.algorithm).toBe(-35);
	});

	test("make ES256 when the site gives no list, and refuse a list without anything Passky supports", async () => {
		const { options } = site.registrationOptions({ user: { id: "dave", name: "dave" } });
		expect((await createPasskey({ ...options, pubKeyCredParams: [] }, origin)).passkey.algorithm).toBe(-7);
		await expect(makeWith([-257, -37])).rejects.toMatchObject({ problem: "unsupported-algorithm" });
		await expect(createPasskey({ ...options, pubKeyCredParams: [{ type: "password" as "public-key", alg: -7 }] }, origin)).rejects.toMatchObject({
			problem: "unsupported-algorithm",
		});
	});

	test("move on to the next algorithm when this device can not make a key", async () => {
		const generateKey = crypto.subtle.generateKey.bind(crypto.subtle);
		crypto.subtle.generateKey = ((algorithm: { namedCurve?: string }, ...rest: unknown[]) =>
			algorithm.namedCurve === "P-521"
				? Promise.reject(new Error("P-521 is not supported here"))
				: (generateKey as (...args: unknown[]) => Promise<unknown>)(algorithm, ...rest)) as typeof crypto.subtle.generateKey;
		try {
			expect((await makeWith([-36, -7])).passkey.algorithm).toBe(-7);
			await expect(makeWith([-36])).rejects.toMatchObject({ problem: "unsupported-algorithm" });
		} finally {
			crypto.subtle.generateKey = generateKey;
		}
	});

	test("sign with the hash Android and iOS give for the client data", async () => {
		const created = await makeWith([passkeyAlgorithms.ML_DSA_44]);
		const hash = crypto.getRandomValues(new Uint8Array(32));
		const assertion = await signPasskey(created.passkey, { rpId: "example.com", challenge: "Y2hhbGxlbmdl" }, { origin, clientDataHash: toBase64Url(hash) });
		const raw = fromBase64Url(created.response.response.publicKey).slice(22);
		expect(
			await MlDsa.ML_DSA_44.verify(fromBase64Url(assertion.response.signature), concatBytes(fromBase64Url(assertion.response.authenticatorData), hash), raw),
		).toBe(true);
	});

	test("refuse to sign with a passkey of an unknown algorithm or a damaged key", async () => {
		const created = await makeWith([passkeyAlgorithms.Ed25519]);
		await expect(signPasskey({ ...created.passkey, algorithm: -257 }, { rpId: "example.com", challenge: "Y2hhbGxlbmdl" }, origin)).rejects.toMatchObject({
			problem: "unsupported-algorithm",
		});
		const damaged = toBase64Url(fromBase64Url(created.passkey.privateKey).slice(1));
		await expect(signPasskey({ ...created.passkey, privateKey: damaged }, { rpId: "example.com", challenge: "Y2hhbGxlbmdl" }, origin)).rejects.toMatchObject({
			problem: "invalid-options",
		});
	});

	test("keep Ed25519 and ML-DSA keys as standard PKCS#8 that WebCrypto reads", async () => {
		const ed = await makeWith([passkeyAlgorithms.Ed25519]);
		const key = await crypto.subtle.importKey("pkcs8", fromBase64Url(ed.passkey.privateKey), "Ed25519", true, ["sign"]);
		expect(key.algorithm.name).toBe("Ed25519");
		const ml = fromBase64Url((await makeWith([passkeyAlgorithms.ML_DSA_87])).passkey.privateKey);
		expect(ml.length).toBe(54);
		expect([...ml.subarray(0, 22)]).toEqual([
			0x30, 0x34, 0x02, 0x01, 0x00, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x13, 0x04, 0x22, 0x80, 0x20,
		]);
	});

	test("name every algorithm for people", () => {
		expect(passkeyAlgorithmName(-7)).toBe("ECDSA P-256");
		expect(passkeyAlgorithmName(-52)).toBe("ECDSA P-521");
		expect(passkeyAlgorithmName(-19)).toBe("Ed25519");
		expect(passkeyAlgorithmName(-49)).toBe("ML-DSA-65");
		expect(passkeyAlgorithmName(-257)).toBeNull();
	});
});

describe("choosing which passkeys a site may use", () => {
	test("only the site and its parent domains, over https", () => {
		expect(rpIdFor("https://login.example.com", "example.com")).toBe("example.com");
		expect(rpIdFor("https://login.example.com", undefined)).toBe("login.example.com");
		expect(rpIdFor("http://localhost:3000", undefined)).toBe("localhost");

		for (const [pageOrigin, rpId] of [
			["https://example.com", "example.net"],
			["https://example.com", "com"],
			["https://notexample.com", "example.com"],
			["http://example.com", "example.com"],
			["https://192.168.1.10", "192.168.1.10"],
			["https://example.com/path", "example.com"],
		] as const) {
			expect(() => rpIdFor(pageOrigin, rpId)).toThrow(PasskeyError);
		}
	});

	test("matches the allowed credentials or every passkey of the site", async () => {
		const { created } = await registered();
		const other = { ...created.passkey, credentialId: "other-id" };
		const foreign = {
			...created.passkey,
			rpId: "example.org",
			credentialId: "foreign-id",
		};
		const all = [created.passkey, other, foreign];

		expect(matchingPasskeys(all, { challenge: "AAAA", rpId: "example.com" }, origin).map((passkey) => passkey.credentialId)).toEqual([
			created.passkey.credentialId,
			"other-id",
		]);
		expect(
			matchingPasskeys(
				all,
				{
					challenge: "AAAA",
					rpId: "example.com",
					allowCredentials: [{ id: "other-id" }],
				},
				origin,
			).map((passkey) => passkey.credentialId),
		).toEqual(["other-id"]);
	});
});
