export interface PgpKey {
  type: "public" | "private";
  version: number;
  fingerprint: string;
  keyId: string;
  algorithm: string;
  userIds: string[];
  subkeys: number;
  created: Date;
  encrypted: boolean;
}

export class PgpKeyError extends Error {}

interface Packet {
  tag: number;
  body: Uint8Array;
}

const curves: Record<string, string> = {
  "2b06010401da470f01": "Ed25519",
  "2b060104019755010501": "Curve25519",
  "2a8648ce3d030107": "NIST P-256",
  "2b81040022": "NIST P-384",
  "2b81040023": "NIST P-521",
  "2b2403030208010107": "Brainpool P-256",
  "2b240303020801010b": "Brainpool P-384",
  "2b240303020801010d": "Brainpool P-512",
};

const hex = (bytes: Uint8Array) =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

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

function dearmor(text: string): {
  type: "public" | "private";
  bytes: Uint8Array;
} {
  const match =
    /-----BEGIN PGP (PUBLIC|PRIVATE) KEY BLOCK-----\r?\n([\s\S]*?)-----END PGP \1 KEY BLOCK-----/.exec(
      text.trim(),
    );
  if (!match) throw new PgpKeyError("not an armored PGP key");

  const lines = match[2]!.split(/\r?\n/);
  const blank = lines.findIndex((line) => line.trim() === "");
  const body = (
    blank >= 0 && lines.slice(0, blank).every((line) => /^[\w-]+: /.test(line))
      ? lines.slice(blank + 1)
      : lines
  )
    .map((line) => line.trim())
    .filter(Boolean);
  const checksum =
    body.length > 0 && /^=[A-Za-z0-9+/]{4}$/.test(body.at(-1)!)
      ? body.pop()!
      : null;

  const encoded = body.join("");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
    throw new PgpKeyError("damaged armor");
  const bytes = Uint8Array.from(atob(encoded), (character) =>
    character.charCodeAt(0),
  );

  if (checksum) {
    const expected = atob(checksum.slice(1));
    const value =
      (expected.charCodeAt(0) << 16) |
      (expected.charCodeAt(1) << 8) |
      expected.charCodeAt(2);
    if (value !== crc24(bytes))
      throw new PgpKeyError("armor checksum does not match");
  }

  return { type: match[1] === "PUBLIC" ? "public" : "private", bytes };
}

function packets(bytes: Uint8Array): Packet[] {
  const result: Packet[] = [];
  let offset = 0;

  while (offset < bytes.length) {
    const header = bytes[offset++]!;
    if (!(header & 0x80)) throw new PgpKeyError("damaged packet");

    let tag: number;
    let length: number;
    if (header & 0x40) {
      tag = header & 0x3f;
      const first = bytes[offset++]!;
      if (first < 192) length = first;
      else if (first < 224)
        length = ((first - 192) << 8) + bytes[offset++]! + 192;
      else if (first === 255) {
        length = new DataView(
          bytes.buffer,
          bytes.byteOffset + offset,
          4,
        ).getUint32(0);
        offset += 4;
      } else throw new PgpKeyError("partial packets are not supported");
    } else {
      tag = (header >> 2) & 0x0f;
      const kind = header & 0x03;
      if (kind === 0) length = bytes[offset++]!;
      else if (kind === 1) {
        length = (bytes[offset]! << 8) | bytes[offset + 1]!;
        offset += 2;
      } else if (kind === 2) {
        length = new DataView(
          bytes.buffer,
          bytes.byteOffset + offset,
          4,
        ).getUint32(0);
        offset += 4;
      } else length = bytes.length - offset;
    }

    if (offset + length > bytes.length)
      throw new PgpKeyError("truncated packet");
    result.push({ tag, body: bytes.subarray(offset, offset + length) });
    offset += length;
  }

  return result;
}

