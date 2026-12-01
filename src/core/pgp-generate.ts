export type PgpVersion = 4 | 6;

export interface PgpKeyOptions {
  name: string;
  email: string;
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

const ED25519_LEGACY_OID = Uint8Array.of(
  0x2b,
  0x06,
  0x01,
  0x04,
  0x01,
  0xda,
  0x47,
  0x0f,
  0x01,
);
const CURVE25519_LEGACY_OID = Uint8Array.of(
  0x2b,
  0x06,
  0x01,
  0x04,
  0x01,
  0x97,
  0x55,
  0x01,
  0x05,
  0x01,
);

const algorithm = {
  ecdh: 18,
  eddsaLegacy: 22,
  x25519: 25,
  ed25519: 27,
} as const;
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
const AES256 = 9;
const S2K_ITERATED = 3;
const S2K_COUNT = 0xf0;
const CFB_WITH_SHA1 = 254;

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

async function sha(
  algorithm: "SHA-1" | "SHA-256",
  ...parts: Uint8Array[]
): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(
    await crypto.subtle.digest(algorithm, concat(...parts)),
  );
}

function mpi(value: Uint8Array): Uint8Array {
  let start = 0;
  while (start < value.length - 1 && value[start] === 0) start += 1;
  const trimmed = value.subarray(start);
  const bits =
    trimmed[0] === 0
      ? 0
      : (trimmed.length - 1) * 8 + (32 - Math.clz32(trimmed[0]!));
  return concat(u16(bits), trimmed);
}

function encodedLength(length: number): Uint8Array {
  if (length < 192) return Uint8Array.of(length);
  if (length < 8384)
    return Uint8Array.of(((length - 192) >> 8) + 192, (length - 192) & 0xff);
  return concat(Uint8Array.of(0xff), u32(length));
}

function packet(type: number, body: Uint8Array): Uint8Array {
  return concat(Uint8Array.of(0xc0 | type), encodedLength(body.length), body);
}

function subpacket(type: number, data: Uint8Array): Uint8Array {
  return concat(encodedLength(data.length + 1), Uint8Array.of(type), data);
}

async function rawKeys(
  name: "Ed25519" | "X25519",
): Promise<{ publicKey: Uint8Array; secret: Uint8Array; pair: CryptoKeyPair }> {
  let pair: CryptoKeyPair;
  try {
    pair = (await crypto.subtle.generateKey(
      { name },
      true,
      name === "Ed25519" ? ["sign", "verify"] : ["deriveBits"],
    )) as CryptoKeyPair;
  } catch {
    throw new PgpGenerateError("unsupported");
  }
  const publicKey = new Uint8Array(
    await crypto.subtle.exportKey("raw", pair.publicKey),
  );
  const pkcs8 = new Uint8Array(
    await crypto.subtle.exportKey("pkcs8", pair.privateKey),
  );
  const secret = pkcs8.slice(pkcs8.length - 32);
  pkcs8.fill(0);
  return { publicKey, secret, pair };
}

function clamped(secret: Uint8Array): Uint8Array {
  const scalar = secret.slice();
  scalar[0]! &= 248;
  scalar[31]! &= 127;
  scalar[31]! |= 64;
  return scalar;
}

interface KeyPacket {
  version: PgpVersion;
  publicBody: Uint8Array;
  secretMaterial: Uint8Array;
  fingerprint: Uint8Array;
}

function publicBody(
  version: PgpVersion,
  created: number,
  kind: "sign" | "encrypt",
  publicKey: Uint8Array,
): Uint8Array {
  if (version === 6)
    return concat(
      Uint8Array.of(6),
      u32(created),
      Uint8Array.of(kind === "sign" ? algorithm.ed25519 : algorithm.x25519),
      u32(publicKey.length),
      publicKey,
    );

  const point = mpi(concat(Uint8Array.of(0x40), publicKey));
  if (kind === "sign")
    return concat(
      Uint8Array.of(4),
      u32(created),
      Uint8Array.of(algorithm.eddsaLegacy, ED25519_LEGACY_OID.length),
      ED25519_LEGACY_OID,
      point,
    );
  return concat(
    Uint8Array.of(4),
    u32(created),
    Uint8Array.of(algorithm.ecdh, CURVE25519_LEGACY_OID.length),
    CURVE25519_LEGACY_OID,
    point,
    Uint8Array.of(3, 1, SHA256, 7),
  );
}

function hashedKey(version: PgpVersion, body: Uint8Array): Uint8Array {
  return version === 6
    ? concat(Uint8Array.of(0x9b), u32(body.length), body)
    : concat(Uint8Array.of(0x99), u16(body.length), body);
}

