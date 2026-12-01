import { MAX_ENTRY_DATA, type EntryKind } from "@rabbit-company/passky-api";

import { parsePgpKey, type PgpKey } from "./pgp.ts";
import {
  parseSshPrivateKey,
  parseSshPublicKey,
  type SshPrivateKey,
  type SshPublicKey,
} from "./ssh.ts";

export type KeyKind = "ssh-key" | "pgp-key";

export interface KeyData {
  publicKey: string;
  privateKey: string;
}

export type KeyProblem =
  | "missing-key"
  | "invalid-public-key"
  | "invalid-private-key"
  | "keys-do-not-match"
  | "too-large";

export class KeyItemError extends Error {
  constructor(readonly problem: KeyProblem) {
    super(problem);
  }
}

export interface SshSummary {
  kind: "ssh-key";
  publicKey: SshPublicKey | null;
  privateKey: SshPrivateKey | null;
}

export interface PgpSummary {
  kind: "pgp-key";
  publicKey: PgpKey | null;
  privateKey: PgpKey | null;
}

export type KeySummary = SshSummary | PgpSummary;

export function readKeyData(data: string): KeyData {
  try {
    const parsed = JSON.parse(data) as Partial<KeyData>;
    return {
      publicKey: typeof parsed.publicKey === "string" ? parsed.publicKey : "",
      privateKey:
        typeof parsed.privateKey === "string" ? parsed.privateKey : "",
    };
  } catch {
    return { publicKey: "", privateKey: "" };
  }
}

function writeKeyData(data: KeyData): string {
  const text = JSON.stringify({
    publicKey: data.publicKey,
    privateKey: data.privateKey,
  });
  if (text.length > MAX_ENTRY_DATA) throw new KeyItemError("too-large");
  return text;
}

async function attempt<T>(
  work: () => Promise<T>,
  problem: KeyProblem,
): Promise<T> {
  try {
    return await work();
  } catch {
    throw new KeyItemError(problem);
  }
}

export async function prepareKeyItem(
  kind: KeyKind,
  input: KeyData,
): Promise<{ data: string; summary: KeySummary }> {
  const publicText = input.publicKey.trim();
  const privateText = input.privateKey.trim()
    ? `${input.privateKey.trim()}\n`
    : "";
  if (!publicText && !privateText) throw new KeyItemError("missing-key");

  if (kind === "ssh-key") {
    const privateKey = privateText
      ? await attempt(
          () => parseSshPrivateKey(privateText),
          "invalid-private-key",
        )
      : null;
    const publicKey = publicText
      ? await attempt(() => parseSshPublicKey(publicText), "invalid-public-key")
      : (privateKey?.publicKey ?? null);
    if (
      publicKey &&
      privateKey?.publicKey &&
      publicKey.fingerprint !== privateKey.publicKey.fingerprint
    )
      throw new KeyItemError("keys-do-not-match");

    return {
      data: writeKeyData({
        publicKey: publicKey?.line ?? "",
        privateKey: privateText,
      }),
      summary: { kind, publicKey, privateKey },
    };
  }

  const publicKey = publicText
    ? await attempt(() => parsePgpKey(publicText), "invalid-public-key")
    : null;
  const privateKey = privateText
    ? await attempt(() => parsePgpKey(privateText), "invalid-private-key")
    : null;
  if (publicKey && publicKey.type !== "public")
    throw new KeyItemError("invalid-public-key");
  if (privateKey && privateKey.type !== "private")
    throw new KeyItemError("invalid-private-key");
  if (
    publicKey &&
    privateKey &&
    publicKey.fingerprint !== privateKey.fingerprint
  )
    throw new KeyItemError("keys-do-not-match");

  return {
    data: writeKeyData({
      publicKey: publicText ? `${publicText}\n` : "",
      privateKey: privateText,
    }),
    summary: { kind, publicKey, privateKey },
  };
}

export async function summarizeKeyItem(
  kind: KeyKind,
  data: string,
): Promise<KeySummary> {
  const keys = readKeyData(data);
  const quiet = <T>(work: Promise<T>) => work.catch(() => null);

  if (kind === "ssh-key") {
    const privateKey = keys.privateKey
      ? await quiet(parseSshPrivateKey(keys.privateKey))
      : null;
    const publicKey = keys.publicKey
      ? await quiet(parseSshPublicKey(keys.publicKey))
      : (privateKey?.publicKey ?? null);
    return { kind, publicKey, privateKey };
  }

  return {
    kind,
    publicKey: keys.publicKey ? await quiet(parsePgpKey(keys.publicKey)) : null,
    privateKey: keys.privateKey
      ? await quiet(parsePgpKey(keys.privateKey))
      : null,
  };
}

export function keyFingerprint(summary: KeySummary): string | null {
  if (summary.kind === "ssh-key") return summary.publicKey?.fingerprint ?? null;
  return (summary.publicKey ?? summary.privateKey)?.fingerprint ?? null;
}

export function keyAlgorithm(summary: KeySummary): string | null {
  if (summary.kind === "ssh-key") {
    const key = summary.publicKey;
    if (!key) return null;
    const name = key.type
      .replace(/^ssh-|@openssh\.com$/g, "")
      .replace("ecdsa-sha2-nistp", "ECDSA P-")
      .toUpperCase();
    return key.bits && (key.type === "ssh-rsa" || key.type === "ssh-dss")
      ? `${name} ${key.bits}`
      : name;
  }
  return (summary.publicKey ?? summary.privateKey)?.algorithm ?? null;
}

export function unprotectedPrivateKey(summary: KeySummary): boolean {
  return summary.privateKey !== null && !summary.privateKey.encrypted;
}
