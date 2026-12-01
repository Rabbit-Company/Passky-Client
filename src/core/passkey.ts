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

const callerOf = (caller: Caller): PasskeyCaller =>
  typeof caller === "string" ? { origin: caller } : caller;

export type PasskeyProblem =
  | "invalid-origin"
  | "invalid-rp"
  | "invalid-options"
  | "unsupported-algorithm"
  | "excluded";

export class PasskeyError extends Error {
  constructor(readonly problem: PasskeyProblem) {
    super(problem);
    this.name = "PasskeyError";
  }
}

const ES256 = -7;
const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;
const FLAG_BACKUP_ELIGIBLE = 0x08;
const FLAG_BACKED_UP = 0x10;
const FLAG_ATTESTED_DATA = 0x40;
const SIGN_FLAGS =
  FLAG_USER_PRESENT |
  FLAG_USER_VERIFIED |
  FLAG_BACKUP_ELIGIBLE |
  FLAG_BACKED_UP;

const encoder = new TextEncoder();

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(
    parts.reduce((total, part) => total + part.length, 0),
  );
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
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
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
  if (value < 0x10000)
    return Uint8Array.of((major << 5) | 25, value >> 8, value & 0xff);
  return Uint8Array.of(
    (major << 5) | 26,
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  );
}

type Cbor = number | string | Uint8Array | [Cbor, Cbor][];

function cbor(value: Cbor): Uint8Array {
  if (typeof value === "number")
    return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
  if (typeof value === "string") {
    const bytes = encoder.encode(value);
    return concat(cborHead(3, bytes.length), bytes);
  }
  if (value instanceof Uint8Array)
    return concat(cborHead(2, value.length), value);
  return concat(
    cborHead(5, value.length),
    ...value.flatMap(([key, item]) => [cbor(key), cbor(item)]),
  );
}

function rawSignatureToDer(raw: Uint8Array): Uint8Array {
  const integer = (bytes: Uint8Array) => {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start += 1;
    const trimmed = bytes.subarray(start);
    const body =
      trimmed[0]! & 0x80 ? concat(Uint8Array.of(0), trimmed) : trimmed;
    return concat(Uint8Array.of(0x02, body.length), body);
  };
  const sequence = concat(
    integer(raw.subarray(0, 32)),
    integer(raw.subarray(32, 64)),
  );
  return concat(Uint8Array.of(0x30, sequence.length), sequence);
}

async function sha256(
  bytes: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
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
  if (
    url.origin !== origin ||
    !(url.protocol === "https:" || (url.protocol === "http:" && local))
  )
    throw new PasskeyError("invalid-origin");
  return url;
}

export function rpIdFor(origin: string, requested: string | undefined): string {
  const host = originHost(origin).hostname;
  const rpId = (requested ?? host).toLowerCase();
  const ip = /^[\d.]+$/.test(rpId) || rpId.includes(":");
  if (ip || (rpId !== "localhost" && isPublicSuffix(rpId)))
    throw new PasskeyError("invalid-rp");
  if (host !== rpId && !host.endsWith(`.${rpId}`))
    throw new PasskeyError("invalid-rp");
  return rpId;
}

export function callerRpId(
  caller: Caller,
  requested: string | undefined,
): string {
  const { origin, rpId: verified } = callerOf(caller);
  if (verified === undefined) return rpIdFor(origin, requested);

  const rpId = verified.toLowerCase();
  const ip = /^[\d.]+$/.test(rpId) || rpId.includes(":");
  if (
    ip ||
    isPublicSuffix(rpId) ||
    (requested !== undefined && requested.toLowerCase() !== rpId)
  )
    throw new PasskeyError("invalid-rp");
  return rpId;
}

function clientData(
  type: "webauthn.create" | "webauthn.get",
  challenge: string,
  origin: string,
): Uint8Array<ArrayBuffer> {
  fromBase64Url(challenge);
  return encoder.encode(
    JSON.stringify({ type, challenge, origin, crossOrigin: false }),
  );
}

