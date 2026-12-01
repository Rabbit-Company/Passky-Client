import {
  emptyEntry,
  entryKinds,
  validateEntry,
  type EncryptedEntry,
  type Entry,
  type EntryKind,
  type EntryTimes,
} from "@rabbit-company/passky-api";

import type { StoredPasskey } from "./passkey.ts";

import { cardData, noteData } from "./cards.ts";
import { parseCsv } from "./csv.ts";
import { isZip, readZipEntry } from "./zip.ts";
import { normalizeWebsite } from "./website.ts";

export const importFormats = [
  "passky",
  "bitwarden",
  "lastpass",
  "chromium",
  "firefox",
  "onepassword",
  "dashlane",
  "nordpass",
  "keepassxc",
  "keeper",
] as const;

export type ImportFormat = (typeof importFormats)[number];

export interface SkippedRow {
  row: number;
  reason: "missing-fields" | "invalid-entry";
}

export interface ImportResult {
  entries: (Entry & EntryTimes)[];
  skipped: SkippedRow[];
}

export class ImportError extends Error {
  constructor(readonly reason: "invalid-file" | "encrypted-backup") {
    super(reason);
  }
}

type Field =
  | "website"
  | "title"
  | "username"
  | "password"
  | "message"
  | "folder"
  | "favorite"
  | "otp";
type ImportRecord = Partial<Record<Field, string>> & {
  kind?: EntryKind;
  data?: string;
  times?: EntryTimes;
};

const EARLIEST_TIME = Date.UTC(2000, 0, 1);

function importedTime(value: unknown, now = Date.now()): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const time = typeof value === "number" ? value * 1000 : Date.parse(value);
  return Number.isFinite(time) && time >= EARLIEST_TIME && time <= now
    ? new Date(time).toISOString()
    : undefined;
}

function importedTimes(
  created: unknown,
  updated: unknown,
  passwordChanged: unknown,
): EntryTimes {
  const times: EntryTimes = {};
  const createdAt = importedTime(created);
  const updatedAt = importedTime(updated);
  const passwordChangedAt = importedTime(passwordChanged);
  if (createdAt) times.createdAt = createdAt;
  if (updatedAt) times.updatedAt = updatedAt;
  if (passwordChangedAt) times.passwordChangedAt = passwordChangedAt;
  return times;
}

function base64Url(value: string): string | null {
  const clean = value
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return /^[A-Za-z0-9_-]+$/.test(clean) ? clean : null;
}

function credentialIdOf(value: string): string | null {
  if (value.startsWith("b64.")) return base64Url(value.slice(4));
  const hex = value.replace(/-/g, "");
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) return base64Url(value);
  const bytes = Uint8Array.from(
    hex.match(/../g)!.map((pair) => Number.parseInt(pair, 16)),
  );
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function bitwardenPasskey(
  value: unknown,
  item: Record<string, unknown>,
  folder: string,
): ImportRecord | null {
  const credential = record(value);
  if (
    text(credential.keyType) !== "public-key" ||
    text(credential.keyAlgorithm) !== "ECDSA" ||
    text(credential.keyCurve) !== "P-256"
  )
    return null;

  const rpId = text(credential.rpId)?.trim().toLowerCase();
  const credentialId = credentialIdOf(text(credential.credentialId) ?? "");
  const privateKey = base64Url(text(credential.keyValue) ?? "");
  const userHandle = base64Url(text(credential.userHandle) ?? "");
  if (!rpId || !credentialId || !privateKey || !userHandle) return null;

  const userName = text(credential.userName) ?? "";
  const times = importedTimes(
    text(credential.creationDate) ?? item.creationDate,
    item.revisionDate,
    text(credential.creationDate) ?? item.creationDate,
  );
  const passkey: StoredPasskey = {
    rpId,
    credentialId,
    userHandle,
    userName,
    userDisplayName: text(credential.userDisplayName) ?? userName,
    privateKey,
    algorithm: -7,
    created: times.createdAt ?? new Date().toISOString(),
  };

  return {
    website: rpId,
    username: userName,
    password: "",
    folder,
    favorite: item.favorite === true ? "1" : "",
    kind: "passkey",
    data: JSON.stringify(passkey),
    times,
  };
}

const columnAliases: Record<Field, string[]> = {
  website: [
    "url",
    "login_uri",
    "website",
    "website address",
    "web site",
    "uri",
    "origin",
    "hostname",
  ],
  title: ["name", "title"],
  username: [
    "username",
    "login_username",
    "login",
    "user name",
    "user",
    "email",
  ],
  password: ["password", "login_password"],
  message: ["extra", "notes", "note", "comments", "comment"],
  folder: ["folder", "grouping", "group", "category"],
  favorite: ["fav", "favorite", "favourite"],
  otp: ["totp", "login_totp", "otpauth", "otpurl", "otp", "otpsecret"],
};

