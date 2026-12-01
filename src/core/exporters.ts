import type {
  EncryptedEntry,
  Entry,
  EntryTimes,
} from "@rabbit-company/passky-api";

import { toCsv } from "./csv.ts";

export const exportFormats = [
  "passky",
  "passky-backup",
  "bitwarden",
  "lastpass",
  "keepassxc",
  "nordpass",
  "keeper",
  "dashlane",
] as const;

export type ExportFormat = (typeof exportFormats)[number];

export interface ExportFile {
  name: string;
  type: "application/json" | "text/csv" | "text/plain" | "application/pgp-keys";
  content: string;
}

type CsvLayout = { header: string[]; row: (entry: Entry) => string[] };

const flag = (entry: Entry) => (entry.favorite ? "1" : "0");

const csvLayouts: Record<
  "bitwarden" | "lastpass" | "keepassxc" | "nordpass" | "keeper" | "dashlane",
  CsvLayout
> = {
  bitwarden: {
    header: [
      "folder",
      "favorite",
      "type",
      "name",
      "notes",
      "fields",
      "reprompt",
      "login_uri",
      "login_username",
      "login_password",
      "login_totp",
    ],
    row: (entry) => [
      entry.folder,
      entry.favorite ? "1" : "",
      "login",
      entry.website,
      entry.message,
      "",
      "0",
      entry.website,
      entry.username,
      entry.password,
      entry.otp,
    ],
  },
  lastpass: {
    header: [
      "url",
      "username",
      "password",
      "totp",
      "extra",
      "name",
      "grouping",
      "fav",
    ],
    row: (entry) => [
      entry.website,
      entry.username,
      entry.password,
      entry.otp,
      entry.message,
      entry.website,
      entry.folder,
      flag(entry),
    ],
  },
  keepassxc: {
    header: ["Group", "Title", "Username", "Password", "URL", "Notes", "TOTP"],
    row: (entry) => [
      entry.folder ? `Root/${entry.folder}` : "Root",
      entry.website,
      entry.username,
      entry.password,
      entry.website,
      entry.message,
      entry.otp,
    ],
  },
  nordpass: {
    header: ["name", "url", "username", "password", "note", "folder"],
    row: (entry) => [
      entry.website,
      entry.website,
      entry.username,
      entry.password,
      entry.message,
      entry.folder,
    ],
  },
  keeper: {
    header: [
      "Folder",
      "Title",
      "Login",
      "Password",
      "Website Address",
      "Notes",
    ],
    row: (entry) => [
      entry.folder,
      entry.website,
      entry.username,
      entry.password,
      entry.website,
      entry.message,
    ],
  },
  dashlane: {
    header: [
      "username",
      "title",
      "password",
      "note",
      "url",
      "category",
      "otpUrl",
    ],
    row: (entry) => [
      entry.username,
      entry.website,
      entry.password,
      entry.message,
      entry.website,
      entry.folder,
      entry.otp,
    ],
  },
};

const timesOf = ({
  createdAt,
  updatedAt,
  passwordChangedAt,
}: EntryTimes): EntryTimes => ({
  ...(createdAt ? { createdAt } : {}),
  ...(updatedAt ? { updatedAt } : {}),
  ...(passwordChangedAt ? { passwordChangedAt } : {}),
});

export function exportEntries(
  format: Exclude<ExportFormat, "passky-backup">,
  entries: (Entry & EntryTimes)[],
  date = new Date(),
): ExportFile {
  const day = date.toISOString().slice(0, 10);

  if (format === "passky") {
    const passwords = entries.map((entry) => ({
      website: entry.website,
      username: entry.username,
      password: entry.password,
      message: entry.message,
      folder: entry.folder,
      favorite: entry.favorite,
      otp: entry.otp,
      kind: entry.kind,
      data: entry.data,
      ...timesOf(entry),
    }));

    return {
      name: `passky-export-${day}.json`,
      type: "application/json",
      content: JSON.stringify({ encrypted: false, passwords }, null, "\t"),
    };
  }

  const layout = csvLayouts[format];

  const logins = entries.filter((entry) => entry.kind === "login");

  return {
    name: `${format}-${day}.csv`,
    type: "text/csv",
    content: toCsv([layout.header, ...logins.map(layout.row)]),
  };
}

export function exportBackup(
  encrypted: (EncryptedEntry & EntryTimes)[],
  date = new Date(),
): ExportFile {
  const passwords = encrypted.map((entry) => ({
    website: entry.website,
    username: entry.username,
    password: entry.password,
    message: entry.message,
    folder: entry.folder,
    favorite: entry.favorite,
    otp: entry.otp,
    kind: entry.kind,
    data: entry.data,
    ...timesOf(entry),
  }));

  return {
    name: `passky-backup-${date.toISOString().slice(0, 10)}.json`,
    type: "application/json",
    content: JSON.stringify({ encrypted: true, passwords }, null, "\t"),
  };
}