async function keyPacket(
  version: PgpVersion,
  created: number,
  kind: "sign" | "encrypt",
  keys: { publicKey: Uint8Array; secret: Uint8Array },
): Promise<KeyPacket> {
  const body = publicBody(version, created, kind, keys.publicKey);
  const fingerprint =
    version === 6
      ? await sha("SHA-256", hashedKey(6, body))
      : await sha("SHA-1", hashedKey(4, body));

  let secretMaterial: Uint8Array;
  if (version === 6) secretMaterial = keys.secret.slice();
  else if (kind === "sign") secretMaterial = mpi(keys.secret);
  else secretMaterial = mpi(clamped(keys.secret).reverse());

  return { version, publicBody: body, secretMaterial, fingerprint };
}

async function deriveS2kKey(
  passphrase: string,
  salt: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  const count = (16 + (S2K_COUNT & 15)) << ((S2K_COUNT >> 4) + 6);
  const unit = concat(salt, encoder.encode(passphrase));
  const total = Math.max(count, unit.length);
  const buffer = new Uint8Array(total);
  for (let offset = 0; offset < total; offset += unit.length)
    buffer.set(unit.subarray(0, Math.min(unit.length, total - offset)), offset);

  const key = await sha("SHA-256", buffer);
  buffer.fill(0);
  return key;
}

async function cfbEncrypt(
  keyBytes: Uint8Array<ArrayBuffer>,
  iv: Uint8Array<ArrayBuffer>,
  plaintext: Uint8Array,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-CBC", false, [
    "encrypt",
  ]);
  const zero = new Uint8Array(16);
  const output = new Uint8Array(plaintext.length);
  let register = iv;

  for (let offset = 0; offset < plaintext.length; offset += 16) {
    const stream = new Uint8Array(
      await crypto.subtle.encrypt({ name: "AES-CBC", iv: zero }, key, register),
    ).subarray(0, 16);
    const block = plaintext.subarray(offset, offset + 16);
    for (let index = 0; index < block.length; index += 1)
      output[offset + index] = block[index]! ^ stream[index]!;
    register = output.subarray(offset, offset + 16);
  }

  return output;
}

function checksum(bytes: Uint8Array): Uint8Array {
  return u16(bytes.reduce((sum, byte) => (sum + byte) & 0xffff, 0));
}

async function secretBody(
  key: KeyPacket,
  passphrase: string,
): Promise<Uint8Array> {
  if (!passphrase) {
    return key.version === 6
      ? concat(key.publicBody, Uint8Array.of(0), key.secretMaterial)
      : concat(
          key.publicBody,
          Uint8Array.of(0),
          key.secretMaterial,
          checksum(key.secretMaterial),
        );
  }

  const salt = random(8);
  const s2k = concat(
    Uint8Array.of(S2K_ITERATED, SHA256),
    salt,
    Uint8Array.of(S2K_COUNT),
  );
  const iv = random(16);
  const derived = await deriveS2kKey(passphrase, salt);
  const encrypted = await cfbEncrypt(
    derived,
    iv,
    concat(key.secretMaterial, await sha("SHA-1", key.secretMaterial)),
  );
  derived.fill(0);

  if (key.version === 6)
    return concat(
      key.publicBody,
      Uint8Array.of(
        CFB_WITH_SHA1,
        2 + s2k.length + iv.length,
        AES256,
        s2k.length,
      ),
      s2k,
      iv,
      encrypted,
    );
  return concat(
    key.publicBody,
    Uint8Array.of(CFB_WITH_SHA1, AES256),
    s2k,
    iv,
    encrypted,
  );
}

interface Signer {
  key: KeyPacket;
  sign(digest: Uint8Array<ArrayBuffer>): Promise<Uint8Array>;
}

async function signature(
  signer: Signer,
  type: number,
  hashed: Uint8Array[],
  data: Uint8Array,
): Promise<Uint8Array> {
  const version = signer.key.version;
  const hashedArea = concat(...hashed);
  const algorithmId = version === 6 ? algorithm.ed25519 : algorithm.eddsaLegacy;
  const hashedPart = concat(
    Uint8Array.of(version, type, algorithmId, SHA256),
    version === 6 ? u32(hashedArea.length) : u16(hashedArea.length),
    hashedArea,
  );
  const trailer = concat(Uint8Array.of(version, 0xff), u32(hashedPart.length));

  if (version === 6) {
    const salt = random(16);
    const digest = await sha("SHA-256", salt, data, hashedPart, trailer);
    const signed = await signer.sign(digest);
    return packet(
      tag.signature,
      concat(
        hashedPart,
        u32(0),
        digest.subarray(0, 2),
        Uint8Array.of(salt.length),
        salt,
        signed,
      ),
    );
  }

  const digest = await sha("SHA-256", data, hashedPart, trailer);
  const signed = await signer.sign(digest);
  const unhashed = subpacket(
    subpacketType.issuer,
    signer.key.fingerprint.subarray(12),
  );
  return packet(
    tag.signature,
    concat(
      hashedPart,
      u16(unhashed.length),
      unhashed,
      digest.subarray(0, 2),
      mpi(signed.subarray(0, 32)),
      mpi(signed.subarray(32)),
    ),
  );
}