export async function createPasskey(
  options: PasskeyCreationOptions,
  caller: Caller,
  existing: readonly StoredPasskey[] = [],
): Promise<{ passkey: StoredPasskey; response: PasskeyRegistration }> {
  const { origin } = callerOf(caller);
  const rpId = callerRpId(caller, options.rp.id);
  const algorithms = options.pubKeyCredParams ?? [];
  if (
    algorithms.length > 0 &&
    !algorithms.some((parameter) => parameter.alg === ES256)
  )
    throw new PasskeyError("unsupported-algorithm");
  if (!options.user?.id || typeof options.user.name !== "string")
    throw new PasskeyError("invalid-options");

  const excluded = new Set(
    (options.excludeCredentials ?? []).map((descriptor) => descriptor.id),
  );
  if (
    existing.some(
      (passkey) => passkey.rpId === rpId && excluded.has(passkey.credentialId),
    )
  )
    throw new PasskeyError("excluded");

  const keys = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const point = new Uint8Array(
    await crypto.subtle.exportKey("raw", keys.publicKey),
  );
  const spki = new Uint8Array(
    await crypto.subtle.exportKey("spki", keys.publicKey),
  );
  const pkcs8 = new Uint8Array(
    await crypto.subtle.exportKey("pkcs8", keys.privateKey),
  );
  const credentialId = crypto.getRandomValues(new Uint8Array(16));

  const coseKey = cbor([
    [1, 2],
    [3, ES256],
    [-1, 1],
    [-2, point.subarray(1, 33)],
    [-3, point.subarray(33, 65)],
  ]);
  const authenticatorData = concat(
    await sha256(encoder.encode(rpId)),
    Uint8Array.of(SIGN_FLAGS | FLAG_ATTESTED_DATA),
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
    algorithm: ES256,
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
        clientDataJSON: toBase64Url(
          clientData("webauthn.create", options.challenge, origin),
        ),
        attestationObject: toBase64Url(attestationObject),
        authenticatorData: toBase64Url(authenticatorData),
        publicKey: toBase64Url(spki),
        publicKeyAlgorithm: ES256,
        transports: ["internal", "hybrid"],
      },
      clientExtensionResults: {},
    },
  };
}

export function matchingPasskeys(
  passkeys: readonly StoredPasskey[],
  options: PasskeyRequestOptions,
  caller: Caller,
): StoredPasskey[] {
  const rpId = callerRpId(caller, options.rpId);
  const allowed = new Set(
    (options.allowCredentials ?? []).map((descriptor) => descriptor.id),
  );
  return passkeys.filter(
    (passkey) =>
      passkey.rpId === rpId &&
      (allowed.size === 0 || allowed.has(passkey.credentialId)),
  );
}

export async function signPasskey(
  passkey: StoredPasskey,
  options: PasskeyRequestOptions,
  caller: Caller,
): Promise<PasskeyAssertion> {
  const { origin, clientDataHash } = callerOf(caller);
  const rpId = callerRpId(caller, options.rpId);
  if (passkey.rpId !== rpId) throw new PasskeyError("invalid-rp");

  const authenticatorData = concat(
    await sha256(encoder.encode(rpId)),
    Uint8Array.of(SIGN_FLAGS),
    new Uint8Array(4),
  );
  const clientDataJSON = clientData("webauthn.get", options.challenge, origin);
  const key = await crypto.subtle.importKey(
    "pkcs8",
    fromBase64Url(passkey.privateKey),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const hash = clientDataHash
    ? fromBase64Url(clientDataHash)
    : await sha256(clientDataJSON);
  if (hash.length !== 32) throw new PasskeyError("invalid-options");
  const raw = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      concat(authenticatorData, hash),
    ),
  );

  return {
    id: passkey.credentialId,
    rawId: passkey.credentialId,
    type: "public-key",
    authenticatorAttachment: "platform",
    response: {
      clientDataJSON: toBase64Url(clientDataJSON),
      authenticatorData: toBase64Url(authenticatorData),
      signature: toBase64Url(rawSignatureToDer(raw)),
      userHandle: passkey.userHandle,
    },
    clientExtensionResults: {},
  };
}
