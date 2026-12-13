import { emptyEntry, validateEntry, type EncryptedEntry, type Entry, type EntryKind, type EntryTimes } from "@rabbit-company/passky-api";

import { fromBase64Url, toBase64Url, type StoredPasskey } from "./passkey.ts";

import { cardData, noteData } from "./cards.ts";
import { FIELD_NAME_MAX, isDate, soundsSecret, withCustomFields, type CustomField } from "./custom-fields.ts";
import { parseCsv } from "./csv.ts";
import { identityData, normalizeDate, splitName, withIdentityKind, type IdentityData } from "./identities.ts";
import { isZip, readZipEntry } from "./zip.ts";
import { element, elements, parseXml, textOf, type XmlElement } from "./xml.ts";
import { withLoginApps } from "./login-apps.ts";
import { LOGIN_EMAIL_MAX, withLoginAccount } from "./login-email.ts";
import { cleanLoginName, nameRepeatsWebsite, withLoginName } from "./login-name.ts";
import { normalizeWebsite } from "./website.ts";

export const importFormats = [
	"passky",
	"bitwarden",
	"protonpass",
	"apple",
	"lastpass",
	"chromium",
	"firefox",
	"onepassword",
	"dashlane",
	"nordpass",
	"enpass",
	"keepassxc",
	"keepass",
	"keeper",
	"kaspersky",
	"roboform",
	"csv",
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
	constructor(readonly reason: "invalid-file" | "encrypted-backup" | "encrypted-export") {
		super(reason);
	}
}

type Field = "website" | "title" | "username" | "password" | "message" | "folder" | "favorite" | "otp" | "created" | "updated" | "passwordChanged";
/** A name, a value, and whether to hide it. Without the last one the name decides. */
type ImportField = [name: string, value: string | undefined, hidden?: boolean];

type ImportRecord = Partial<Record<Field, string>> & {
	kind?: EntryKind;
	data?: string;
	/** The email of a login that has a username as well. */
	email?: string;
	/** What the file has that Passky has no field for. */
	fields?: ImportField[];
	times?: EntryTimes;
	/** Not an item at all, such as a row that only names a folder, so it is left out without counting as skipped. */
	ignored?: boolean;
};

const EARLIEST_TIME = Date.UTC(2000, 0, 1);

function importedTime(value: unknown, now = Date.now()): string | undefined {
	if (typeof value !== "string" && typeof value !== "number") return undefined;
	// Numbers are seconds, or milliseconds when they are too large to be seconds.
	const number = typeof value === "number" ? value : /^\d+$/.test(value.trim()) ? Number(value) : null;
	const time = number !== null ? (number > 1e11 ? number : number * 1000) : Date.parse(String(value));
	return Number.isFinite(time) && time >= EARLIEST_TIME && time <= now ? new Date(time).toISOString() : undefined;
}

function importedTimes(created: unknown, updated: unknown, passwordChanged: unknown): EntryTimes {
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
	const clean = value.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
	return /^[A-Za-z0-9_-]+$/.test(clean) ? clean : null;
}

function credentialIdOf(value: string): string | null {
	if (value.startsWith("b64.")) return base64Url(value.slice(4));
	const hex = value.replace(/-/g, "");
	if (!/^[0-9a-fA-F]{32}$/.test(hex)) return base64Url(value);
	const bytes = Uint8Array.from(hex.match(/../g)!.map((pair) => Number.parseInt(pair, 16)));
	return btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

function bitwardenPasskey(value: unknown, item: Record<string, unknown>, folder: string): ImportRecord | null {
	const credential = record(value);
	if (text(credential.keyType) !== "public-key" || text(credential.keyAlgorithm) !== "ECDSA" || text(credential.keyCurve) !== "P-256") return null;

	const rpId = text(credential.rpId)?.trim().toLowerCase();
	const credentialId = credentialIdOf(text(credential.credentialId) ?? "");
	const privateKey = base64Url(text(credential.keyValue) ?? "");
	const userHandle = base64Url(text(credential.userHandle) ?? "");
	if (!rpId || !credentialId || !privateKey || !userHandle) return null;

	const userName = text(credential.userName) ?? "";
	const times = importedTimes(text(credential.creationDate) ?? item.creationDate, item.revisionDate, text(credential.creationDate) ?? item.creationDate);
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
		"web address",
		"uri",
		"origin",
		"hostname",
		"domain",
		"site url",
		"password url",
		"secret url",
	],
	title: ["name", "title", "account", "label", "nickname", "displayname", "display name", "entry name", "entry", "item name", "password name", "secret name"],
	username: ["username", "login_username", "login", "user name", "login name", "user", "user id", "userid", "email", "e-mail", "email address"],
	password: ["password", "login_password", "pwd", "pass", "passwd"],
	message: ["extra", "notes", "note", "comments", "comment", "memo", "additionalinfo", "additional info", "description"],
	folder: ["folder", "grouping", "group", "category", "vault", "folder name", "folder path", "!group_name", "path"],
	favorite: ["fav", "favorite", "favourite"],
	otp: ["totp", "login_totp", "otpauth", "otpurl", "otp", "otpsecret", "otp secret", "totp secret", "twofasecret", "one-time code"],
	created: ["created", "timecreated", "createtime", "created at", "createdat", "creation date", "date created"],
	updated: ["last modified", "modified", "modifytime", "updated", "updatedat", "last_modified", "date modified"],
	passwordChanged: ["timepasswordchanged", "password changed", "passwordchangedat", "passwordrevisiondate"],
};

