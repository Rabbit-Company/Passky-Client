import type { EncryptedEntry, Entry, EntryTimes } from "@rabbit-company/passky-api";

import type { StoredPasskey } from "./passkey.ts";

import { cardBrand, readCard, readNote } from "./cards.ts";
import { toCsv } from "./csv.ts";
import { ANDROID_APP } from "./importers.ts";
import { readKeyData } from "./items.ts";
import { loginApps } from "./login-apps.ts";
import { entryTitle } from "./login-name.ts";
import { isSsoEntry, ssoProvider } from "./sso.ts";
import { websiteUrl } from "./website.ts";

export const exportFormats = ["passky", "passky-backup", "bitwarden", "protonpass", "lastpass", "keepassxc", "nordpass", "keeper", "dashlane"] as const;

export type ExportFormat = (typeof exportFormats)[number];

export interface ExportFile {
	name: string;
	type: "application/json" | "text/csv" | "text/plain" | "application/pgp-keys";
	content: string;
}

/** A row for each item the format can hold. Logins always fit, other kinds only where the format has room for them. */
type CsvLayout = { header: string[]; row: (entry: Entry & EntryTimes) => string[] | null };

const flag = (entry: Entry) => (entry.favorite ? "1" : "0");
const logins = (row: (entry: Entry & EntryTimes) => string[]) => (entry: Entry & EntryTimes) => (entry.kind === "login" ? row(entry) : null);
const paragraphs = (...parts: string[]) => parts.filter((part) => part.trim()).join("\n\n");

const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The text of a LastPass secure note: a Credit Card or SSH Key note, or a plain one. */
function lastPassNote(entry: Entry): string | null {
	if (entry.kind === "note" && !isSsoEntry(entry)) return paragraphs(readNote(entry.data), entry.message);
	if (entry.kind === "card") {
		const card = readCard(entry.data);
		const month = months[Number(card.expMonth) - 1];
		return [
			"NoteType:Credit Card",
			"Language:en-US",
			`Name on Card:${card.cardholder}`,
			"Type:",
			`Number:${card.number}`,
			`Security Code:${card.cvv}`,
			"Start Date:,",
			`Expiration Date:${month && card.expYear ? `${month},${card.expYear}` : ","}`,
			`Notes:${paragraphs(card.pin ? `PIN: ${card.pin}` : "", entry.message)}`,
		].join("\n");
	}
	if (entry.kind === "ssh-key") {
		const key = readKeyData(entry.data);
		return [
			"NoteType:SSH Key",
			"Language:en-US",
			"Bit Strength:",
			"Format:",
			`Passphrase:${entry.password}`,
			`Private Key:${key.privateKey}`,
			`Public Key:${key.publicKey}`,
			"Hostname:",
			"Date:",
			`Notes:${entry.message}`,
		].join("\n");
	}
	return null;
}

/** NordPass's own columns, in the order NordPass exports them. */
const nordPassHeader = [
	"name",
	"url",
	"additional_urls",
	"username",
	"password",
	"note",
	"cardholdername",
	"cardnumber",
	"cvc",
	"expirydate",
	"zipcode",
	"folder",
	"full_name",
	"phone_number",
	"email",
	"address1",
	"address2",
	"city",
	"country",
	"state",
	"type",
	"custom_fields",
] as const;

function nordPassRow(entry: Entry): string[] | null {
	const row = (type: string, values: Partial<Record<(typeof nordPassHeader)[number], string>>) =>
		nordPassHeader.map((column) =>
			column === "name" ? entryTitle(entry) : column === "folder" ? entry.folder : column === "type" ? type : (values[column] ?? ""),
		);

	if (entry.kind === "login") return row("password", { url: entry.website, username: entry.username, password: entry.password, note: entry.message });
	if (entry.kind === "note" && !isSsoEntry(entry)) return row("note", { note: paragraphs(readNote(entry.data), entry.message) });
	if (entry.kind === "card") {
		const card = readCard(entry.data);
		return row("credit_card", {
			note: paragraphs(card.pin ? `PIN: ${card.pin}` : "", entry.message),
			cardholdername: card.cardholder,
			cardnumber: card.number,
			cvc: card.cvv,
			// NordPass writes the expiry as "01 / 22".
			expirydate: card.expMonth && card.expYear ? `${card.expMonth} / ${card.expYear.slice(-2)}` : "",
		});
	}
	return null;
}