function keyMaterial(body: Uint8Array): {
  publicLength: number;
  algorithm: string;
} {
  const version = body[0];
  const algorithm = body[5]!;

  if (version === 5 || version === 6) {
    const length = new DataView(body.buffer, body.byteOffset + 6, 4).getUint32(
      0,
    );
    return {
      publicLength: 10 + length,
      algorithm: algorithmName(algorithm, body.subarray(10, 10 + length)),
    };
  }
  if (version !== 4) throw new PgpKeyError("unsupported key version");

  let offset = 6;
  const mpi = () => {
    const bits = (body[offset]! << 8) | body[offset + 1]!;
    offset += 2 + Math.ceil(bits / 8);
    return bits;
  };
  const oid = () => {
    const length = body[offset]!;
    const value = hex(body.subarray(offset + 1, offset + 1 + length));
    offset += 1 + length;
    return value;
  };

  let name: string;
  if (algorithm === 1 || algorithm === 2 || algorithm === 3) {
    name = `RSA ${mpi()}`;
    mpi();
  } else if (algorithm === 17) {
    name = `DSA ${mpi()}`;
    mpi();
    mpi();
    mpi();
  } else if (algorithm === 16 || algorithm === 20) {
    name = `ElGamal ${mpi()}`;
    mpi();
    mpi();
  } else if (algorithm === 18) {
    name = `ECDH ${curves[oid()] ?? "curve"}`;
    mpi();
    offset += 1 + body[offset]!;
  } else if (algorithm === 19) {
    name = `ECDSA ${curves[oid()] ?? "curve"}`;
    mpi();
  } else if (algorithm === 22) {
    name = `EdDSA ${curves[oid()] ?? "curve"}`;
    mpi();
  } else {
    const sizes: Record<number, [string, number]> = {
      25: ["X25519", 32],
      26: ["X448", 56],
      27: ["Ed25519", 32],
      28: ["Ed448", 57],
    };
    const known = sizes[algorithm];
    if (!known) throw new PgpKeyError("unsupported key algorithm");
    name = known[0];
    offset += known[1];
  }

  if (offset > body.length) throw new PgpKeyError("truncated key");
  return { publicLength: offset, algorithm: name };
}

function algorithmName(algorithm: number, material: Uint8Array): string {
  const names: Record<number, string> = {
    1: "RSA",
    17: "DSA",
    18: "ECDH",
    19: "ECDSA",
    22: "EdDSA",
    25: "X25519",
    26: "X448",
    27: "Ed25519",
    28: "Ed448",
  };
  if (algorithm === 1 && material.length > 2)
    return `RSA ${(material[0]! << 8) | material[1]!}`;
  return names[algorithm] ?? `algorithm ${algorithm}`;
}

async function fingerprintOf(
  version: number,
  publicPart: Uint8Array,
): Promise<string> {
  if (version === 4) {
    const data = new Uint8Array(3 + publicPart.length);
    data.set([0x99, publicPart.length >> 8, publicPart.length & 0xff]);
    data.set(publicPart, 3);
    return hex(
      new Uint8Array(await crypto.subtle.digest("SHA-1", data)),
    ).toUpperCase();
  }

  const data = new Uint8Array(5 + publicPart.length);
  data[0] = version === 6 ? 0x9b : 0x9a;
  new DataView(data.buffer).setUint32(1, publicPart.length);
  data.set(publicPart, 5);
  return hex(
    new Uint8Array(await crypto.subtle.digest("SHA-256", data)),
  ).toUpperCase();
}

export async function parsePgpKey(text: string): Promise<PgpKey> {
  const armored = dearmor(text);
  const list = packets(armored.bytes);
  const primary = list[0];
  const expected = armored.type === "public" ? 6 : 5;
  if (!primary || primary.tag !== expected)
    throw new PgpKeyError(
      armored.type === "public"
        ? "no public key in block"
        : "no private key in block",
    );

  const { publicLength, algorithm } = keyMaterial(primary.body);
  const version = primary.body[0]!;
  const fingerprint = await fingerprintOf(
    version,
    primary.body.subarray(0, publicLength),
  );
  const created = new Date(
    new DataView(primary.body.buffer, primary.body.byteOffset + 1, 4).getUint32(
      0,
    ) * 1000,
  );
  const encrypted =
    armored.type === "private" && primary.body[publicLength] !== 0;

  return {
    type: armored.type,
    version,
    fingerprint,
    keyId: version === 4 ? fingerprint.slice(-16) : fingerprint.slice(0, 16),
    algorithm,
    userIds: list
      .filter((packet) => packet.tag === 13)
      .map((packet) => new TextDecoder().decode(packet.body)),
    subkeys: list.filter((packet) => packet.tag === 14 || packet.tag === 7)
      .length,
    created,
    encrypted,
  };
}

export function formatFingerprint(fingerprint: string): string {
  return fingerprint.match(/.{1,4}/g)?.join(" ") ?? fingerprint;
}