const positionalColumns: Partial<Record<ImportFormat, Partial<Record<Field, number>>>> = {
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

export function importEntries(format: ImportFormat, text: string): ImportResult {
	if (format === "passky") return importPasskyJson(text);
	if (format === "bitwarden" && text.trimStart().startsWith("{")) return importBitwardenJson(text);
	if (format === "protonpass" && text.trimStart().startsWith("{")) return importProtonPassJson(text);
	if (format === "keeper" && text.trimStart().startsWith("{")) return importKeeperJson(text);
	if (format === "enpass") return text.trimStart().startsWith("{") ? importEnpassJson(text) : importEnpassCsv(text);
	if (format === "keepass") return importKeePassXml(text);
	if (format === "kaspersky") return importKasperskyText(text);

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
	if (format === "csv") format = csvFormat(header);
	if (format === "dashlane") {
		const records = dashlaneRecords(header, rows.slice(1));
		if (records) return collect(records, 2);
	}
	const columns = columnsFromHeader(header);
	const positional = positionalColumns[format];

	if (!columns && !positional) throw new ImportError("invalid-file");

	const mapping = columns ?? positional!;
	const firstRow = columns ? 1 : 0;

	return collect(
		rows.slice(firstRow).map((row) =>
			refineRow(
				format,
				readRow(row, mapping),
				(name) => (columns ? row[header.indexOf(name)] : undefined),
				// RoboForm writes each extra field in a cell of its own, from its RfFieldsV2 column on.
				columns && header.includes("rffieldsv2") ? row.slice(header.indexOf("rffieldsv2")) : [],
			),
		),
		firstRow + 1,
	);
}

function columnsFromHeader(header: string[]): Partial<Record<Field, number>> | null {
	const columns: Partial<Record<Field, number>> = {};

	for (const field of Object.keys(columnAliases) as Field[]) {
		const index = columnAliases[field].map((alias) => header.indexOf(alias)).find((candidate) => candidate >= 0);
		if (index !== undefined) columns[field] = index;
	}

	// Zoho Vault keeps the username and password together in one SecretData column.
	const password = columns.password !== undefined || header.includes("secretdata");
	return password && (columns.website !== undefined || columns.title !== undefined) ? columns : null;
}

function readRow(row: string[], mapping: Partial<Record<Field, number>>): ImportRecord {
	const record: ImportRecord = {};

	for (const [field, index] of Object.entries(mapping) as [Field, number][]) record[field] = row[index];

	return record;
}

type Cell = (column: string) => string | undefined;

const monthNames = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** A card's expiry as written by other managers: 03/28, 03/2028, 2028-03, 0328 or June,2028. */
export function readExpiry(value: string | undefined): { expMonth: string; expYear: string } {
	const text = (value ?? "").trim();
	const iso = /^(\d{4})-(\d{1,2})/.exec(text);
	if (iso) return { expMonth: iso[2]!, expYear: iso[1]! };
	const slash = /^(\d{1,2})\s*\/\s*(\d{4}|\d{2})$/.exec(text);
	if (slash) return { expMonth: slash[1]!, expYear: slash[2]! };
	const compact = /^(\d{2})(\d{2})$/.exec(text);
	if (compact) return { expMonth: compact[1]!, expYear: compact[2]! };
	const named = /^([a-z]+)\s*,\s*(\d{4})$/i.exec(text);
	const month = named ? monthNames.indexOf(named[1]!.slice(0, 3).toLowerCase()) : -1;
	if (named && month >= 0) return { expMonth: String(month + 1), expYear: named[2]! };
	return { expMonth: "", expYear: "" };
}

/** Labelled values as lines of a note, leaving out the empty ones. */
function lines(...parts: (string | [string, string | undefined] | undefined)[]): string {
	return parts
		.map((part) => (Array.isArray(part) ? (part[1]?.trim() ? `${part[0]}: ${part[1].trim()}` : "") : (part?.trim() ?? "")))
		.filter(Boolean)
		.join("\n");
}

function keyData(publicKey: string | undefined, privateKey: string | undefined): string {
	return JSON.stringify({ publicKey: (publicKey ?? "").trim(), privateKey: (privateKey ?? "").trim() });
}

const commas = (...parts: (string | undefined)[]) =>
	parts
		.map((part) => part?.trim())
		.filter(Boolean)
		.join(", ");

/** The parts of a row every kind of item keeps. */
function itemBase(record: ImportRecord): ImportRecord {
	const { created, updated, passwordChanged, times } = record;
	return { title: record.title || record.website, folder: record.folder, favorite: record.favorite, times, created, updated, passwordChanged };
}

/** Rows that hold notes, cards or keys in files that are mostly logins. */
function refineRow(format: ImportFormat, record: ImportRecord, cell: Cell, extraFields: string[]): ImportRecord {
	if (format === "nordpass") return plainNote(nordPassRow(record, cell));
	if (format === "lastpass") return plainNote(lastPassRow(record, cell));
	if (format === "bitwarden" || format === "protonpass") return plainNote(typedRow(record, cell, format === "protonpass"));
	if (format === "roboform") return plainNote(roboFormRow(record, cell, extraFields));
	if (format === "apple") return plainNote(appleRow(record));
	if (cell("secretdata") !== undefined) return plainNote(zohoRow(record, cell));
	// Some files have both a username and an e-mail column, and fill in one of them or both.
	const email = ["email", "e-mail", "email address"].map(cell).find((value) => value?.trim());
	return plainNote(email ? { ...record, username: record.username?.trim() ? record.username : email, email } : record);
}

/** The manager a CSV file chosen as "Other" comes from, when its header gives it away, so its own items still import as cards and notes. */
function csvFormat(header: string[]): ImportFormat {
	const has = (...columns: string[]) => columns.every((column) => header.includes(column));
	if (has("rffieldsv2") || has("matchurl", "pwd")) return "roboform";
	if (has("login_uri", "type")) return "bitwarden";
	if (has("grouping", "extra")) return "lastpass";
	if (has("cardholdername", "cardnumber")) return "nordpass";
	if (has("createtime", "modifytime", "vault")) return "protonpass";
	if (has("title", "url", "otpauth")) return "apple";
	if (has("cc_number") || has("username2") || (has("title", "note", "category") && !has("password"))) return "dashlane";
	return "csv";
}

/** Zoho Vault writes "Key:value" lines into SecretData and CustomData, with the username and password among them. */
function zohoRow(record: ImportRecord, cell: Cell): ImportRecord {
	const fields: [string, string][] = [];
	for (const column of ["secretdata", "customdata"])
		for (const line of (cell(column) ?? "").split(/\r?\n/)) {
			const colon = line.indexOf(":");
			if (colon > 0 && line.slice(colon + 1).trim()) fields.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
		}
	const take = (...keys: string[]) => {
		const index = fields.findIndex(([key]) => keys.includes(key.toLowerCase()));
		return index < 0 ? undefined : fields.splice(index, 1)[0]![1];
	};
	const username = take("user name", "username", "email", "login");
	const password = take("password");
	take("secrettype");
	return {
		...record,
		website: record.website || cell("secret url"),
		username: record.username || username || "",
		password: record.password || password || "",
		fields,
	};
}

/** RoboForm puts a ' before values that start with @ or ' so spreadsheets keep them as text. */
const roboFormValue = (value: string) => value.replace(/^'(?=[@'])/, "");

/** A RoboForm field, "name,,,type,value", where the value can hold commas and may be quoted once more. */
function roboFormField(field: string): [string, string] | null {
	const match = /^([^,]*),[^,]*,[^,]*,[^,]*,([\s\S]*)$/.exec(field);
	if (!match) return null;
	const raw = match[2]!.trim();
	const value = /^"[\s\S]*"$/.test(raw) ? raw.slice(1, -1).replace(/""/g, '"') : raw;
	return [match[1]!.trim(), roboFormValue(value)];
}

const roboFormLabels: Record<string, string> = { "User ID$": "Other username", Password$: "Other password" };

function roboFormRow(record: ImportRecord, cell: Cell, extraFields: string[]): ImportRecord {
	const folder = (record.folder ?? "").replace(/\\/g, "/").replace(/^\/+/, "");
	const note = record.message ?? "";
	const blank = (value: string | undefined) => !value?.trim();

	// Items brought into RoboForm from LastPass keep their LastPass note layout, cards included.
	if (blank(record.website) && blank(record.username) && blank(record.password) && /^NoteType:/.test(note))
		return lastPassRow({ ...record, folder }, (column) => (column === "url" ? "http://sn" : column === "extra" ? note : cell(column)));

	const username = roboFormValue(record.username ?? "");
	const password = roboFormValue(record.password ?? "");
	let otp = record.otp;
	const extra: ImportField[] = [];
	for (const [name, value] of extraFields.map(roboFormField).filter((field) => field !== null)) {
		if (!value) continue;
		if (name === "TOTP KEY$") otp = value;
		else if ((name === "User ID$" && value === username) || (name === "Password$" && value === password)) continue;
		else extra.push([roboFormLabels[name] ?? (name === "-no-name-" ? "Field" : name.replace(/\$$/, "")), value]);
	}

	return {
		...record,
		website: record.website?.trim() ? record.website : cell("matchurl"),
		username,
		password,
		otp,
		folder,
		message: note.trim(),
		fields: extra,
	};
}

/** A row with a title and notes but no website, username or password is a note, however the file marks it. */
function plainNote(record: ImportRecord): ImportRecord {
	const blank = (value: string | undefined) => !value?.trim();
	if (
		record.kind ||
		record.ignored ||
		!blank(record.website) ||
		!blank(record.username) ||
		!blank(record.password) ||
		(blank(record.message) && !record.fields?.length) ||
		blank(record.title)
	)
		return record;
	return { ...itemBase(record), kind: "note", data: noteData(record.message?.trim() ?? ""), fields: record.fields };
}

function typedRow(record: ImportRecord, cell: Cell, proton: boolean): ImportRecord {
	const type = cell("type")?.trim().toLowerCase();
	if (type === "note") return { ...itemBase(record), kind: "note", data: noteData(record.message ?? "") };
	if (!proton) return record;
	if (type && type !== "login") return protonCsvItem(record, cell("type")!.trim());
	return {
		...record,
		// Proton writes every address of a login into one cell, separated by commas.
		website: record.website?.split(",")[0]?.trim(),
		username: record.username?.trim() ? record.username : (cell("email") ?? ""),
		email: cell("email") ?? "",
	};
}

/** Proton Pass CSV rows for cards, identities and other items keep their content as JSON in the note column. */
function protonCsvItem(row: ImportRecord, type: string): ImportRecord {
	let content: unknown = {};
	try {
		content = JSON.parse(row.message ?? "");
	} catch {
		content = {};
	}
	const fields = { ...record(content) };
	const note = text(fields.note) ?? (typeof content === "object" ? "" : (row.message ?? ""));
	delete fields.note;
	const item = {
		pinned: false,
		createTime: row.created,
		modifyTime: row.updated,
		data: { type, metadata: { name: row.title, note }, extraFields: [], content: fields },
	};
	return protonRecord(item, row.folder ?? "") ?? { ignored: true };
}

/** NordPass writes the custom fields of an item as a JSON list in one cell. */
function nordPassFields(cell: string | undefined): ImportField[] {
	let list: unknown;
	try {
		list = JSON.parse(cell || "[]");
	} catch {
		return [["Custom fields", cell]];
	}
	return (Array.isArray(list) ? list.map(record) : []).map((field) => [
		text(field.label) ?? text(field.name) ?? "",
		text(field.value),
		text(field.type) === "hidden" || undefined,
	]);
}

const identityNoteLabels: Record<string, keyof IdentityData> = {
	"Tax number": "taxNumber",
	"National ID": "nationalId",
	Passport: "passport",
	"Driving licence": "license",
	Company: "company",
	"Birth date": "birthdate",
};

function identityNote(raw: string | undefined): { message: string; values: Partial<IdentityData> } {
	const note = raw?.trim() ?? "";
	const [head = "", ...rest] = note.split(/\r?\n\r?\n/);
	const lines = head.split(/\r?\n/);
	const values: Partial<IdentityData> = {};
	let protectedValue = false;
	for (const line of lines) {
		const match = /^([^:]+): (.+)$/.exec(line);
		const key = match && identityNoteLabels[match[1]!];
		if (!key) return { message: note, values: {} };
		values[key] = match![2]!;
		if (key !== "company" && key !== "birthdate") protectedValue = true;
	}
	return protectedValue ? { message: rest.join("\n\n").trim(), values } : { message: note, values: {} };
}