const csvLayouts: Record<"lastpass" | "keepassxc" | "nordpass" | "keeper" | "dashlane", CsvLayout> = {
	lastpass: {
		header: ["url", "username", "password", "totp", "extra", "name", "grouping", "fav"],
		row: (entry) => {
			if (entry.kind === "login")
				return [entry.website, entry.username, entry.password, entry.otp, entry.message, entryTitle(entry), entry.folder, flag(entry)];
			const note = lastPassNote(entry);
			return note === null ? null : ["http://sn", "", "", "", note, entry.website, entry.folder, flag(entry)];
		},
	},
	keepassxc: {
		header: ["Group", "Title", "Username", "Password", "URL", "Notes", "TOTP", "Icon", "Last Modified", "Created"],
		row: logins((entry) => [
			entry.folder ? `Root/${entry.folder}` : "Root",
			entryTitle(entry),
			entry.username,
			entry.password,
			entry.website,
			entry.message,
			entry.otp,
			"0",
			entry.updatedAt ?? "",
			entry.createdAt ?? "",
		]),
	},
	nordpass: {
		header: [...nordPassHeader],
		row: nordPassRow,
	},
	keeper: {
		header: ["Folder", "Title", "Login", "Password", "Website Address", "Notes"],
		row: logins((entry) => [entry.folder, entryTitle(entry), entry.username, entry.password, entry.website, entry.message]),
	},
	dashlane: {
		header: ["username", "title", "password", "note", "url", "category", "otpUrl"],
		row: logins((entry) => [entry.username, entryTitle(entry), entry.password, entry.message, entry.website, entry.folder, entry.otp]),
	},
};

const bitwardenBrands: Record<string, string> = {
	visa: "Visa",
	mastercard: "Mastercard",
	amex: "Amex",
	discover: "Discover",
	diners: "Diners Club",
	jcb: "JCB",
	unionpay: "UnionPay",
	maestro: "Maestro",
};

const BITWARDEN_LOGIN = 1;
const BITWARDEN_NOTE = 2;
const BITWARDEN_CARD = 3;
const BITWARDEN_SSH_KEY = 5;
const BITWARDEN_HIDDEN = 1;

const joined = (...parts: string[]) => parts.filter((part) => part.trim()).join("\n\n");

function readPasskey(data: string): StoredPasskey | null {
	try {
		const value = JSON.parse(data) as Partial<StoredPasskey>;
		const strings = ["rpId", "credentialId", "userHandle", "privateKey"] as const;
		return value && strings.every((key) => typeof value[key] === "string" && value[key])
			? ({ userName: "", userDisplayName: "", created: "", ...value } as StoredPasskey)
			: null;
	} catch {
		return null;
	}
}