const positionalColumns: Partial<
  Record<ImportFormat, Partial<Record<Field, number>>>
> = {
  keeper: {
    folder: 0,
    title: 1,
    username: 2,
    password: 3,
    website: 4,
    message: 5,
  },
};

const ignoredFolders = new Set(["root", "(none)", "none"]);

export function importEntries(
  format: ImportFormat,
  text: string,
): ImportResult {
  if (format === "passky") return importPasskyJson(text);
  if (format === "bitwarden" && text.trimStart().startsWith("{"))
    return importBitwardenJson(text);

  return importCsv(format, text);
}

function importCsv(format: ImportFormat, text: string): ImportResult {
  let rows: string[][];

  try {
    rows = parseCsv(text);
  } catch {
    throw new ImportError("invalid-file");
  }

  if (rows.length === 0) throw new ImportError("invalid-file");

  const header = rows[0]!.map((name) => name.trim().toLowerCase());
  const columns = columnsFromHeader(header);
  const positional = positionalColumns[format];

  if (!columns && !positional) throw new ImportError("invalid-file");

  const mapping = columns ?? positional!;
  const firstRow = columns ? 1 : 0;

  return collect(
    rows.slice(firstRow).map((row) => readRow(row, mapping)),
    firstRow + 1,
  );
}

function columnsFromHeader(
  header: string[],
): Partial<Record<Field, number>> | null {
  const columns: Partial<Record<Field, number>> = {};

  for (const field of Object.keys(columnAliases) as Field[]) {
    const index = columnAliases[field]
      .map((alias) => header.indexOf(alias))
      .find((candidate) => candidate >= 0);
    if (index !== undefined) columns[field] = index;
  }

  return columns.password !== undefined &&
    (columns.website !== undefined || columns.title !== undefined)
    ? columns
    : null;
}

function readRow(
  row: string[],
  mapping: Partial<Record<Field, number>>,
): ImportRecord {
  const record: ImportRecord = {};

  for (const [field, index] of Object.entries(mapping) as [Field, number][])
    record[field] = row[index];

  return record;
}

function isTrue(value: string | undefined): boolean {
  return ["1", "true", "yes", "x"].includes((value ?? "").trim().toLowerCase());
}