function nordPassRow(record: ImportRecord, cell: Cell): ImportRecord {
	const type = cell("type")?.trim().toLowerCase();
	// NordPass writes each folder as a row of its own that only has a name.
	const onlyName = [record.website, record.username, record.password, record.message, record.folder, cell("cardnumber")].every((value) => !value?.trim());
	if (type === "folder" || (!type && onlyName)) return { ignored: true };
	const fields = nordPassFields(cell("custom_fields"));
	if (type === "note") return { ...itemBase(record), kind: "note", data: noteData(record.message ?? ""), fields };
	if (type === "credit_card")
		return {
			fields,
			...itemBase(record),
			kind: "card",
			message: record.message ?? "",
			data: cardData({
				cardholder: cell("cardholdername") ?? "",
				number: cell("cardnumber") ?? "",
				...readExpiry(cell("expirydate")),
				cvv: cell("cvc") ?? "",
				pin: cell("pin") ?? "",
			}),
		};
	if (type === "identity") {
		const extra = identityNote(record.message);
		return {
			...itemBase(record),
			kind: "identity",
			fields,
			message: extra.message,
			data: identityData({
				...splitName(cell("full_name") ?? ""),
				email: cell("email") ?? "",
				phone: cell("phone_number") ?? "",
				address1: cell("address1") ?? "",
				address2: cell("address2") ?? "",
				city: cell("city") ?? "",
				postalCode: cell("zipcode") ?? "",
				state: cell("state") ?? "",
				country: cell("country") ?? "",
				...extra.values,
			}),
		};
	}
	return { ...record, fields };
}

const lastPassLabels: Record<string, string[]> = {
	"Credit Card": ["Language", "Name on Card", "Type", "Number", "Security Code", "Start Date", "Expiration Date", "Notes"],
	Address: [
		"Language",
		"Title",
		"First Name",
		"Middle Name",
		"Last Name",
		"Username",
		"Gender",
		"Birthday",
		"Company",
		"Address 1",
		"Address 2",
		"Address 3",
		"City / Town",
		"County",
		"State",
		"Zip / Postal Code",
		"Country",
		"Timezone",
		"Email Address",
		"Phone",
		"Evening Phone",
		"Mobile Phone",
		"Fax",
		"Notes",
	],
	"SSH Key": ["Language", "Bit Strength", "Format", "Passphrase", "Private Key", "Public Key", "Hostname", "Date", "Notes"],
};

/** The values of a LastPass secure note. A value runs over lines until the next known label, and Notes runs to the end. */
function lastPassFields(text: string, labels: string[]): Record<string, string> {
	const fields: Record<string, string> = {};
	let current = "";
	for (const line of text.split(/\r\n|\r|\n/).slice(1)) {
		const colon = line.indexOf(":");
		const label = colon > 0 ? line.slice(0, colon) : "";
		if (current !== "Notes" && labels.includes(label)) {
			current = label;
			fields[label] = line.slice(colon + 1);
		} else if (current) fields[current] += `\n${line}`;
	}
	return fields;
}

/** LastPass writes a birthday as "June,3,1990". */
function lastPassDate(value: string | undefined): string {
	const [month = "", day = "", year = ""] = (value ?? "").split(",").map((part) => part.trim());
	const number = month ? monthNames.indexOf(month.slice(0, 3).toLowerCase()) + 1 : 0;
	return number > 0 && day && year ? `${year}-${number}-${day}` : "";
}

/** LastPass writes a phone number as text or as JSON, with the number and an extension. */
function lastPassPhone(value: string | undefined): string {
	const phone = value?.trim() ?? "";
	if (!phone.startsWith("{")) return phone;
	try {
		const parts = record(JSON.parse(phone));
		return [text(parts.num), text(parts.ext)].filter(Boolean).join(" ");
	} catch {
		return phone;
	}
}

function lastPassIdentity(fields: Record<string, string>): Pick<ImportRecord, "kind" | "message" | "data" | "fields"> {
	const extra = identityNote(fields["Notes"]);
	const phones = ["Phone", "Mobile Phone", "Evening Phone"]
		.map((label): [string, string] => [label, lastPassPhone(fields[label])])
		.filter(([, number]) => number);
	return {
		kind: "identity",
		message: extra.message,
		fields: [
			...["Title", "Username", "Gender", "County", "Timezone"].map((label): ImportField => [label, fields[label]]),
			...phones.slice(1),
			["Fax", lastPassPhone(fields["Fax"])],
		],
		data: identityData({
			...extra.values,
			firstName: fields["First Name"],
			middleName: fields["Middle Name"],
			lastName: fields["Last Name"],
			birthdate: lastPassDate(fields["Birthday"]) || extra.values.birthdate,
			company: fields["Company"] || extra.values.company,
			address1: fields["Address 1"],
			address2: commas(fields["Address 2"], fields["Address 3"]),
			city: fields["City / Town"],
			state: fields["State"],
			postalCode: fields["Zip / Postal Code"],
			country: fields["Country"],
			email: fields["Email Address"],
			phone: phones[0]?.[1],
		}),
	};
}

function lastPassRow(record: ImportRecord, cell: Cell): ImportRecord {
	if (cell("url")?.trim() !== "http://sn") return record;

	const extra = cell("extra") ?? "";
	const type = /^NoteType:(.*)$/m.exec(extra.split(/\r\n|\r|\n/, 1)[0] ?? "")?.[1]?.trim() ?? "";
	const base = itemBase({ ...record, website: undefined });
	const labels = lastPassLabels[type];
	const fields = labels ? lastPassFields(extra, labels) : {};
	// Labels Passky does not know end up in the line before them, so such an address stays a note as it is.
	if (!labels || (type === "Address" && Object.entries(fields).some(([label, value]) => label !== "Notes" && value.includes("\n"))))
		return {
			...base,
			kind: "note",
			data: noteData(
				type
					? extra
							.split(/\r\n|\r|\n/)
							.slice(1)
							.join("\n")
							.trim()
					: extra,
			),
		};

	if (type === "SSH Key")
		return {
			...base,
			kind: "ssh-key",
			username: "",
			password: fields["Passphrase"]?.trim() ?? "",
			message: lines(["Hostname", fields["Hostname"]], fields["Notes"]),
			data: keyData(fields["Public Key"], fields["Private Key"]),
		};

	if (type === "Address") return { ...base, ...lastPassIdentity(fields) };

	return {
		...base,
		kind: "card",
		message: fields["Notes"]?.trim() ?? "",
		data: cardData({
			cardholder: fields["Name on Card"] ?? "",
			number: fields["Number"] ?? "",
			...readExpiry(fields["Expiration Date"]),
			cvv: fields["Security Code"] ?? "",
			pin: "",
		}),
	};
}

/** Dashlane's secure notes and payments files, which have no password column. Logins go the usual way. */
function dashlaneRecords(header: string[], rows: string[][]): ImportRecord[] | null {
	const at = (row: string[], column: string) => (header.includes(column) ? row[header.indexOf(column)] : undefined);

	if (header.includes("cc_number"))
		return rows.map((row) => {
			const type = at(row, "type")?.trim().toLowerCase();
			if (type === "bank")
				return {
					title: at(row, "name") || at(row, "account_name"),
					kind: "note",
					data: noteData(
						lines(
							["Account holder", at(row, "account_holder")],
							["Account number", at(row, "account_number")],
							["Routing number", at(row, "routing_number")],
							["Bank", at(row, "issuing_bank")],
							["Country", at(row, "country")],
							at(row, "note"),
						),
					),
				};
			if (type !== "credit_card" && type !== "payment_card") return {};
			return {
				title: at(row, "name") || at(row, "account_name"),
				kind: "card",
				message: at(row, "note") ?? "",
				data: cardData({
					cardholder: at(row, "account_holder") || at(row, "account_name") || "",
					number: at(row, "cc_number") ?? "",
					expMonth: at(row, "expiration_month") ?? "",
					expYear: at(row, "expiration_year") ?? "",
					cvv: at(row, "code") ?? "",
					pin: "",
				}),
			};
		});

	if (header[0] === "title" && header.includes("note") && !header.includes("password"))
		return rows.map((row) => ({ title: at(row, "title"), folder: at(row, "category"), kind: "note", data: noteData(at(row, "note") ?? "") }));

	return null;
}

function isTrue(value: string | undefined): boolean {
	return ["1", "true", "yes", "x"].includes((value ?? "").trim().toLowerCase());
}