/** One item of a Bitwarden JSON export, or null for what Bitwarden can not hold: PGP keys, SSH keys without a private key and passkeys other than P-256. */
function bitwardenItem(entry: Entry & EntryTimes, folderId: string | null): Record<string, unknown> | null {
	const base = {
		id: crypto.randomUUID(),
		organizationId: null,
		folderId,
		name: entryTitle(entry),
		notes: entry.message || null,
		favorite: entry.favorite,
		fields: [] as { name: string; value: string; type: number }[],
		reprompt: 0,
		collectionIds: null,
		...(entry.createdAt ? { creationDate: entry.createdAt } : {}),
		...(entry.updatedAt ? { revisionDate: entry.updatedAt } : {}),
	};

	if (isSsoEntry(entry))
		return {
			...base,
			type: BITWARDEN_LOGIN,
			notes: joined(`Sign in with ${ssoProvider(entry.data)}`, entry.message),
			login: { uris: [{ match: null, uri: websiteUrl(entry.website) ?? entry.website }], username: null, password: null, totp: null },
		};

	if (entry.kind === "login")
		return {
			...base,
			type: BITWARDEN_LOGIN,
			login: {
				uris: [
					...(entry.website ? [{ match: null, uri: websiteUrl(entry.website) ?? entry.website }] : []),
					...loginApps(entry.data).map((app) => ({ match: null, uri: `${ANDROID_APP}${app}` })),
				],
				username: entry.username || null,
				password: entry.password || null,
				totp: entry.otp || null,
				...(entry.passwordChangedAt ? { passwordRevisionDate: entry.passwordChangedAt } : {}),
			},
		};

	if (entry.kind === "passkey") {
		const passkey = readPasskey(entry.data);
		// Bitwarden holds only P-256 passkeys, the kind Passky makes.
		if (!passkey || passkey.algorithm !== -7) return null;
		return {
			...base,
			type: BITWARDEN_LOGIN,
			login: {
				uris: [{ match: null, uri: `https://${passkey.rpId}` }],
				username: passkey.userName || null,
				password: null,
				totp: null,
				fido2Credentials: [
					{
						credentialId: `b64.${passkey.credentialId}`,
						keyType: "public-key",
						keyAlgorithm: "ECDSA",
						keyCurve: "P-256",
						keyValue: passkey.privateKey,
						rpId: passkey.rpId,
						userHandle: passkey.userHandle,
						userName: passkey.userName,
						counter: "0",
						rpName: passkey.rpId,
						userDisplayName: passkey.userDisplayName,
						discoverable: "true",
						creationDate: passkey.created,
					},
				],
			},
		};
	}

	if (entry.kind === "note") return { ...base, type: BITWARDEN_NOTE, notes: joined(readNote(entry.data), entry.message) || null, secureNote: { type: 0 } };

	if (entry.kind === "card") {
		const card = readCard(entry.data);
		return {
			...base,
			type: BITWARDEN_CARD,
			fields: card.pin ? [{ name: "PIN", value: card.pin, type: BITWARDEN_HIDDEN }] : [],
			card: {
				cardholderName: card.cardholder || null,
				brand: bitwardenBrands[cardBrand(card.number)] ?? null,
				number: card.number || null,
				expMonth: card.expMonth ? String(Number(card.expMonth)) : null,
				expYear: card.expYear || null,
				code: card.cvv || null,
			},
		};
	}

	if (entry.kind === "ssh-key") {
		const key = readKeyData(entry.data);
		if (!key.privateKey.trim()) return null;
		return {
			...base,
			type: BITWARDEN_SSH_KEY,
			fields: entry.password ? [{ name: "Passphrase", value: entry.password, type: BITWARDEN_HIDDEN }] : [],
			sshKey: { privateKey: key.privateKey, publicKey: key.publicKey, keyFingerprint: "" },
		};
	}

	return null;
}

/** A Bitwarden JSON export, which Bitwarden, Vaultwarden and Proton Pass import with logins, notes, cards and SSH keys. */
function bitwardenJson(entries: (Entry & EntryTimes)[], options: { passkeys: boolean }): string {
	const folders = new Map([...new Set(entries.map((entry) => entry.folder).filter(Boolean))].map((name) => [name, crypto.randomUUID()]));
	const items = entries.flatMap((entry) =>
		entry.kind === "passkey" && !options.passkeys ? [] : (bitwardenItem(entry, folders.get(entry.folder) ?? null) ?? []),
	);

	return JSON.stringify({ encrypted: false, folders: [...folders].map(([name, id]) => ({ id, name })), items }, null, "\t");
}

const timesOf = ({ createdAt, updatedAt, passwordChangedAt }: EntryTimes): EntryTimes => ({
	...(createdAt ? { createdAt } : {}),
	...(updatedAt ? { updatedAt } : {}),
	...(passwordChangedAt ? { passwordChangedAt } : {}),
});

export function exportEntries(format: Exclude<ExportFormat, "passky-backup">, entries: (Entry & EntryTimes)[], date = new Date()): ExportFile {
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

	if (format === "bitwarden" || format === "protonpass")
		return {
			name: `${format === "protonpass" ? "proton-pass" : "bitwarden"}-export-${day}.json`,
			type: "application/json",
			// Proton Pass reads Bitwarden files but drops passkeys, which would leave empty logins behind.
			content: bitwardenJson(entries, { passkeys: format === "bitwarden" }),
		};

	const layout = csvLayouts[format];

	return {
		name: `${format}-${day}.csv`,
		type: "text/csv",
		content: toCsv([layout.header, ...entries.map(layout.row).filter((row): row is string[] => row !== null)]),
	};
}

export function exportBackup(encrypted: (EncryptedEntry & EntryTimes)[], date = new Date()): ExportFile {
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