function userIdOf(name: string, email: string): string {
  const cleanName = name.trim();
  const cleanEmail = email.trim();
  if (/[<>\r\n]/.test(cleanName)) throw new PgpGenerateError("invalid-user-id");
  if (cleanEmail && !/^[^@<>\s]+@[^@<>\s]+\.[^@<>\s]+$/.test(cleanEmail))
    throw new PgpGenerateError("invalid-email");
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
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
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

function armor(
  type: "PUBLIC" | "PRIVATE",
  bytes: Uint8Array,
  withChecksum: boolean,
): string {
  const lines = toBase64(bytes).match(/.{1,64}/g)!;
  const footer = withChecksum
    ? [`=${toBase64(Uint8Array.of(...u32(crc24(bytes)).subarray(1)))}`]
    : [];
  return [
    `-----BEGIN PGP ${type} KEY BLOCK-----`,
    "",
    ...lines,
    ...footer,
    `-----END PGP ${type} KEY BLOCK-----`,
    "",
  ].join("\n");
}

export async function generatePgpKey(
  options: PgpKeyOptions,
): Promise<GeneratedPgpKey> {
  const { version } = options;
  const userId = userIdOf(options.name, options.email);
  const createdAt = options.created ?? new Date();
  const created = Math.floor(createdAt.getTime() / 1000);
  const expires = expirySeconds(
    new Date(created * 1000),
    options.expiresInYears,
  );

  const signing = await rawKeys("Ed25519");
  const encryption = await rawKeys("X25519");
  const primary = await keyPacket(version, created, "sign", signing);
  const subkey = await keyPacket(version, created, "encrypt", encryption);
  const signer: Signer = {
    key: primary,
    sign: async (digest) =>
      new Uint8Array(
        await crypto.subtle.sign("Ed25519", signing.pair.privateKey, digest),
      ),
  };

  const common = [
    subpacket(subpacketType.creation, u32(created)),
    subpacket(
      subpacketType.issuerFingerprint,
      concat(Uint8Array.of(version), primary.fingerprint),
    ),
  ];
  const expiry =
    expires > 0 ? [subpacket(subpacketType.keyExpiration, u32(expires))] : [];
  const preferences = [
    subpacket(subpacketType.preferredSymmetric, Uint8Array.of(9, 8, 7)),
    subpacket(subpacketType.preferredHash, Uint8Array.of(10, 9, 8)),
    ...(version === 6
      ? [subpacket(subpacketType.preferredAead, Uint8Array.of(9, 2))]
      : [
          subpacket(subpacketType.preferredCompression, Uint8Array.of(2, 3, 1)),
        ]),
    subpacket(
      subpacketType.features,
      Uint8Array.of(version === 6 ? 0x09 : 0x01),
    ),
  ];
  const primaryFlags = subpacket(subpacketType.keyFlags, Uint8Array.of(0x03));
  const userIdBytes = encoder.encode(userId);
  const primaryData = hashedKey(version, primary.publicBody);

  const certification =
    version === 6
      ? await signature(
          signer,
          signatureType.positiveCertification,
          [...common, subpacket(subpacketType.primaryUserId, Uint8Array.of(1))],
          concat(
            primaryData,
            Uint8Array.of(0xb4),
            u32(userIdBytes.length),
            userIdBytes,
          ),
        )
      : await signature(
          signer,
          signatureType.positiveCertification,
          [
            ...common,
            primaryFlags,
            ...expiry,
            ...preferences,
            subpacket(subpacketType.primaryUserId, Uint8Array.of(1)),
          ],
          concat(
            primaryData,
            Uint8Array.of(0xb4),
            u32(userIdBytes.length),
            userIdBytes,
          ),
        );
  const directKey =
    version === 6
      ? await signature(
          signer,
          signatureType.directKey,
          [...common, primaryFlags, ...expiry, ...preferences],
          primaryData,
        )
      : new Uint8Array();
  const binding = await signature(
    signer,
    signatureType.subkeyBinding,
    [
      ...common,
      subpacket(subpacketType.keyFlags, Uint8Array.of(0x0c)),
      ...expiry,
    ],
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

  for (const secret of [
    signing.secret,
    encryption.secret,
    primary.secretMaterial,
    subkey.secretMaterial,
  ])
    secret.fill(0);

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