function folderName(value: string | undefined): string {
	const name = (value ?? "")
		// Characters that reverse or hide text could make one folder pass for another.
		.replace(/[\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
		.replace(/[\u0000-\u001f\u007f]/g, " ")
		.trim()
		.replace(/^Root\//i, "");

	return ignoredFolders.has(name.toLowerCase()) ? "" : name.slice(0, 64);
}

/** Turns extra values into custom fields. */
function addedFields(record: ImportRecord): CustomField[] {
	return (record.fields ?? []).flatMap(([label, raw, hidden]): CustomField[] => {
		const value = raw?.trim() ?? "";
		if (!value) return [];
		const name = label.trim().slice(0, FIELD_NAME_MAX) || "Field";
		const secret = hidden ?? soundsSecret(name);
		return [{ name, value, hidden: secret, ...(!secret && isDate(value) ? { type: "date" } : {}) }];
	});
}

/** Gives the note and fields of a login that only holds passkeys to the first of them. */
function withExtras([first, ...rest]: ImportRecord[], message: string | undefined, fields: ImportField[]): ImportRecord[] {
	return first ? [{ ...first, message, fields }, ...rest] : [];
}

function collect(records: ImportRecord[], firstRowNumber: number): ImportResult {
	const result: ImportResult = { entries: [], skipped: [] };

	records.forEach((record, index) => {
		if (record.ignored) return;
		const row = firstRowNumber + index;
		const keyItem = record.kind !== undefined && record.kind !== "login";
		const name = record.website?.trim() || record.title?.trim() || "";
		const website = keyItem ? name : normalizeWebsite(name);
		const title = cleanLoginName(record.title ?? "");
		const named = !keyItem && !!record.website?.trim() && !!title && !nameRepeatsWebsite(title, website);

		if (!website || (!keyItem && (record.username === undefined || record.password === undefined))) {
			result.skipped.push({ row, reason: "missing-fields" });
			return;
		}

		const data = named ? withLoginName(record.data ?? "", title) : (record.data ?? "");
		const login = record.email && !keyItem ? withLoginAccount(data, { username: record.username ?? "", email: record.email.slice(0, LOGIN_EMAIL_MAX) }) : null;
		const added = addedFields(record);
		const fields = emptyEntry({
			website,
			username: login?.username ?? record.username ?? "",
			password: record.password ?? "",
			message: record.message ?? "",
			folder: folderName(record.folder),
			favorite: isTrue(record.favorite),
			otp: (record.otp ?? "").trim(),
			kind: record.kind ?? "login",
			// Passky's own files already have the fields in the data.
			data: added.length > 0 ? withCustomFields(login?.data ?? data, added) : (login?.data ?? data),
		});
		const entry = { ...fields, ...(record.times ?? importedTimes(record.created, record.updated, record.passwordChanged ?? record.created)) };

		if (validateEntry(fields) !== null) result.skipped.push({ row, reason: "invalid-entry" });
		else result.entries.push(withIdentityKind(entry));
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

	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new ImportError("invalid-file");

	return parsed as Record<string, unknown>;
}

function record(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function importPasskyJson(source: string): ImportResult {
	const file = parseJson(source);

	if (file.encrypted === true) throw new ImportError("encrypted-backup");
	if (file.encrypted !== false || !Array.isArray(file.passwords)) throw new ImportError("invalid-file");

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
			kind: text(value.kind) || "login",
			data: text(value.data) ?? "",
			times: importedTimes(value.createdAt, value.updatedAt, value.passwordChangedAt),
		};
	});

	return collect(records, 1);
}

/** How Bitwarden writes an Android app among a login's addresses. */
export const ANDROID_APP = "androidapp://";

/** The value of a custom field on a Bitwarden item, such as the PIN Passky puts on cards. */
function bitwardenField(item: Record<string, unknown>, name: string): string | undefined {
	const fields = Array.isArray(item.fields) ? item.fields.map(record) : [];
	return text(fields.find((field) => text(field.name)?.toLowerCase() === name.toLowerCase())?.value);
}

const BITWARDEN_HIDDEN_FIELD = 1;

/** The custom fields of a Bitwarden item, without the first one of each name that Passky has a field for. */
function bitwardenFields(item: Record<string, unknown>, ...used: string[]): ImportField[] {
	const taken = used.map((name) => name.toLowerCase());
	return (Array.isArray(item.fields) ? item.fields.map(record) : []).flatMap((field): ImportField[] => {
		const name = text(field.name)?.trim() ?? "";
		const index = taken.indexOf(name.toLowerCase());
		if (index >= 0 && text(field.value)) {
			taken.splice(index, 1);
			return [];
		}
		return [[name, text(field.value), field.type === BITWARDEN_HIDDEN_FIELD]];
	});
}

function importBitwardenJson(source: string): ImportResult {
	const file = parseJson(source);

	if (file.encrypted === true) throw new ImportError("encrypted-backup");
	if (!Array.isArray(file.items)) throw new ImportError("invalid-file");

	const folders = new Map((Array.isArray(file.folders) ? file.folders : []).map(record).map((folder) => [text(folder.id), text(folder.name)]));
	const items = file.items.map(record);
	const extras = items.flatMap((item): ImportRecord[] => {
		const folder = folders.get(text(item.folderId)) ?? "";
		const shared = {
			title: text(item.name),
			folder,
			favorite: item.favorite === true ? "1" : "",
			times: importedTimes(item.creationDate, item.revisionDate, item.creationDate),
		};
		if (item.type === 2)
			return [
				{
					...shared,
					website: text(item.name),
					kind: "note",
					data: noteData(text(item.notes) ?? ""),
					fields: bitwardenFields(item),
				},
			];
		if (item.type === 5) {
			const key = record(item.sshKey);
			return [
				{
					...shared,
					website: text(item.name),
					username: "",
					password: bitwardenField(item, "Passphrase") ?? "",
					message: text(item.notes) ?? "",
					kind: "ssh-key",
					data: keyData(text(key.publicKey), text(key.privateKey)),
					fields: bitwardenFields(item, "Passphrase"),
				},
			];
		}
		if (item.type === 4) {
			const identity = record(item.identity);
			const value = (field: string) => text(identity[field]) ?? "";
			return [
				{
					...shared,
					website: text(item.name),
					message: text(item.notes) ?? "",
					fields: [["Title", value("title")], ["Username", value("username")], ...bitwardenFields(item, "Birth date", "Tax number")],
					kind: "identity",
					data: identityData({
						firstName: value("firstName"),
						middleName: value("middleName"),
						lastName: value("lastName"),
						company: value("company"),
						email: value("email"),
						phone: value("phone"),
						address1: value("address1"),
						address2: commas(value("address2"), value("address3")),
						city: value("city"),
						state: value("state"),
						postalCode: value("postalCode"),
						country: value("country"),
						birthdate: bitwardenField(item, "Birth date"),
						taxNumber: bitwardenField(item, "Tax number"),
						nationalId: value("ssn"),
						passport: value("passportNumber"),
						license: value("licenseNumber"),
					}),
				},
			];
		}
		if (item.type !== 3) return [];

		const card = record(item.card);
		const pin = bitwardenField(item, "PIN");
		return [
			{
				...shared,
				website: text(item.name),
				message: text(item.notes) ?? "",
				fields: bitwardenFields(item, "PIN"),
				kind: "card",
				data: cardData({
					cardholder: text(card.cardholderName) ?? "",
					number: text(card.number) ?? "",
					expMonth: text(card.expMonth) ?? "",
					expYear: text(card.expYear) ?? "",
					cvv: text(card.code) ?? "",
					pin: pin ?? "",
				}),
			},
		];
	});
	const logins = items.filter((item) => item.type === 1);
	const records = logins.flatMap((item) => {
		const login = record(item.login);
		const uris = Array.isArray(login.uris) ? login.uris : [];
		const folder = folders.get(text(item.folderId)) ?? "";
		const passkeys = (Array.isArray(login.fido2Credentials) ? login.fido2Credentials : []).map(
			(credential) =>
				bitwardenPasskey(credential, item, folder) ?? {
					kind: "passkey" as const,
				},
		);
		const hasPassword = text(login.password) !== undefined && text(login.password) !== "";
		if (passkeys.length > 0 && !hasPassword) return withExtras(passkeys, text(item.notes), bitwardenFields(item));

		const addresses = uris.map((uri) => text(record(uri).uri)?.trim() ?? "").filter(Boolean);
		const apps = addresses.filter((uri) => uri.startsWith(ANDROID_APP)).map((uri) => uri.slice(ANDROID_APP.length));

		return [
			{
				website: addresses.find((uri) => !uri.startsWith(ANDROID_APP)),
				title: text(item.name),
				data: withLoginApps("", apps),
				username: text(login.username),
				email: bitwardenField(item, "Email") || bitwardenField(item, "E-mail") || "",
				fields: bitwardenFields(item, bitwardenField(item, "Email") ? "Email" : "E-mail"),
				password: text(login.password),
				message: text(item.notes) ?? text(login.notes) ?? "",
				folder,
				favorite: item.favorite === true ? "1" : "",
				otp: text(login.totp),
				times: importedTimes(item.creationDate, item.revisionDate, text(login.passwordRevisionDate) ?? item.creationDate),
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
const ONEPASSWORD_IDENTITY = "004";
const onePasswordCategories = new Set([ONEPASSWORD_IDENTITY, ONEPASSWORD_LOGIN, ONEPASSWORD_PASSWORD, ONEPASSWORD_SSH_KEY, ONEPASSWORD_NOTE, ONEPASSWORD_CARD]);

function onePasswordFields(details: Record<string, unknown>): Record<string, unknown>[] {
	const sections = Array.isArray(details.sections) ? details.sections.map(record) : [];
	return sections.flatMap((section) => (Array.isArray(section.fields) ? section.fields.map(record) : []));
}

/** The fields of a 1Password item that Passky has no field for. */
function onePasswordExtras(fields: Record<string, unknown>[]): ImportField[] {
	return fields.map((field): ImportField => {
		const value = record(field.value);
		const name = text(field.title)?.trim() || text(field.id) || "";
		const hidden = text(value.concealed) ?? text(value.totp);
		if (hidden !== undefined) return [name, hidden, true];
		if (typeof value.date === "number") return [name, new Date(value.date * 1000).toISOString().slice(0, 10), false];
		if (typeof value.monthYear === "number") return [name, String(value.monthYear).replace(/^(\d{4})(\d{2})$/, "$1-$2"), false];
		const address = record(value.address);
		const place = commas(text(address.street), text(address.zip), text(address.city), text(address.state), text(address.country)?.toUpperCase());
		const shown = text(record(value.email).email_address) ?? (place || Object.values(value).find((part) => typeof part === "string"));
		return [name, text(shown), undefined];
	});
}

function onePasswordRecord(item: Record<string, unknown>, folder: string): ImportRecord {
	const overview = record(item.overview);
	const details = record(item.details);
	const category = text(item.categoryUuid);
	const fields = onePasswordFields(details);
	const urls = Array.isArray(overview.urls) ? overview.urls.map(record) : [];
	const history = (Array.isArray(details.passwordHistory) ? details.passwordHistory.map(record) : [])
		.map((entry) => entry.time)
		.filter((time): time is number => typeof time === "number");
	const tags = Array.isArray(overview.tags) ? overview.tags.filter((tag): tag is string => typeof tag === "string") : [];
	const base = {
		title: text(overview.title),
		message: text(details.notesPlain) ?? "",
		folder: tags[0] ?? folder,
		favorite: typeof item.favIndex === "number" && item.favIndex > 0 ? "1" : "",
		times: importedTimes(item.createdAt, item.updatedAt, history.length > 0 ? Math.max(...history) : item.createdAt),
	};

	if (category === ONEPASSWORD_NOTE)
		return {
			...base,
			website: base.title,
			message: "",
			kind: "note",
			fields: onePasswordExtras(fields),
			data: noteData(text(details.notesPlain) ?? ""),
		};

	if (category === ONEPASSWORD_CARD) {
		const field = (id: string) => record(fields.find((candidate) => candidate.id === id)?.value);
		const expiry = String(field("expiry").monthYear ?? "");
		const own = ["cardholder", "ccnum", "cvv", "expiry", "pin", "type"];
		return {
			...base,
			fields: onePasswordExtras(fields.filter((item) => !own.includes(text(item.id) ?? ""))),
			website: base.title,
			kind: "card",
			data: cardData({
				cardholder: text(field("cardholder").string) ?? "",
				number: text(field("ccnum").creditCardNumber) ?? text(field("ccnum").string) ?? "",
				expMonth: expiry.length === 6 ? expiry.slice(4) : "",
				expYear: expiry.length === 6 ? expiry.slice(0, 4) : "",
				cvv: text(field("cvv").concealed) ?? "",
				pin: text(field("pin").concealed) ?? "",
			}),
		};
	}

	if (category === ONEPASSWORD_IDENTITY) {
		const used = new Set<unknown>();
		const field = (id: string) => {
			const found = fields.find((candidate) => candidate.id === id);
			used.add(found);
			return record(found?.value);
		};
		const string = (id: string) => text(field(id).string) ?? "";
		const address = record(field("address").address);
		const born = field("birthdate").date;
		const phones = ["defphone", "cellphone", "homephone", "busphone"].map((id) => text(field(id).phone) ?? "").filter(Boolean);
		const email = field("email").email;
		const identity = identityData({
			firstName: string("firstname"),
			middleName: string("initial"),
			lastName: string("lastname"),
			company: string("company"),
			birthdate: typeof born === "number" ? new Date(born * 1000).toISOString() : "",
			email: text(email) ?? text(record(email).email_address) ?? "",
			phone: phones[0],
			address1: text(address.street),
			city: text(address.city),
			state: text(address.state),
			postalCode: text(address.zip),
			country: text(address.country),
		});
		return {
			...base,
			website: base.title,
			kind: "identity",
			fields: [
				...[...new Set(phones.slice(1))].map((phone): ImportField => ["Phone", phone]),
				...onePasswordExtras(fields.filter((candidate) => !used.has(candidate))),
			],
			data: identity,
		};
	}

	if (category === ONEPASSWORD_SSH_KEY) {
		const key = fields.map((field) => record(record(field.value).sshKey)).find((value) => text(value.privateKey));
		if (!key) return { kind: "ssh-key" };
		return {
			...base,
			website: base.title,
			username: "",
			password: "",
			kind: "ssh-key",
			fields: onePasswordExtras(fields.filter((field) => !record(field.value).sshKey)),
			data: JSON.stringify({
				publicKey: text(record(key.metadata).publicKey) ?? "",
				privateKey: text(key.privateKey) ?? "",
			}),
		};
	}

	const loginFields = Array.isArray(details.loginFields) ? details.loginFields.map(record) : [];
	const designated = (designation: string) => text(loginFields.find((field) => field.designation === designation)?.value);
	const code = fields.find((field) => text(record(field.value).totp));
	const totp = text(record(code?.value).totp);

	return {
		...base,
		website: text(overview.url) ?? text(urls[0]?.url),
		username: designated("username") ?? (category === ONEPASSWORD_PASSWORD ? "" : undefined),
		password: designated("password") ?? text(details.password),
		otp: totp,
		fields: onePasswordExtras(fields.filter((field) => field !== code)),
	};
}

function importOnePux(source: string): ImportResult {
	const file = parseJson(source);
	if (!Array.isArray(file.accounts)) throw new ImportError("invalid-file");

	const vaults = file.accounts.map(record).flatMap((account) => (Array.isArray(account.vaults) ? account.vaults.map(record) : []));
	const records = vaults.flatMap((vault) => {
		const folder = vaults.length > 1 ? (text(record(vault.attrs).name) ?? "") : "";
		const items = Array.isArray(vault.items) ? vault.items.map(record) : [];
		return items
			.filter((item) => item.state !== "deleted" && item.trashed !== true)
			.map((item) => (onePasswordCategories.has(text(item.categoryUuid) ?? "") ? onePasswordRecord(item, folder) : {}));
	});

	return collect(records, 1);
}

const PROTON_TRASHED = 2;

/** Labels for the values Proton Pass keeps on items Passky has no type for, such as Wi-Fi. */
function protonLabel(key: string): string {
	// "cardholderName" reads "Cardholder name", while "SSID" stays as written.
	const words = key.replace(/([a-z])([A-Z])/g, (_, end: string, start: string) => `${end} ${start.toLowerCase()}`);
	return words.charAt(0).toUpperCase() + words.slice(1);
}

function protonFields(value: unknown): ImportField[] {
	return (Array.isArray(value) ? value.map(record) : []).map((field) => {
		const data = record(field.data);
		return [
			text(field.fieldName) ?? "",
			text(data.content) ?? text(data.totpUri) ?? (normalizeDate(text(data.timestamp) ?? "") || text(data.timestamp)),
			field.type === "hidden" || field.type === "totp",
		];
	});
}

/** Custom sections, and the extra fields Proton keeps in lists such as an identity's extraPersonalDetails. */
function protonSections(content: Record<string, unknown>): ImportField[] {
	return Object.entries(content).flatMap(([key, value]) => {
		if (!Array.isArray(value)) return [];
		if (key === "sections" || key === "extraSections") return value.map(record).flatMap((section) => protonFields(section.sectionFields));
		return protonFields(value);
	});
}

/** The fields of a Proton Pass identity that Passky has as well. The others become custom fields. */
const protonIdentityFields: Partial<Record<keyof IdentityData, string>> = {
	email: "email",
	phone: "phoneNumber",
	address1: "streetAddress",
	address2: "floor",
	city: "city",
	state: "stateOrProvince",
	postalCode: "zipOrPostalCode",
	country: "countryOrRegion",
	nationalId: "socialSecurityNumber",
	passport: "passportNumber",
	license: "licenseNumber",
};

function protonIdentity(content: Record<string, unknown>, extra: ImportField[], note: string): Pick<ImportRecord, "kind" | "message" | "data" | "fields"> {
	const value = (field: string) => text(content[field])?.trim() ?? "";
	const parts = { firstName: value("firstName"), middleName: value("middleName"), lastName: value("lastName") };
	const company = value("organization") || value("company");
	const birthdate = normalizeDate(value("birthdate"));
	const used = new Set(["firstName", "middleName", "lastName", ...Object.values(protonIdentityFields)]);
	const name = Object.values(parts).filter(Boolean).join(" ");
	if (!name || value("fullName") === name) used.add("fullName");
	if (birthdate) used.add("birthdate");
	if (value("organization") === company) used.add("organization");
	if (value("company") === company) used.add("company");
	const others = Object.keys(content)
		.filter((key) => !used.has(key))
		.map((key): [string, string] => [protonLabel(key), value(key)]);
	return {
		kind: "identity",
		message: note,
		fields: [...others, ...protonSections(content), ...extra],
		data: identityData({
			...(name ? parts : splitName(value("fullName"))),
			...Object.fromEntries(Object.entries(protonIdentityFields).map(([field, key]) => [field, value(key)])),
			company,
			birthdate,
		}),
	};
}

function protonRecord(item: Record<string, unknown>, folder: string): ImportRecord | null {
	const data = record(item.data);
	const metadata = record(data.metadata);
	const content = record(data.content);
	const extra = protonFields(data.extraFields);
	const note = text(metadata.note) ?? "";
	const base = {
		title: text(metadata.name),
		folder,
		favorite: item.pinned === true ? "1" : "",
		times: importedTimes(item.createTime, item.modifyTime, item.createTime),
	};

	switch (text(data.type)) {
		case "alias":
			return null;
		case "login": {
			const code = text(content.totpUri) ? undefined : extra.find(([, value]) => value?.startsWith("otpauth://"));
			const urls = Array.isArray(content.urls) ? content.urls.filter((url): url is string => typeof url === "string" && url.trim() !== "") : [];
			return {
				...base,
				website: urls[0],
				// Exports before Proton Pass 1.18 have a single username field.
				username: text(content.itemUsername) || text(content.itemEmail) || text(content.username) || "",
				email: text(content.itemEmail) ?? "",
				password: text(content.password) ?? "",
				otp: text(content.totpUri) || code?.[1] || "",
				message: note,
				fields: extra.filter((field) => field !== code),
			};
		}
		case "note":
			return { ...base, kind: "note", data: noteData(note), fields: extra };
		case "creditCard":
			return {
				...base,
				kind: "card",
				message: note,
				fields: extra,
				data: cardData({
					cardholder: text(content.cardholderName) ?? "",
					number: text(content.number) ?? "",
					...readExpiry(text(content.expirationDate)),
					cvv: text(content.verificationNumber) ?? "",
					pin: text(content.pin) ?? "",
				}),
			};
		case "identity":
			return { ...base, ...protonIdentity(content, extra, note) };
		case "sshKey":
			return {
				...base,
				kind: "ssh-key",
				username: "",
				password: "",
				message: note,
				fields: [...extra, ...protonSections(content)],
				data: keyData(text(content.publicKey), text(content.privateKey)),
			};
		default: {
			const values = Object.entries(content)
				.filter(([, value]) => typeof value === "string" || typeof value === "number")
				.map(([key, value]): [string, string] => [protonLabel(key), String(value)]);
			return { ...base, kind: "note", data: noteData(note), fields: [...values, ...protonSections(content), ...extra] };
		}
	}
}

function importProtonPassJson(source: string): ImportResult {
	const file = parseJson(source);
	if (file.encrypted === true) throw new ImportError("encrypted-export");
	if (!file.vaults || typeof file.vaults !== "object") throw new ImportError("invalid-file");

	const vaults = Object.values(record(file.vaults)).map(record);
	const records = vaults.flatMap((vault) => {
		const folder = vaults.length > 1 ? (text(vault.name) ?? "") : "";
		const items = Array.isArray(vault.items) ? vault.items.map(record) : [];
		return items.filter((item) => item.state !== PROTON_TRASHED).flatMap((item) => protonRecord(item, folder) ?? []);
	});

	return collect(records, 1);
}

/** Keeper's custom fields, named like "$text:SSID" or "$accountNumber::1", without those that Passky has a field for. */
function keeperFields(custom: Record<string, unknown>, ...used: string[]): ImportField[] {
	const show = (value: unknown): string =>
		typeof value === "string" || typeof value === "number"
			? String(value)
			: Array.isArray(value)
				? value.map(show).filter(Boolean).join(", ")
				: value && typeof value === "object"
					? Object.entries(value)
							.map(([key, part]) => (show(part) ? `${key}: ${show(part)}` : ""))
							.filter(Boolean)
							.join(", ")
					: "";
	return Object.entries(custom)
		.filter(([key]) => !key.startsWith("$passkey") && !key.startsWith("$oneTimeCode") && !used.includes(key.replace(/:+\d+$/, "")))
		.map(([key, value]): ImportField => {
			const name = key.replace(/:+\d+$/, "");
			const label = name.includes(":") ? name.slice(name.indexOf(":") + 1) : name.replace(/^\$/, "");
			// Keeper writes dates as milliseconds, often at midnight where the person lives, so the nearest day in UTC is the right one.
			const day = /^\$(date|birthDate|expirationDate)\b/.test(name) && typeof value === "number" ? new Date(value + 43_200_000) : null;
			if (day && !Number.isNaN(day.getTime())) return [protonLabel(label), day.toISOString().slice(0, 10)];
			return [protonLabel(label), show(value), /^\$(password|secret|pinCode|securityQuestion)\b/.test(name) || undefined];
		});
}

// PKCS#8 for a P-256 key with its public key: the same bytes WebCrypto exports, around the private scalar and the point.
const P256_PKCS8_START = Uint8Array.from([
	0x30, 0x81, 0x87, 0x02, 0x01, 0x00, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01,
	0x07, 0x04, 0x6d, 0x30, 0x6b, 0x02, 0x01, 0x01, 0x04, 0x20,
]);
const P256_PKCS8_POINT = Uint8Array.from([0xa1, 0x44, 0x03, 0x42, 0x00, 0x04]);

/** A P-256 private key given as a JWK, in the PKCS#8 form Passky keeps passkeys in, or null when it is not one. */
function p256Pkcs8(jwk: Record<string, unknown>): string | null {
	if (jwk.kty !== "EC" || jwk.crv !== "P-256") return null;
	try {
		const [d, x, y] = [jwk.d, jwk.x, jwk.y].map((part) => fromBase64Url(text(part) ?? ""));
		if (d!.length !== 32 || x!.length !== 32 || y!.length !== 32) return null;
		return toBase64Url(Uint8Array.from([...P256_PKCS8_START, ...d!, ...P256_PKCS8_POINT, ...x!, ...y!]));
	} catch {
		return null;
	}
}

/** A passkey saved in Keeper, or an incomplete record that is reported as skipped. */
function keeperPasskey(value: unknown, base: ImportRecord): ImportRecord {
	const passkey = record(value);
	const rpId = text(passkey.relyingParty)?.trim().toLowerCase();
	const privateKey = p256Pkcs8(record(passkey.privateKey));
	const credentialId = base64Url(text(passkey.credentialId) ?? "");
	const userHandle = base64Url(text(passkey.userId) ?? "");
	if (!rpId || !privateKey || !credentialId || !userHandle) return { kind: "passkey" };

	const userName = text(passkey.username) ?? "";
	const created = importedTime(passkey.createdDate as number) ?? new Date().toISOString();
	const stored: StoredPasskey = { rpId, credentialId, userHandle, userName, userDisplayName: userName, privateKey, algorithm: -7, created };
	return {
		website: rpId,
		username: userName,
		password: "",
		folder: base.folder,
		kind: "passkey",
		data: JSON.stringify(stored),
		times: importedTimes(created, base.times?.updatedAt, created),
	};
}

function importKeeperJson(source: string): ImportResult {
	const file = parseJson(source);
	if (!Array.isArray(file.records)) throw new ImportError("invalid-file");

	const keeperRecord = (item: Record<string, unknown>): ImportRecord => {
		const custom = record(item.custom_fields);
		// Keeper numbers repeated fields, as in "$paymentCard::1".
		const field = (name: string) => custom[Object.keys(custom).find((key) => key.replace(/:+\d+$/, "") === name) ?? ""];
		const place = record(Array.isArray(item.folders) ? item.folders[0] : undefined);
		const base = {
			title: text(item.title),
			folder: text(place.folder) ?? text(place.shared_folder) ?? "",
			message: text(item.notes) ?? "",
			times: importedTimes(undefined, item.last_modified, undefined),
		};
		const type = text(item.$type);

		if (type === "bankCard") {
			const card = record(field("$paymentCard"));
			return {
				...base,
				kind: "card",
				fields: keeperFields(custom, "$paymentCard", "$text:cardholderName", "$pinCode"),
				data: cardData({
					cardholder: text(field("$text:cardholderName")) ?? "",
					number: text(card.cardNumber) ?? "",
					...readExpiry(text(card.cardExpirationDate)),
					cvv: text(card.cardSecurityCode) ?? "",
					pin: text(field("$pinCode")) ?? "",
				}),
			};
		}
		if (type === "sshKeys") {
			const pair = record(field("$keyPair"));
			return {
				...base,
				kind: "ssh-key",
				username: "",
				password: text(item.password) ?? "",
				fields: keeperFields(custom, "$keyPair"),
				data: keyData(text(pair.publicKey), text(pair.privateKey)),
			};
		}
		if (type === "encryptedNotes" || (!text(item.password) && !text(item.login)))
			return { ...base, message: "", kind: "note", data: noteData(base.message), fields: keeperFields(custom) };
		// Passports, Wi-Fi, memberships and Keeper's other types without a username and password have no item of their own in Passky.
		if (type && type !== "login" && !(text(item.login) && text(item.password)))
			return {
				...base,
				message: "",
				kind: "note",
				data: noteData(base.message),
				fields: [["Login", text(item.login)], ["Password", text(item.password)], ["Website", text(item.login_url)], ...keeperFields(custom)],
			};

		return {
			...base,
			website: text(item.login_url),
			username: text(item.login) ?? "",
			password: text(item.password) ?? "",
			otp: text(field("$oneTimeCode")) ?? "",
			fields: keeperFields(custom),
		};
	};

	const records = file.records.map(record).flatMap((item): ImportRecord[] => {
		const custom = record(item.custom_fields);
		const place = record(Array.isArray(item.folders) ? item.folders[0] : undefined);
		const base = { folder: text(place.folder) ?? text(place.shared_folder) ?? "", times: importedTimes(undefined, item.last_modified, undefined) };
		const passkeys = Object.entries(custom)
			.filter(([key]) => key.startsWith("$passkey"))
			.map(([, value]) => keeperPasskey(value, base));
		// A login that only holds a passkey becomes the passkey, as with Bitwarden.
		return passkeys.length > 0 && !text(item.password) ? withExtras(passkeys, text(item.notes), keeperFields(custom)) : [keeperRecord(item), ...passkeys];
	});

	return collect(records, 1);
}

/** Apple names each login "site (username)" by itself, which only repeats what the login already shows. */
function appleRow(record: ImportRecord): ImportRecord {
	const title = record.title?.trim() ?? "";
	const suffix = ` (${(record.username ?? "").trim()})`;
	const website = normalizeWebsite(record.website ?? "");
	if (!website || !title.endsWith(suffix)) return record;
	const site = title.slice(0, -suffix.length).trim();
	const host = website.split(/[/:]/)[0]!.toLowerCase();
	return site.toLowerCase() === host || nameRepeatsWebsite(site, website) ? { ...record, title: "" } : record;
}

interface LabelledField {
	type: string;
	label: string;
	value: string;
	changed?: unknown;
	hidden?: boolean;
}

/** Takes the first field of one of these types out of the list. */
function takeField(fields: LabelledField[], ...types: string[]): LabelledField | undefined {
	const index = fields.findIndex((field) => types.includes(field.type));
	return index < 0 ? undefined : fields.splice(index, 1)[0];
}

const enpassHidden = new Set(["password", "pin", "totp", "ccPin", "ccCvc", "ccTxnpassword"]);
const enpassFields = (fields: LabelledField[]) =>
	fields.map((field): ImportField => [field.label, field.value, field.hidden || enpassHidden.has(field.type) || undefined]);

const ENPASS_ANDROID = /^android(?:app)?:\/\/(?:[\w+/-]*==@)?/;

/** An Enpass item, from its JSON export or rebuilt from a row of its CSV export. */
function enpassRecord(item: Record<string, unknown>, folder: string, fields: LabelledField[]): ImportRecord {
	const template = text(item.template_type) ?? "";
	const note = text(item.note)?.trim() ?? "";
	const title = text(item.title)?.trim();
	const base = { title, folder, favorite: Number(item.favorite) > 0 ? "1" : "", times: importedTimes(item.createdAt, item.updated_at, item.createdAt) };

	if (template.startsWith("creditcard.")) {
		const card = {
			cardholder: takeField(fields, "ccName")?.value ?? "",
			number: takeField(fields, "ccNumber")?.value ?? "",
			cvv: takeField(fields, "ccCvc")?.value ?? "",
			pin: takeField(fields, "ccPin")?.value ?? "",
			...readExpiry(takeField(fields, "ccExpiry")?.value),
		};
		takeField(fields, "ccType");
		return { ...base, website: title, kind: "card", message: note, fields: enpassFields(fields), data: cardData(card) };
	}

	const credentials = fields.some((field) => field.type === "password") && fields.some((field) => field.type === "username" || field.type === "email");
	if (template.startsWith("login.") || template.startsWith("password.") || (!template.startsWith("identity.") && credentials)) {
		const url = takeField(fields, "url");
		const username = takeField(fields, "username") ?? takeField(fields, "email");
		const email = takeField(fields, "email");
		const password = takeField(fields, "password");
		const otp = takeField(fields, "totp");
		const apps: string[] = [];
		for (let app = takeField(fields, ".Android#"); app; app = takeField(fields, ".Android#")) apps.push(app.value.replace(ENPASS_ANDROID, ""));
		return {
			...base,
			times: importedTimes(item.createdAt, item.updated_at, password?.changed ?? item.createdAt),
			website: url?.value,
			username: username?.value ?? "",
			email: email?.value,
			password: password?.value ?? "",
			otp: otp?.value,
			data: withLoginApps("", apps),
			// Enpass often holds the same address as both username and e-mail.
			message: note,
			fields: enpassFields(fields.filter((field) => field.type !== "email" || field.value !== username?.value)),
		};
	}

	return { ...base, website: title, kind: "note", data: noteData(note), fields: enpassFields(fields) };
}

function importEnpassJson(source: string): ImportResult {
	const file = parseJson(source);
	if (!Array.isArray(file.items)) throw new ImportError("invalid-file");

	const folders = new Map((Array.isArray(file.folders) ? file.folders : []).map(record).map((folder) => [text(folder.uuid) ?? "", folder]));
	const folderPath = (uuid: unknown, depth = 0): string => {
		const folder = folders.get(text(uuid) ?? "");
		if (!folder || depth > 16) return "";
		const parent = folderPath(folder.parent_uuid, depth + 1);
		const name = text(folder.title)?.trim() ?? "";
		return parent && name ? `${parent}/${name}` : name || parent;
	};

	const records = file.items
		.map(record)
		.filter((item) => !item.trashed)
		.map((item) => {
			const fields = (Array.isArray(item.fields) ? item.fields : [])
				.map(record)
				.filter((field) => !field.deleted && field.type !== "section")
				.map((field) => ({
					type: text(field.type) ?? "",
					label: text(field.label)?.trim() ?? "",
					value: text(field.value)?.trim() ?? "",
					changed: field.value_updated_at,
					hidden: Number(field.sensitive) > 0,
				}))
				.filter((field) => field.value);
			return enpassRecord(item, folderPath(Array.isArray(item.folders) ? item.folders[0] : undefined), fields);
		});

	return collect(records, 1);
}

const enpassCsvTypes: Record<string, string> = {
	username: "username",
	email: "email",
	"e-mail": "email",
	password: "password",
	url: "url",
	website: "url",
	totp: "totp",
	"one-time code": "totp",
	cardholder: "ccName",
	number: "ccNumber",
	cvc: "ccCvc",
	pin: "ccPin",
	"expiry date": "ccExpiry",
	type: "ccType",
};

/** Enpass CSV rows have no header: a title, then label and value pairs, then the note when the row has an even length. */
function importEnpassCsv(source: string): ImportResult {
	let rows: string[][];
	try {
		rows = parseCsv(source);
	} catch {
		throw new ImportError("invalid-file");
	}
	if (rows.length === 0) throw new ImportError("invalid-file");

	const records = rows.map((row, index): ImportRecord => {
		if (row.length < 2 || (index === 0 && row[0]?.trim().toLowerCase() === "title")) return { ignored: true };
		const end = row.length % 2 === 0 ? row.length - 1 : row.length;
		const fields: LabelledField[] = [];
		for (let at = 1; at + 1 < end; at += 2) {
			const label = row[at]!.replace(/^\*/, "").trim();
			fields.push({ type: enpassCsvTypes[label.toLowerCase()] ?? "", label, value: row[at + 1]!.trim() });
		}
		const types = new Set(fields.map((field) => field.type));
		const template =
			types.has("ccName") && types.has("ccNumber") && types.has("ccExpiry")
				? "creditcard.default"
				: ["username", "email", "password", "url"].some((type) => types.has(type))
					? "login.default"
					: "note.default";
		const item = { title: row[0], note: row.length % 2 === 0 ? row.at(-1) : "", template_type: template };
		return enpassRecord(
			item,
			"",
			fields.filter((field) => field.value),
		);
	});

	return collect(records, 1);
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function toBase32(bytes: Uint8Array): string {
	let bits = 0;
	let value = 0;
	let output = "";
	for (const byte of bytes) {
		value = (value << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			output += BASE32[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	if (bits > 0) output += BASE32[(value << (5 - bits)) & 31];
	return output;
}

function otpUri(secret: string, period = "30", digits = "6", algorithm = "SHA1"): string {
	const query = new URLSearchParams({ secret: secret.replace(/\s/g, "").toUpperCase(), period, digits, algorithm });
	return `otpauth://totp/?${query}`;
}

/** The one-time code of a KeePass entry, which KeePassXC, KeePass itself and older plugins each store their own way. */
function keePassOtp(take: (key: string) => string | undefined): string | undefined {
	const otp = take("otp")?.trim();
	const native = {
		base32: take("TimeOtp-Secret-Base32")?.trim(),
		hex: take("TimeOtp-Secret-Hex")?.trim(),
		base64: take("TimeOtp-Secret-Base64")?.trim(),
		utf8: take("TimeOtp-Secret"),
		digits: take("TimeOtp-Length")?.trim() || undefined,
		period: take("TimeOtp-Period")?.trim() || undefined,
		algorithm: take("TimeOtp-Algorithm")
			?.trim()
			.replace(/^HMAC-/i, "")
			.replace("-", ""),
	};
	const seed = take("TOTP Seed")?.trim();
	const settings = take("TOTP Settings")?.trim();

	if (otp?.startsWith("key=")) {
		const query = new URLSearchParams(otp);
		return otpUri(query.get("key") ?? "", query.get("step") ?? undefined, query.get("size") ?? undefined);
	}
	if (otp) return otp;

	let secret = native.base32;
	try {
		if (!secret && native.hex) secret = toBase32(Uint8Array.from(native.hex.replace(/\s/g, "").match(/../g) ?? [], (pair) => parseInt(pair, 16)));
		if (!secret && native.base64) secret = toBase32(Uint8Array.from(atob(native.base64), (char) => char.charCodeAt(0)));
	} catch {
		secret = undefined;
	}
	if (!secret && native.utf8) secret = toBase32(new TextEncoder().encode(native.utf8));
	if (secret) return otpUri(secret, native.period, native.digits, native.algorithm || undefined);

	if (seed) {
		const [period, digits] = (settings ?? "").split(";");
		return settings && /^\d+$/.test(period ?? "") && /^\d+$/.test(digits ?? "") ? otpUri(seed, period, digits) : seed;
	}
	return undefined;
}

function keePassRecord(entry: XmlElement, folder: string): ImportRecord {
	const strings = new Map(elements(entry, "String").map((field) => [textOf(element(field, "Key")), textOf(element(field, "Value"))]));
	const hidden = new Set(
		elements(entry, "String")
			.filter((field) => element(field, "Value")?.attributes.ProtectInMemory?.toLowerCase() === "true")
			.map((field) => textOf(element(field, "Key"))),
	);
	const take = (key: string) => {
		const value = strings.get(key);
		strings.delete(key);
		return value;
	};
	const times = element(entry, "Times");
	const title = take("Title");
	const username = take("UserName");
	const password = take("Password");
	const website = take("URL");
	const notes = take("Notes");
	const otp = keePassOtp(take);
	const extra = [...strings].filter(([, value]) => value.trim()).map(([key, value]): ImportField => [key, value, hidden.has(key) || undefined]);

	return plainNote({
		title,
		website,
		username: username ?? "",
		password: password ?? "",
		otp,
		folder,
		message: notes?.trim() ?? "",
		fields: extra,
		created: textOf(element(times, "CreationTime")),
		updated: textOf(element(times, "LastModificationTime")),
	});
}

function importKeePassXml(source: string): ImportResult {
	let file: XmlElement;
	try {
		file = parseXml(source);
	} catch {
		throw new ImportError("invalid-file");
	}
	const groups = elements(element(file, "Root"), "Group");
	if (file.name !== "KeePassFile" || groups.length === 0) throw new ImportError("invalid-file");

	const recycleBin = textOf(element(element(file, "Meta"), "RecycleBinUUID")).trim();
	const records: ImportRecord[] = [];
	const walk = (group: XmlElement, path: string[]) => {
		if (recycleBin && textOf(element(group, "UUID")).trim() === recycleBin) return;
		for (const entry of elements(group, "Entry")) records.push(keePassRecord(entry, path.join("/")));
		for (const child of elements(group, "Group")) walk(child, [...path, textOf(element(child, "Name")).trim()].filter(Boolean));
	};
	// The one group at the top is the database itself, so its name is not a folder.
	for (const group of groups) walk(group, groups.length === 1 ? [] : [textOf(element(group, "Name")).trim()]);

	return collect(records, 1);
}

const kasperskyKeys = new Set(["Website name", "Website URL", "Login name", "Login", "Password", "Comment", "Application", "Account name", "Name", "Text"]);

/** Kaspersky's text export: items separated by ---, each a list of "Key: value" lines, where Comment and Text run to the end. */
function importKasperskyText(source: string): ImportResult {
	const records = source
		.replace(/\r\n?/g, "\n")
		.split(/^---[ \t]*$/m)
		.map((block): ImportRecord => {
			const item = new Map<string, string>();
			let open = "";
			for (const line of block.split("\n")) {
				if (open) {
					item.set(open, `${item.get(open)}\n${line}`);
					continue;
				}
				const colon = line.indexOf(":");
				const key = colon > 0 ? line.slice(0, colon) : "";
				if (!kasperskyKeys.has(key)) continue;
				item.set(key, line.slice(colon + 1).replace(/^ /, ""));
				if (key === "Comment" || key === "Text") open = key;
			}
			if (item.has("Text")) return { title: item.get("Name")?.trim() || "Note", kind: "note", data: noteData(item.get("Text")!.trim()) };
			if (!item.has("Login")) return { ignored: true };
			const site = item.get("Website name")?.trim() || item.get("Application")?.trim() || item.get("Account name")?.trim() || "";
			const account = item.get("Login name")?.trim() ?? "";
			return {
				title: [site, account].filter(Boolean).join(": "),
				// Applications have no address, so their name stands in for one.
				website: item.get("Website URL")?.trim() || item.get("Application")?.trim() || undefined,
				username: item.get("Login")?.trim() ?? "",
				password: item.get("Password") ?? "",
				message: item.get("Comment")?.trim() ?? "",
			};
		});

	if (records.every((item) => item.ignored)) throw new ImportError("invalid-file");
	return collect(records, 1);
}

async function zipText(bytes: Uint8Array<ArrayBuffer>, wanted: string | ((name: string) => boolean)): Promise<string | null> {
	try {
		const data = await readZipEntry(bytes, wanted);
		return data ? new TextDecoder().decode(data) : null;
	} catch {
		throw new ImportError("invalid-file");
	}
}

const fileName = (name: string) => name.split("/").pop()!.toLowerCase();

export async function importFile(format: ImportFormat, file: Blob): Promise<ImportResult> {
	const bytes = new Uint8Array(await file.arrayBuffer());
	if (!isZip(bytes)) return importEntries(format, new TextDecoder().decode(bytes));

	if (format === "onepassword") {
		const data = await zipText(bytes, "export.data");
		if (data === null) throw new ImportError("invalid-file");
		return importOnePux(data);
	}

	if (format === "protonpass") {
		// Proton keeps its export in "Proton Pass/data.json". Attachments can be JSON files too, so those only count when there is no data.json.
		const data = (await zipText(bytes, (name) => fileName(name) === "data.json")) ?? (await zipText(bytes, (name) => name.toLowerCase().endsWith(".json")));
		if (data !== null) return importProtonPassJson(data);
		if ((await zipText(bytes, (name) => name.toLowerCase().endsWith(".pgp"))) !== null) throw new ImportError("encrypted-export");
		throw new ImportError("invalid-file");
	}

	if (format === "dashlane") {
		const results: ImportResult[] = [];
		for (const name of ["credentials.csv", "securenotes.csv", "payments.csv"]) {
			const data = await zipText(bytes, (path) => fileName(path) === name);
			if (data !== null && data.trim()) results.push(importCsv("dashlane", data));
		}
		if (results.length === 0) throw new ImportError("invalid-file");
		return { entries: results.flatMap((result) => result.entries), skipped: results.flatMap((result) => result.skipped) };
	}

	throw new ImportError("invalid-file");
}

export function readBackupFile(source: string): EncryptedEntry[] {
	const file = parseJson(source);
	if (file.encrypted !== true || !Array.isArray(file.passwords)) throw new ImportError("invalid-file");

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

		return entry.website !== undefined && entry.username !== undefined && entry.password !== undefined ? [entry as EncryptedEntry & EntryTimes] : [];
	});
}