function folderName(value: string | undefined): string {
  const name = (value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .replace(/^Root\//i, "");

  return ignoredFolders.has(name.toLowerCase()) ? "" : name.slice(0, 64);
}

function collect(
  records: ImportRecord[],
  firstRowNumber: number,
): ImportResult {
  const result: ImportResult = { entries: [], skipped: [] };

  records.forEach((record, index) => {
    const row = firstRowNumber + index;
    const keyItem = record.kind !== undefined && record.kind !== "login";
    const name = record.website?.trim() || record.title?.trim() || "";
    const website = keyItem ? name : normalizeWebsite(name);

    if (
      !website ||
      (!keyItem &&
        (record.username === undefined || record.password === undefined))
    ) {
      result.skipped.push({ row, reason: "missing-fields" });
      return;
    }

    const fields = emptyEntry({
      website,
      username: record.username ?? "",
      password: record.password ?? "",
      message: record.message ?? "",
      folder: folderName(record.folder),
      favorite: isTrue(record.favorite),
      otp: (record.otp ?? "").trim(),
      kind: record.kind ?? "login",
      data: record.data ?? "",
    });
    const entry = { ...fields, ...record.times };

    if (validateEntry(fields) !== null)
      result.skipped.push({ row, reason: "invalid-entry" });
    else result.entries.push(entry);
  });

  return result;
}

function parseJson(text: string): Record<string, unknown> {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ImportError("invalid-file");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new ImportError("invalid-file");

  return parsed as Record<string, unknown>;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function importPasskyJson(source: string): ImportResult {
  const file = parseJson(source);

  if (file.encrypted === true) throw new ImportError("encrypted-backup");
  if (file.encrypted !== false || !Array.isArray(file.passwords))
    throw new ImportError("invalid-file");

  const records = file.passwords.map((item) => {
    const value = record(item);

    return {
      website: text(value.website),
      username: text(value.username),
      password: text(value.password),
      message: text(value.message),
      folder: text(value.folder),
      favorite: value.favorite === true ? "1" : "",
      otp: text(value.otp),
      kind: (entryKinds as readonly unknown[]).includes(value.kind)
        ? (value.kind as EntryKind)
        : "login",
      data: text(value.data) ?? "",
      times: importedTimes(
        value.createdAt,
        value.updatedAt,
        value.passwordChangedAt,
      ),
    };
  });

  return collect(records, 1);
}

function importBitwardenJson(source: string): ImportResult {
  const file = parseJson(source);

  if (file.encrypted === true) throw new ImportError("encrypted-backup");
  if (!Array.isArray(file.items)) throw new ImportError("invalid-file");

  const folders = new Map(
    (Array.isArray(file.folders) ? file.folders : [])
      .map(record)
      .map((folder) => [text(folder.id), text(folder.name)]),
  );
  const items = file.items.map(record);
  const extras = items.flatMap((item): ImportRecord[] => {
    const folder = folders.get(text(item.folderId)) ?? "";
    const shared = {
      title: text(item.name),
      folder,
      favorite: item.favorite === true ? "1" : "",
      times: importedTimes(
        item.creationDate,
        item.revisionDate,
        item.creationDate,
      ),
    };
    if (item.type === 2)
      return [
        {
          ...shared,
          website: text(item.name),
          kind: "note",
          data: noteData(text(item.notes) ?? ""),
        },
      ];
    if (item.type !== 3) return [];

    const card = record(item.card);
    return [
      {
        ...shared,
        website: text(item.name),
        message: text(item.notes) ?? "",
        kind: "card",
        data: cardData({
          cardholder: text(card.cardholderName) ?? "",
          number: text(card.number) ?? "",
          expMonth: text(card.expMonth) ?? "",
          expYear: text(card.expYear) ?? "",
          cvv: text(card.code) ?? "",
          pin: "",
        }),
      },
    ];
  });
  const logins = items.filter((item) => item.type === 1);
  const records = logins.flatMap((item) => {
    const login = record(item.login);
    const uris = Array.isArray(login.uris) ? login.uris : [];
    const folder = folders.get(text(item.folderId)) ?? "";
    const passkeys = (
      Array.isArray(login.fido2Credentials) ? login.fido2Credentials : []
    ).map(
      (credential) =>
        bitwardenPasskey(credential, item, folder) ?? {
          kind: "passkey" as const,
        },
    );
    const hasPassword =
      text(login.password) !== undefined && text(login.password) !== "";
    if (passkeys.length > 0 && !hasPassword) return passkeys;

    return [
      {
        website: text(record(uris[0]).uri),
        title: text(item.name),
        username: text(login.username),
        password: text(login.password),
        message: text(item.notes) ?? text(login.notes) ?? "",
        folder,
        favorite: item.favorite === true ? "1" : "",
        otp: text(login.totp),
        times: importedTimes(
          item.creationDate,
          item.revisionDate,
          text(login.passwordRevisionDate) ?? item.creationDate,
        ),
      },
      ...passkeys,
    ];
  });

  return collect([...records, ...extras], 1);
}

const ONEPASSWORD_LOGIN = "001";
const ONEPASSWORD_PASSWORD = "005";
const ONEPASSWORD_SSH_KEY = "114";
const ONEPASSWORD_NOTE = "003";
const ONEPASSWORD_CARD = "002";
const onePasswordCategories = new Set([
  ONEPASSWORD_LOGIN,
  ONEPASSWORD_PASSWORD,
  ONEPASSWORD_SSH_KEY,
  ONEPASSWORD_NOTE,
  ONEPASSWORD_CARD,
]);

function onePasswordFields(
  details: Record<string, unknown>,
): Record<string, unknown>[] {
  const sections = Array.isArray(details.sections)
    ? details.sections.map(record)
    : [];
  return sections.flatMap((section) =>
    Array.isArray(section.fields) ? section.fields.map(record) : [],
  );
}

function onePasswordRecord(
  item: Record<string, unknown>,
  folder: string,
): ImportRecord {
  const overview = record(item.overview);
  const details = record(item.details);
  const category = text(item.categoryUuid);
  const fields = onePasswordFields(details);
  const urls = Array.isArray(overview.urls) ? overview.urls.map(record) : [];
  const history = (
    Array.isArray(details.passwordHistory)
      ? details.passwordHistory.map(record)
      : []
  )
    .map((entry) => entry.time)
    .filter((time): time is number => typeof time === "number");
  const tags = Array.isArray(overview.tags)
    ? overview.tags.filter((tag): tag is string => typeof tag === "string")
    : [];
  const base = {
    title: text(overview.title),
    message: text(details.notesPlain) ?? "",
    folder: tags[0] ?? folder,
    favorite: typeof item.favIndex === "number" && item.favIndex > 0 ? "1" : "",
    times: importedTimes(
      item.createdAt,
      item.updatedAt,
      history.length > 0 ? Math.max(...history) : item.createdAt,
    ),
  };

  if (category === ONEPASSWORD_NOTE)
    return {
      ...base,
      website: base.title,
      message: "",
      kind: "note",
      data: noteData(text(details.notesPlain) ?? ""),
    };

  if (category === ONEPASSWORD_CARD) {
    const field = (id: string) =>
      record(fields.find((candidate) => candidate.id === id)?.value);
    const expiry = String(field("expiry").monthYear ?? "");
    return {
      ...base,
      website: base.title,
      kind: "card",
      data: cardData({
        cardholder: text(field("cardholder").string) ?? "",
        number:
          text(field("ccnum").creditCardNumber) ??
          text(field("ccnum").string) ??
          "",
        expMonth: expiry.length === 6 ? expiry.slice(4) : "",
        expYear: expiry.length === 6 ? expiry.slice(0, 4) : "",
        cvv: text(field("cvv").concealed) ?? "",
        pin: text(field("pin").concealed) ?? "",
      }),
    };
  }

  if (category === ONEPASSWORD_SSH_KEY) {
    const key = fields
      .map((field) => record(record(field.value).sshKey))
      .find((value) => text(value.privateKey));
    if (!key) return { kind: "ssh-key" };
    return {
      ...base,
      website: base.title,
      username: "",
      password: "",
      kind: "ssh-key",
      data: JSON.stringify({
        publicKey: text(record(key.metadata).publicKey) ?? "",
        privateKey: text(key.privateKey) ?? "",
      }),
    };
  }

  const loginFields = Array.isArray(details.loginFields)
    ? details.loginFields.map(record)
    : [];
  const designated = (designation: string) =>
    text(loginFields.find((field) => field.designation === designation)?.value);
  const totp = fields
    .map((field) => text(record(field.value).totp))
    .find((value) => value);

  return {
    ...base,
    website: text(overview.url) ?? text(urls[0]?.url),
    username:
      designated("username") ??
      (category === ONEPASSWORD_PASSWORD ? "" : undefined),
    password: designated("password") ?? text(details.password),
    otp: totp,
  };
}

function importOnePux(source: string): ImportResult {
  const file = parseJson(source);
  if (!Array.isArray(file.accounts)) throw new ImportError("invalid-file");

  const vaults = file.accounts
    .map(record)
    .flatMap((account) =>
      Array.isArray(account.vaults) ? account.vaults.map(record) : [],
    );
  const records = vaults.flatMap((vault) => {
    const folder =
      vaults.length > 1 ? (text(record(vault.attrs).name) ?? "") : "";
    const items = Array.isArray(vault.items) ? vault.items.map(record) : [];
    return items
      .filter((item) => item.state !== "deleted" && item.trashed !== true)
      .map((item) =>
        onePasswordCategories.has(text(item.categoryUuid) ?? "")
          ? onePasswordRecord(item, folder)
          : {},
      );
  });

  return collect(records, 1);
}

export async function importFile(
  format: ImportFormat,
  file: Blob,
): Promise<ImportResult> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (format !== "onepassword" || !isZip(bytes))
    return importEntries(format, new TextDecoder().decode(bytes));

  let data: Uint8Array | null;
  try {
    data = await readZipEntry(bytes, "export.data");
  } catch {
    throw new ImportError("invalid-file");
  }
  if (!data) throw new ImportError("invalid-file");
  return importOnePux(new TextDecoder().decode(data));
}

export function readBackupFile(source: string): EncryptedEntry[] {
  const file = parseJson(source);
  if (file.encrypted !== true || !Array.isArray(file.passwords))
    throw new ImportError("invalid-file");

  return file.passwords.map(record).flatMap((item) => {
    const entry = {
      website: text(item.website),
      username: text(item.username),
      password: text(item.password),
      message: text(item.message) ?? "",
      folder: text(item.folder) ?? "",
      favorite: text(item.favorite) ?? "",
      otp: text(item.otp) ?? "",
      kind: text(item.kind) ?? "",
      data: text(item.data) ?? "",
      ...importedTimes(item.createdAt, item.updatedAt, item.passwordChangedAt),
    };

    return entry.website !== undefined &&
      entry.username !== undefined &&
      entry.password !== undefined
      ? [entry as EncryptedEntry & EntryTimes]
      : [];
  });
}
