import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readCard, readNote } from "../src/core/cards.ts";
import { customFields } from "../src/core/custom-fields.ts";
import { readIdentity } from "../src/core/identities.ts";
import { loginAccount } from "../src/core/login-email.ts";
import { readKeyData } from "../src/core/items.ts";
import { fromBase64Url } from "../src/core/passkey.ts";
import { ImportError, importEntries, importFile, readExpiry } from "../src/core/importers.ts";
import { toCsv } from "../src/core/csv.ts";
import { exportEntries } from "../src/core/exporters.ts";
import { websiteUrl } from "../src/core/website.ts";

const privateKey = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\nQUJDRA==\n-----END OPENSSH PRIVATE KEY-----";
const publicKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA ana@passky.org";

const proton = {
	version: "1.21.0",
	userId: "u1",
	encrypted: false,
	vaults: {
		s1: {
			name: "Personal",
			description: "",
			display: { color: 0, icon: 0 },
			items: [
				{
					itemId: "1",
					shareId: "s1",
					state: 1,
					pinned: true,
					aliasEmail: null,
					createTime: 1700000000,
					modifyTime: 1710000000,
					data: {
						type: "login",
						metadata: { name: "Home NAS", note: "Rack 2", itemUuid: "a" },
						extraFields: [
							{ fieldName: "PIN", type: "hidden", data: { content: "4321" } },
							{ fieldName: "2FA", type: "totp", data: { totpUri: "otpauth://totp/NAS?secret=JBSWY3DPEHPK3PXP" } },
						],
						content: { itemEmail: "ana@passky.org", itemUsername: "", password: "Secret-1", urls: ["http://125.100.10.1:3333"], totpUri: "", passkeys: [] },
					},
				},
				{
					itemId: "2",
					state: 1,
					createTime: 1700000000,
					modifyTime: 1700000000,
					data: { type: "note", metadata: { name: "Alarm", note: "Code 1234" }, extraFields: [], content: {} },
				},
				{
					itemId: "3",
					state: 1,
					createTime: 1700000000,
					modifyTime: 1700000000,
					data: {
						type: "creditCard",
						metadata: { name: "Visa", note: "" },
						extraFields: [],
						content: {
							cardholderName: "Ana Novak",
							cardType: 0,
							number: "4242424242424242",
							verificationNumber: "123",
							expirationDate: "2028-03",
							pin: "9876",
						},
					},
				},
				{
					itemId: "4",
					state: 1,
					createTime: 1700000000,
					modifyTime: 1700000000,
					data: { type: "sshKey", metadata: { name: "Server key", note: "" }, extraFields: [], content: { privateKey, publicKey, fingerprint: "SHA256:x" } },
				},
				{
					itemId: "5",
					state: 1,
					createTime: 1700000000,
					modifyTime: 1700000000,
					data: { type: "wifi", metadata: { name: "Home Wi-Fi", note: "" }, extraFields: [], content: { ssid: "Novak", password: "wifi-pass", security: 2 } },
				},
				{
					itemId: "6",
					state: 1,
					aliasEmail: "random@passmail.example",
					createTime: 1700000000,
					modifyTime: 1700000000,
					data: { type: "alias", metadata: { name: "Shop alias", note: "" }, extraFields: [], content: {} },
				},
				{
					itemId: "7",
					state: 2,
					createTime: 1700000000,
					modifyTime: 1700000000,
					data: { type: "login", metadata: { name: "Deleted", note: "" }, extraFields: [], content: { itemUsername: "x", password: "y", urls: [] } },
				},
			],
		},
	},
};

describe("Proton Pass", () => {
	const { entries, skipped } = importEntries("protonpass", JSON.stringify(proton));

	test("brings logins, notes, cards and SSH keys, and leaves out aliases and the trash", () => {
		expect(entries.map((entry) => [entry.kind, entry.website])).toEqual([
			["login", "125.100.10.1:3333"],
			["note", "Alarm"],
			["card", "Visa"],
			["ssh-key", "Server key"],
			["note", "Home Wi-Fi"],
		]);
		expect(skipped).toEqual([]);
	});

	test("keeps the login's name, email, two factor key, extra fields and dates", () => {
		const login = entries[0]!;
		expect(JSON.parse(login.data)).toEqual({ name: "Home NAS", fields: [{ name: "PIN", value: "4321", hidden: true }] });
		expect(login).toMatchObject({
			username: "ana@passky.org",
			password: "Secret-1",
			otp: "otpauth://totp/NAS?secret=JBSWY3DPEHPK3PXP",
			message: "Rack 2",
			favorite: true,
			createdAt: new Date(1700000000 * 1000).toISOString(),
			updatedAt: new Date(1710000000 * 1000).toISOString(),
		});
	});

	test("keeps the card, the note, the key pair and what a Wi-Fi item holds", () => {
		expect(readNote(entries[1]!.data)).toBe("Code 1234");
		expect(readCard(entries[2]!.data)).toEqual({
			cardholder: "Ana Novak",
			number: "4242424242424242",
			expMonth: "03",
			expYear: "2028",
			cvv: "123",
			pin: "9876",
		});
		expect(readKeyData(entries[3]!.data)).toEqual({ publicKey, privateKey });
		expect(readNote(entries[4]!.data)).toBe("");
		expect(customFields(entries[4]!.data)).toEqual([
			{ name: "Ssid", value: "Novak", hidden: false },
			{ name: "Password", value: "wifi-pass", hidden: true },
			{ name: "Security", value: "2", hidden: false },
		]);
	});

	test("uses vaults as folders when there are several", () => {
		const twoVaults = { ...proton, vaults: { ...proton.vaults, s2: { name: "Work", items: [proton.vaults.s1.items[1]] } } };
		expect(importEntries("protonpass", JSON.stringify(twoVaults)).entries.map((entry) => entry.folder)).toEqual([
			"Personal",
			"Personal",
			"Personal",
			"Personal",
			"Personal",
			"Work",
		]);
	});

	test("reads milliseconds as well as seconds", () => {
		const item = { ...proton.vaults.s1.items[1], createTime: 1700000000000 };
		const file = { ...proton, vaults: { s1: { name: "Personal", items: [item] } } };
		expect(importEntries("protonpass", JSON.stringify(file)).entries[0]!.createdAt).toBe(new Date(1700000000000).toISOString());
	});

	test("asks for an unencrypted export", () => {
		expect(() => importEntries("protonpass", JSON.stringify({ ...proton, encrypted: true }))).toThrow(new ImportError("encrypted-export"));
	});

	test("CSV brings logins and notes, with the email when there is no username", () => {
		const csv = toCsv([
			["type", "name", "url", "email", "username", "password", "note", "totp", "createTime", "modifyTime", "vault"],
			["login", "Passky", "https://passky.org", "ana@passky.org", "", "Secret-1", "", "", "", "", "Personal"],
			["note", "Alarm", "", "", "", "", "Code 1234", "", "", "", "Personal"],
			["alias", "Shop", "", "random@passmail.example", "", "", "", "", "", "", "Personal"],
		]);
		const result = importEntries("protonpass", csv);
		expect(result.entries.map((entry) => [entry.kind, entry.website, entry.username, entry.folder])).toEqual([
			["login", "passky.org", "ana@passky.org", "Personal"],
			["note", "Alarm", "", "Personal"],
		]);
		expect(readNote(result.entries[1]!.data)).toBe("Code 1234");
		// An alias holds no password, so it is left out without being reported.
		expect(result.skipped).toEqual([]);
	});
});

describe("logins with a username and an email", () => {
	const row = { website: "passky.org", username: "ana", password: "Secret-1" };
	const both = { username: "ana", email: "ana@passky.org" };

	test("come from files that have both", () => {
		const generic = toCsv([
			["url", "username", "email", "password"],
			["passky.org", "ana", "ana@passky.org", "Secret-1"],
		]);
		const protonCsv = toCsv([
			["type", "name", "url", "email", "username", "password", "note", "totp", "createTime", "modifyTime", "vault"],
			["login", "Passky", "https://passky.org", "ana@passky.org", "ana", "Secret-1", "", "", "", "", "Personal"],
		]);
		for (const entry of [importEntries("csv", generic).entries[0]!, importEntries("protonpass", protonCsv).entries[0]!])
			expect(loginAccount(entry)).toEqual(both);
	});

	test("survive every export", () => {
		const login = emptyEntry({ ...row, message: "Keep", data: JSON.stringify({ email: "ana@passky.org" }) });
		for (const format of ["passky", "bitwarden"] as const) {
			const [entry] = importEntries(format, exportEntries(format, [login]).content).entries;
			expect(loginAccount(entry!)).toEqual(both);
			expect(entry!.message).toBe("Keep");
		}
		for (const format of ["lastpass", "keepassxc", "nordpass", "keeper", "dashlane"] as const)
			expect(exportEntries(format, [login]).content).toContain("Email: ana@passky.org");
	});
});

describe("other managers' cards, notes and keys", () => {
	test("NordPass CSV", () => {
		const csv = toCsv([
			[
				"name",
				"url",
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
			],
			["Passky", "https://passky.org", "ana", "Secret-1", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "password"],
			["Alarm", "", "", "", "Code 1234", "", "", "", "", "", "Home", "", "", "", "", "", "", "", "", "note"],
			["Visa", "", "", "", "Main", "Ana Novak", "4242424242424242", "123", "03/28", "", "", "", "", "", "", "", "", "", "", "credit_card"],
		]);
		const { entries } = importEntries("nordpass", csv);

		expect(entries.map((entry) => [entry.kind, entry.website, entry.folder, entry.message])).toEqual([
			["login", "passky.org", "", ""],
			["note", "Alarm", "Home", ""],
			["card", "Visa", "", "Main"],
		]);
		expect(readNote(entries[1]!.data)).toBe("Code 1234");
		expect(readCard(entries[2]!.data)).toMatchObject({ cardholder: "Ana Novak", expMonth: "03", expYear: "2028", cvv: "123" });
	});

	test("LastPass secure notes, cards and SSH keys", () => {
		const card =
			"NoteType:Credit Card\nLanguage:en-US\nName on Card:Ana Novak\nType:Visa\nNumber:4242424242424242\nSecurity Code:123\nStart Date:,\nExpiration Date:March,2028\nNotes:Main card\nsecond line";
		const key = `NoteType:SSH Key\nLanguage:en-US\nBit Strength:256\nFormat:OpenSSH\nPassphrase:open sesame\nPrivate Key:${privateKey}\nPublic Key:${publicKey}\nHostname:git.passky.org\nDate:,\nNotes:`;
		const csv = toCsv([
			["url", "username", "password", "totp", "extra", "name", "grouping", "fav"],
			["http://sn", "", "", "", "Code 1234", "Alarm", "Home", "0"],
			["http://sn", "", "", "", card, "Visa", "", "1"],
			["http://sn", "", "", "", key, "Server key", "", "0"],
			["http://sn", "", "", "", "NoteType:Address\nLanguage:en-US\nCity:Ljubljana", "Home address", "", "0"],
		]);
		const { entries } = importEntries("lastpass", csv);

		expect(entries.map((entry) => [entry.kind, entry.website, entry.folder, entry.favorite])).toEqual([
			["note", "Alarm", "Home", false],
			["card", "Visa", "", true],
			["ssh-key", "Server key", "", false],
			["note", "Home address", "", false],
		]);
		expect(readNote(entries[0]!.data)).toBe("Code 1234");
		expect(readCard(entries[1]!.data)).toMatchObject({ cardholder: "Ana Novak", number: "4242424242424242", expMonth: "03", expYear: "2028", cvv: "123" });
		expect(entries[1]!.message).toBe("Main card\nsecond line");
		expect(readKeyData(entries[2]!.data)).toEqual({ publicKey, privateKey });
		expect(entries[2]).toMatchObject({ password: "open sesame", message: "Hostname: git.passky.org" });
		expect(readNote(entries[3]!.data)).toBe("Language:en-US\nCity:Ljubljana");
	});

	test("Bitwarden SSH keys and CSV notes", () => {
		const json = JSON.stringify({
			encrypted: false,
			items: [{ type: 5, name: "Server key", notes: "Deploy", sshKey: { privateKey, publicKey, keyFingerprint: "SHA256:x" } }],
		});
		const [key] = importEntries("bitwarden", json).entries;
		expect(key).toMatchObject({ kind: "ssh-key", website: "Server key", message: "Deploy" });
		expect(readKeyData(key!.data)).toEqual({ publicKey, privateKey });

		const csv = toCsv([
			["folder", "favorite", "type", "name", "notes", "fields", "reprompt", "login_uri", "login_username", "login_password", "login_totp"],
			["Home", "", "note", "Alarm", "Code 1234", "", "0", "", "", "", ""],
		]);
		const [note] = importEntries("bitwarden", csv).entries;
		expect(note).toMatchObject({ kind: "note", website: "Alarm", folder: "Home" });
		expect(readNote(note!.data)).toBe("Code 1234");
	});

	test("Keeper JSON", () => {
		const json = JSON.stringify({
			shared_folders: [],
			records: [
				{
					title: "Passky",
					login: "ana",
					password: "Secret-1",
					login_url: "https://passky.org",
					custom_fields: { $oneTimeCode: "otpauth://totp/P?secret=JBSWY3DPEHPK3PXP" },
					folders: [{ folder: "Work" }],
				},
				{
					$type: "bankCard",
					title: "Visa",
					notes: "Main",
					custom_fields: {
						"$paymentCard::1": { cardNumber: "4242424242424242", cardExpirationDate: "03/2028", cardSecurityCode: "123" },
						"$text:cardholderName": "Ana Novak",
						$pinCode: "9876",
					},
				},
				{ $type: "sshKeys", title: "Server key", password: "open sesame", custom_fields: { $keyPair: { privateKey, publicKey } } },
				{ $type: "encryptedNotes", title: "Alarm", notes: "Code 1234" },
			],
		});
		const { entries } = importEntries("keeper", json);

		expect(entries.map((entry) => [entry.kind, entry.website, entry.folder])).toEqual([
			["login", "passky.org", "Work"],
			["card", "Visa", ""],
			["ssh-key", "Server key", ""],
			["note", "Alarm", ""],
		]);
		expect(entries[0]!.otp).toBe("otpauth://totp/P?secret=JBSWY3DPEHPK3PXP");
		expect(readCard(entries[1]!.data)).toEqual({
			cardholder: "Ana Novak",
			number: "4242424242424242",
			expMonth: "03",
			expYear: "2028",
			cvv: "123",
			pin: "9876",
		});
		expect(entries[2]!.password).toBe("open sesame");
		expect(readKeyData(entries[2]!.data)).toEqual({ publicKey, privateKey });
		expect(readNote(entries[3]!.data)).toBe("Code 1234");
	});

	test("Dashlane notes and payments files", () => {
		const notes = toCsv([
			["title", "note", "category"],
			["Alarm", "Code 1234", "Home"],
		]);
		const payments = toCsv([
			[
				"type",
				"account_name",
				"account_holder",
				"cc_number",
				"code",
				"expiration_month",
				"expiration_year",
				"routing_number",
				"account_number",
				"country",
				"issuing_bank",
				"note",
				"name",
			],
			["payment_card", "Ana Novak", "", "4242424242424242", "123", "3", "2028", "", "", "SI", "", "", "Visa"],
		]);

		const [note] = importEntries("dashlane", notes).entries;
		expect(note).toMatchObject({ kind: "note", website: "Alarm", folder: "Home" });
		const [card] = importEntries("dashlane", payments).entries;
		expect(card).toMatchObject({ kind: "card", website: "Visa" });
		expect(readCard(card!.data)).toMatchObject({ cardholder: "Ana Novak", expMonth: "03", expYear: "2028" });
	});

	test.each([
		["03/28", "03", "28"],
		["3/2028", "3", "2028"],
		["2028-03", "03", "2028"],
		["0328", "03", "28"],
		["June,2028", "6", "2028"],
		[",", "", ""],
	])("reads the card expiry %s", (value, expMonth, expYear) => {
		expect(readExpiry(value)).toEqual({ expMonth, expYear });
	});
});

const zip = Bun.which("zip");
let folder = "";

beforeAll(() => {
	folder = mkdtempSync(join(tmpdir(), "passky-import-"));
});

afterAll(() => rmSync(folder, { recursive: true, force: true }));

function zipped(name: string, files: Record<string, string>): Blob {
	const root = join(folder, name);
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(join(root, path, ".."), { recursive: true });
		writeFileSync(join(root, path), content);
	}
	Bun.spawnSync([zip!, "-qr", join(folder, `${name}.zip`), "."], { cwd: root });
	return new Blob([readFileSync(join(folder, `${name}.zip`))]);
}

describe.skipIf(!zip)("zip exports", () => {
	test("Proton Pass reads the JSON inside the zip", async () => {
		const { entries } = await importFile("protonpass", zipped("proton", { "Proton Pass/data.json": JSON.stringify(proton) }));
		expect(entries).toHaveLength(5);
	});

	test("Proton Pass reads data.json even when an attachment is a JSON file too", async () => {
		const file = zipped("proton-attachments", {
			"Proton Pass/files/a-settings.json": JSON.stringify({ theme: "dark" }),
			"Proton Pass/data.json": JSON.stringify(proton),
		});
		expect((await importFile("protonpass", file)).entries).toHaveLength(5);
	});

	test("Proton Pass asks again for an encrypted zip", async () => {
		await expect(importFile("protonpass", zipped("proton-pgp", { "Proton Pass/data.pgp": "-----BEGIN PGP MESSAGE-----" }))).rejects.toEqual(
			new ImportError("encrypted-export"),
		);
	});

	test("Dashlane reads logins, notes and cards from their own files", async () => {
		const file = zipped("dashlane", {
			"credentials.csv": toCsv([
				["username", "username2", "username3", "title", "password", "note", "url", "category", "otpSecret"],
				["ana", "", "", "Passky", "Secret-1", "", "https://passky.org", "", ""],
			]),
			"securenotes.csv": toCsv([
				["title", "note", "category"],
				["Alarm", "Code 1234", ""],
			]),
			"payments.csv": toCsv([
				["type", "account_name", "account_holder", "cc_number", "code", "expiration_month", "expiration_year", "note", "name"],
				["payment_card", "Ana Novak", "", "4242424242424242", "123", "3", "2028", "", "Visa"],
			]),
		});
		const { entries } = await importFile("dashlane", file);
		expect(entries.map((entry) => [entry.kind, entry.website])).toEqual([
			["login", "passky.org"],
			["note", "Alarm"],
			["card", "Visa"],
		]);
	});
});

describe("Bitwarden JSON export", () => {
	const login = emptyEntry({
		website: "125.100.10.1:3333",
		username: "admin",
		password: "Secret-1",
		folder: "Home",
		favorite: true,
		data: JSON.stringify({ name: "Home NAS" }),
	});
	const note = emptyEntry({ website: "Alarm", kind: "note", data: JSON.stringify({ text: "Code 1234" }), folder: "Home" });
	const card = emptyEntry({
		website: "Visa",
		kind: "card",
		message: "Main",
		data: JSON.stringify({ cardholder: "Ana Novak", number: "4242424242424242", expMonth: "03", expYear: "2028", cvv: "123", pin: "9876" }),
	});
	const key = emptyEntry({ website: "Server key", kind: "ssh-key", password: "open sesame", data: JSON.stringify({ publicKey, privateKey }) });
	const publicOnly = emptyEntry({ website: "Deploy key", kind: "ssh-key", data: JSON.stringify({ publicKey, privateKey: "" }) });
	const passkey = emptyEntry({ website: "passky.org", kind: "passkey", username: "ana", data: "{}" });

	test("holds logins, notes, cards and SSH keys, and comes back unchanged", () => {
		const file = exportEntries("bitwarden", [login, note, card, key, publicOnly, passkey], new Date("2026-12-10T10:00:00Z"));
		const parsed = JSON.parse(file.content);

		expect(file.name).toBe("bitwarden-export-2026-12-10.json");
		expect(parsed.folders.map((folder: { name: string }) => folder.name)).toEqual(["Home"]);
		expect(parsed.items.map((item: { type: number; name: string }) => [item.type, item.name])).toEqual([
			[1, "Home NAS"],
			[2, "Alarm"],
			[3, "Visa"],
			[5, "Server key"],
		]);
		expect(parsed.items[2].card).toMatchObject({ brand: "Visa", expMonth: "3", expYear: "2028", code: "123" });

		const { entries, skipped } = importEntries("bitwarden", file.content);
		expect(skipped).toEqual([]);
		expect(entries[0]).toMatchObject({
			website: "125.100.10.1:3333",
			username: "admin",
			folder: "Home",
			favorite: true,
			data: JSON.stringify({ name: "Home NAS" }),
		});
		expect(readNote(entries[1]!.data)).toBe("Code 1234");
		expect(readCard(entries[2]!.data)).toEqual(readCard(card.data));
		expect(entries[2]!.message).toBe("Main");
		expect(entries[3]).toMatchObject({ kind: "ssh-key", password: "open sesame" });
		expect(readKeyData(entries[3]!.data)).toEqual({ publicKey, privateKey });
	});

	test("is what the Proton Pass export writes", () => {
		const file = exportEntries("protonpass", [login], new Date("2026-12-10T10:00:00Z"));
		expect(file.name).toBe("proton-pass-export-2026-12-10.json");
		expect(JSON.parse(file.content).items[0].login.uris[0].uri).toBe("https://125.100.10.1:3333");
	});
});

describe("everything Passky keeps", () => {
	const times = { createdAt: "2021-01-01T00:00:00.000Z", updatedAt: "2024-01-01T00:00:00.000Z", passwordChangedAt: "2023-01-01T00:00:00.000Z" };
	const login = {
		...emptyEntry({
			website: "passky.org",
			username: "ana",
			password: "Secret-1",
			favorite: true,
			otp: "otpauth://totp/P?secret=JBSWY3DPEHPK3PXP",
			data: JSON.stringify({ apps: ["org.passky.app"], name: "Passky work" }),
		}),
		...times,
	};
	const note = { ...emptyEntry({ website: "Alarm", kind: "note", folder: "Home", favorite: true, data: JSON.stringify({ text: "Code 1234" }) }), ...times };
	const card = emptyEntry({
		website: "Visa",
		kind: "card",
		message: "Main",
		data: JSON.stringify({ cardholder: "Ana Novak", number: "4242424242424242", expMonth: "03", expYear: "2028", cvv: "123", pin: "" }),
	});
	const key = emptyEntry({ website: "Server key", kind: "ssh-key", password: "open sesame", data: JSON.stringify({ publicKey, privateKey }) });
	const passkey = {
		...emptyEntry({
			website: "passky.org",
			kind: "passkey",
			username: "ana",
			data: JSON.stringify({
				rpId: "passky.org",
				credentialId: "AAEC",
				userHandle: "AQI",
				userName: "ana",
				userDisplayName: "Ana",
				privateKey: "MIGH",
				algorithm: -7,
				created: times.createdAt,
			}),
		}),
		...times,
	};

	test("travels through Bitwarden JSON, passkeys, Android apps and dates included", () => {
		const back = importEntries("bitwarden", exportEntries("bitwarden", [login, passkey]).content).entries;
		expect(back[0]).toEqual(login);
		expect(back[1]).toMatchObject({ kind: "passkey", website: "passky.org", username: "ana", createdAt: times.createdAt });
		expect(JSON.parse(back[1]!.data)).toMatchObject({ rpId: "passky.org", credentialId: "AAEC", userHandle: "AQI", privateKey: "MIGH" });
	});

	test("puts notes, cards and SSH keys in LastPass secure notes", () => {
		const back = importEntries("lastpass", exportEntries("lastpass", [note, card, key]).content).entries;
		expect(back.map((entry) => [entry.kind, entry.website, entry.folder, entry.favorite])).toEqual([
			["note", "Alarm", "Home", true],
			["card", "Visa", "", false],
			["ssh-key", "Server key", "", false],
		]);
		expect(readCard(back[1]!.data)).toEqual(readCard(card.data));
		expect(back[2]).toMatchObject({ password: "open sesame", data: key.data });
	});

	test("puts notes and cards in NordPass rows", () => {
		const back = importEntries("nordpass", exportEntries("nordpass", [note, card]).content).entries;
		expect(back.map((entry) => [entry.kind, entry.website, entry.folder])).toEqual([
			["note", "Alarm", "Home"],
			["card", "Visa", ""],
		]);
		expect(readCard(back[1]!.data)).toEqual(readCard(card.data));
	});

	test("keeps dates in KeePassXC files", () => {
		const [back] = importEntries("keepassxc", exportEntries("keepassxc", [login]).content).entries;
		expect(back).toMatchObject({ createdAt: times.createdAt, updatedAt: times.updatedAt });
	});

	test("reads Firefox dates in milliseconds", () => {
		const csv = toCsv([
			["url", "username", "password", "httpRealm", "formActionOrigin", "guid", "timeCreated", "timeLastUsed", "timePasswordChanged"],
			["https://passky.org", "ana", "Secret-1", "", "https://passky.org", "{1}", "1609459200000", "1700000000000", "1672531200000"],
		]);
		expect(importEntries("firefox", csv).entries[0]).toMatchObject({ createdAt: "2021-01-01T00:00:00.000Z", passwordChangedAt: "2023-01-01T00:00:00.000Z" });
	});
});

describe("what real exports from other managers hold", () => {
	test("NordPass folder rows are not items", () => {
		const csv = toCsv([
			["name", "url", "username", "password", "note", "cardholdername", "cardnumber", "cvc", "expirydate", "zipcode", "folder", "type"],
			["Servers", "", "", "", "", "", "", "", "", "", "", ""],
			["Alarm", "", "", "", "Code 1234", "", "", "", "", "", "Servers", "note"],
		]);
		const result = importEntries("nordpass", csv);
		expect(result.entries.map((entry) => [entry.kind, entry.website, entry.folder])).toEqual([["note", "Alarm", "Servers"]]);
		expect(result.skipped).toEqual([]);
	});

	test.each([
		["lastpass", ["url", "username", "password", "extra", "name", "grouping", "fav"], ["", "", "", "Code 1234", "Alarm", "Home", "0"]],
		["keepassxc", ["Group", "Title", "Username", "Password", "URL", "Notes"], ["Root/Home", "Alarm", "", "", "", "Code 1234"]],
		["chromium", ["name", "url", "username", "password", "note"], ["Alarm", "", "", "", "Code 1234"]],
	] as const)("%s rows with only a title and a note are notes", (format, header, row) => {
		const [note] = importEntries(format, toCsv([[...header], [...row]])).entries;
		expect(note).toMatchObject({ kind: "note", website: "Alarm" });
		expect(readNote(note!.data)).toBe("Code 1234");
	});

	test("Keeper CSV notes have no header to go by", () => {
		const [note] = importEntries("keeper", toCsv([["Home", "Alarm", "", "", "", "Code 1234"]])).entries;
		expect(note).toMatchObject({ kind: "note", website: "Alarm", folder: "Home" });
	});

	test("KeePass 2 CSV names its columns differently", () => {
		const csv = toCsv([
			["Account", "Login Name", "Password", "Web Site", "Comments"],
			["Passky", "ana", "Secret-1", "https://passky.org", "Work"],
		]);
		expect(importEntries("keepassxc", csv).entries[0]).toMatchObject({
			website: "passky.org",
			username: "ana",
			password: "Secret-1",
			message: "Work",
			data: JSON.stringify({ name: "Passky" }),
		});
	});

	test("Dashlane bank accounts become notes", () => {
		const csv = toCsv([
			[
				"type",
				"account_name",
				"account_holder",
				"cc_number",
				"code",
				"expiration_month",
				"expiration_year",
				"routing_number",
				"account_number",
				"country",
				"issuing_bank",
			],
			["bank", "Savings", "Ana Novak", "", "", "", "", "021000021", "SI56 1910 0000 0123 438", "SI", "NLB"],
		]);
		const [note] = importEntries("dashlane", csv).entries;
		expect(note).toMatchObject({ kind: "note", website: "Savings" });
		expect(readNote(note!.data)).toBe("Account holder: Ana Novak\nAccount number: SI56 1910 0000 0123 438\nRouting number: 021000021\nBank: NLB\nCountry: SI");
	});

	test("Keeper records keep their details, as logins when they have a username and password", () => {
		const json = JSON.stringify({
			records: [
				{ $type: "wifiCredentials", title: "Home Wi-Fi", password: "wifi-pass", custom_fields: { "$text:SSID": "Novak" } },
				{
					$type: "serverCredentials",
					title: "Build server",
					login: "deploy",
					password: "Secret-1",
					custom_fields: { $host: { hostName: "10.0.0.5", port: "22" } },
				},
			],
		});
		const [wifi, server] = importEntries("keeper", json).entries;
		expect(wifi).toMatchObject({ kind: "note", website: "Home Wi-Fi" });
		expect(customFields(wifi!.data)).toEqual([
			{ name: "Password", value: "wifi-pass", hidden: true },
			{ name: "SSID", value: "Novak", hidden: false },
		]);
		expect(server).toMatchObject({ kind: "login", username: "deploy", password: "Secret-1", message: "" });
		expect(customFields(server!.data)).toEqual([{ name: "Host", value: "hostName: 10.0.0.5, port: 22", hidden: false }]);
	});

	test("Keeper passkeys become Passky passkeys that still sign", async () => {
		const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
		const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
		const json = JSON.stringify({
			records: [
				{
					$type: "login",
					title: "Passky",
					login: "ana",
					login_url: "https://passky.org",
					custom_fields: {
						"$passkey::1": {
							privateKey: jwk,
							relyingParty: "passky.org",
							username: "ana",
							userId: "dXNlcg",
							credentialId: "Y3JlZA",
							signCount: 0,
							createdDate: 1716424389832,
						},
					},
				},
			],
		});
		const { entries, skipped } = importEntries("keeper", json);
		expect(skipped).toEqual([]);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({ kind: "passkey", website: "passky.org", username: "ana", createdAt: new Date(1716424389832).toISOString() });

		const stored = JSON.parse(entries[0]!.data);
		expect(stored).toMatchObject({ rpId: "passky.org", credentialId: "Y3JlZA", userHandle: "dXNlcg", algorithm: -7 });
		const key = await crypto.subtle.importKey("pkcs8", fromBase64Url(stored.privateKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
		const message = new TextEncoder().encode("passky");
		const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, message);
		expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pair.publicKey, signature, message)).toBe(true);
	});
});

describe("Proton Pass files as Proton writes them", () => {
	test("CSV with several addresses, a card and an identity kept as JSON, and dates", () => {
		const csv = toCsv([
			["type", "name", "url", "email", "username", "password", "note", "totp", "createTime", "modifyTime", "vault"],
			[
				"login",
				"Passky",
				"https://passky.org/, https://vault.passky.org/",
				"ana@passky.org",
				"ana",
				"Secret-1",
				"",
				"",
				"1707735320",
				"1707735320",
				"Personal",
			],
			[
				"creditCard",
				"Visa",
				"",
				"",
				"",
				"",
				JSON.stringify({
					cardholderName: "Ana Novak",
					cardType: 0,
					number: "4242424242424242",
					verificationNumber: "123",
					expirationDate: "2028-03",
					pin: "9876",
					note: "Main",
				}),
				"",
				"1707735447",
				"1707735447",
				"Personal",
			],
			[
				"identity",
				"Me",
				"",
				"",
				"",
				"",
				JSON.stringify({ fullName: "Ana Novak", extraPersonalDetails: [{ fieldName: "Nickname", type: "text", data: { content: "Ana" } }] }),
				"",
				"1724164758",
				"1724164758",
				"Personal",
			],
			["note", "Alarm", "", "", "", "", "Code 1234", "", "1706621831", "1707735222", "Personal"],
		]);
		const { entries, skipped } = importEntries("protonpass", csv);

		expect(skipped).toEqual([]);
		expect(entries.map((entry) => [entry.kind, entry.website, entry.createdAt?.slice(0, 10)])).toEqual([
			["login", "passky.org", "2024-02-12"],
			["card", "Visa", "2024-02-12"],
			["identity", "Me", "2024-08-20"],
			["note", "Alarm", "2024-01-30"],
		]);
		expect(readCard(entries[1]!.data)).toEqual({
			cardholder: "Ana Novak",
			number: "4242424242424242",
			expMonth: "03",
			expYear: "2028",
			cvv: "123",
			pin: "9876",
		});
		expect(entries[1]!.message).toBe("Main");
		expect(readIdentity(entries[2]!.data)).toMatchObject({ firstName: "Ana", lastName: "Novak" });
		expect(customFields(entries[2]!.data)).toEqual([{ name: "Nickname", value: "Ana", hidden: false }]);
	});

	test("exports from before Proton Pass 1.18 have a single username field", () => {
		const login = {
			...proton.vaults.s1.items[0],
			data: { ...proton.vaults.s1.items[0]!.data, content: { username: "ana", password: "Secret-1", urls: ["https://passky.org"], totpUri: "", passkeys: [] } },
		};
		const file = { ...proton, vaults: { s1: { name: "Personal", items: [login] } } };
		expect(importEntries("protonpass", JSON.stringify(file)).entries[0]).toMatchObject({ username: "ana", password: "Secret-1" });
	});

	test("the export leaves out passkeys, which Proton Pass can not take from a Bitwarden file", () => {
		const passkey = emptyEntry({
			website: "passky.org",
			kind: "passkey",
			username: "ana",
			data: JSON.stringify({
				rpId: "passky.org",
				credentialId: "AAEC",
				userHandle: "AQI",
				userName: "ana",
				userDisplayName: "Ana",
				privateKey: "MIGH",
				algorithm: -7,
				created: "2021-01-01T00:00:00.000Z",
			}),
		});
		expect(JSON.parse(exportEntries("protonpass", [passkey]).content).items).toEqual([]);
		expect(JSON.parse(exportEntries("bitwarden", [passkey]).content).items).toHaveLength(1);
	});
});

test("NordPass exports use NordPass's own columns and expiry", () => {
	const card = emptyEntry({
		website: "Visa",
		kind: "card",
		data: JSON.stringify({ cardholder: "Ana", number: "4242424242424242", expMonth: "01", expYear: "2028", cvv: "123", pin: "" }),
	});
	const [header, row] = exportEntries("nordpass", [card]).content.trim().split("\r\n");
	expect(header).toBe(
		"name,url,additional_urls,username,password,note,cardholdername,cardnumber,cvc,expirydate,zipcode,folder,full_name,phone_number,email,address1,address2,city,country,state,type,custom_fields",
	);
	expect(row).toContain("01 / 28");
});

describe("RoboForm", () => {
	// The layout of RoboForm's CSV export, as Bitwarden's and Proton Pass's importers read it.
	const roboForm = [
		"\ufeffName,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2",
		'Passky,https://passky.org/login,https://passky.org/login,ana,\'@secret1,cool note,/Work/Servers,"User ID$,,,txt,ana","Password$,,,pwd,\'@secret1","TOTP KEY$,,,txt,JBSWY3DPEHPK3PXP","PIN,,,pwd,1234","-no-name-,,,txt,a,b"',
		'Burrowgate,https://burrowgate.org,https://burrowgate.org,\'\'quoted,"\'@\'pass""",,Old\\Folder,"User ID$,,,txt,\'\'quoted","Password$,,,pwd,""\'@\'pass"""""""',
		"Recovery codes,,,,,These are my codes,",
		'Card,,,,,"NoteType:Credit Card\nLanguage:en-GB\nName on Card:Ana\nType:Visa\nNumber:4242424242424242\nSecurity Code:123\nExpiration Date:January,2028\nNotes:Main card",/Money',
		"Bookmark,https://passky.org,,,,,",
	].join("\n");

	test("reads logins with their one-time codes, extra fields and folders", () => {
		const { entries, skipped } = importEntries("roboform", roboForm);
		const [passky, burrowgate] = entries;

		expect(passky).toMatchObject({
			kind: "login",
			website: "passky.org/login",
			username: "ana",
			password: "@secret1",
			otp: "JBSWY3DPEHPK3PXP",
			folder: "Work/Servers",
			message: "cool note",
		});
		expect(customFields(passky!.data)).toEqual([
			{ name: "PIN", value: "1234", hidden: true },
			{ name: "Field", value: "a,b", hidden: false },
		]);
		expect(burrowgate).toMatchObject({ username: "'quoted", password: "@'pass\"", folder: "Old/Folder", message: "" });
		// A bookmark has no username or password, which every Passky login needs.
		expect(skipped).toEqual([{ row: 6, reason: "invalid-entry" }]);
	});

	test("reads notes, and cards brought over from LastPass", () => {
		const [, , note, card] = importEntries("roboform", roboForm).entries;

		expect(note).toMatchObject({ kind: "note", website: "Recovery codes" });
		expect(readNote(note!.data)).toBe("These are my codes");
		expect(card).toMatchObject({ kind: "card", website: "Card", folder: "Money", message: "Main card" });
		expect(readCard(card!.data)).toMatchObject({ cardholder: "Ana", number: "4242424242424242", expMonth: "01", expYear: "2028", cvv: "123" });
	});

	test("reads a file that starts with a byte order mark", async () => {
		const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(roboForm.slice(1))]);
		expect((await importFile("roboform", new Blob([bytes]))).entries).toHaveLength(4);
	});
});

describe("Apple Passwords", () => {
	const apple = [
		"Title,URL,Username,Password,Notes,OTPAuth",
		'passky.org (ana),https://passky.org/,ana,secret12,"first line\nsecond line",otpauth://totp/Passky:ana?secret=JBSWY3DPEHPK3PXP',
		"localhost (admin),http://localhost:8080/,admin,secret12,,",
		"Work mail,https://burrowgate.org/,ana@burrowgate.org,secret12,,",
	].join("\n");

	test("reads logins with notes and one-time codes", () => {
		const [passky] = importEntries("apple", apple).entries;

		expect(passky).toMatchObject({
			website: "passky.org",
			username: "ana",
			password: "secret12",
			message: "first line\nsecond line",
			otp: "otpauth://totp/Passky:ana?secret=JBSWY3DPEHPK3PXP",
		});
	});

	test("keeps names people gave and leaves out the ones Apple made up", () => {
		const [passky, local, work] = importEntries("apple", apple).entries;

		expect(passky!.data).toBe("");
		expect(local!.data).toBe("");
		expect(JSON.parse(work!.data).name).toBe("Work mail");
	});
});

describe("Enpass", () => {
	const field = (type: string, label: string, value: string, extra: Record<string, unknown> = {}) => ({
		type,
		label,
		value,
		deleted: 0,
		sensitive: 0,
		...extra,
	});
	const enpass = {
		folders: [
			{ uuid: "f1", title: "Work", parent_uuid: "" },
			{ uuid: "f2", title: "Servers", parent_uuid: "f1" },
		],
		items: [
			{
				title: "Passky",
				template_type: "login.default",
				category: "login",
				favorite: 1,
				createdAt: 1700000000,
				updated_at: 1710000000,
				folders: ["f2"],
				note: "main account",
				fields: [
					field("username", "Username", ""),
					field("email", "E-mail", "ana@passky.org"),
					field("password", "Password", "secret12", { value_updated_at: 1705000000 }),
					field("url", "Website", "https://passky.org/login"),
					field("section", "ADDITIONAL DETAILS", ""),
					field("totp", "One-time code", "JBSW Y3DP EHPK 3PXP"),
					field("text", "Security question", "Pet"),
					field("text", "Old field", "gone", { deleted: 1 }),
					field(".Android#", "App", "androidapp://abc123==@org.passky.app"),
				],
			},
			{
				title: "Main card",
				template_type: "creditcard.default",
				category: "creditcard",
				fields: [
					field("ccName", "Cardholder", "Ana"),
					field("ccNumber", "Number", "4242424242424242"),
					field("ccCvc", "CVC", "123"),
					field("ccPin", "PIN", "9876"),
					field("ccExpiry", "Expiry date", "03/28"),
					field("ccType", "Type", "Visa"),
					field("ccBankname", "Issuing bank", "Burrowgate Bank"),
				],
			},
			{
				title: "Passport",
				template_type: "travel.passport",
				category: "travel",
				note: "keep safe",
				fields: [field("text", "Number", "P1234567"), field("date", "Expiry date", "10/01/2030")],
			},
			{ title: "Old", template_type: "note.default", trashed: 1, note: "deleted" },
		],
	};

	test("reads logins with their folders, favorites, dates, one-time codes, apps and extra fields", () => {
		const [login] = importEntries("enpass", JSON.stringify(enpass)).entries;

		expect(login).toMatchObject({
			kind: "login",
			website: "passky.org/login",
			username: "ana@passky.org",
			password: "secret12",
			otp: "JBSW Y3DP EHPK 3PXP",
			folder: "Work/Servers",
			favorite: true,
			message: "main account",
			createdAt: new Date(1700000000 * 1000).toISOString(),
			updatedAt: new Date(1710000000 * 1000).toISOString(),
			passwordChangedAt: new Date(1705000000 * 1000).toISOString(),
		});
		expect(JSON.parse(login!.data)).toEqual({ apps: ["org.passky.app"], name: "Passky", fields: [{ name: "Security question", value: "Pet" }] });
	});

	test.each([
		["username", "email"],
		["email", "username"],
	])("gives a login both its %s and its %s", (first, second) => {
		const values: Record<string, string> = { username: "ana", email: "ana@passky.org", password: "Secret-12", url: "https://passky.org" };
		const fields = [first, second, "password", "url"].map((type, index) => ({ uid: index, type, label: type, value: values[type], sensitive: 0, deleted: 0 }));
		const [login] = importEntries(
			"enpass",
			JSON.stringify({ items: [{ title: "Passky", template_type: "login.default", category: "login", fields }] }),
		).entries;
		expect(loginAccount(login!)).toEqual({ username: "ana", email: "ana@passky.org" });
		expect(customFields(login!.data)).toEqual([]);
	});

	test("reads cards and keeps other items as notes, leaving out the trash", () => {
		const { entries } = importEntries("enpass", JSON.stringify(enpass));
		const [, card, passport] = entries;

		expect(entries).toHaveLength(3);
		expect(card).toMatchObject({ kind: "card", website: "Main card", message: "" });
		expect(customFields(card!.data)).toEqual([{ name: "Issuing bank", value: "Burrowgate Bank", hidden: false }]);
		expect(readCard(card!.data)).toMatchObject({ cardholder: "Ana", number: "4242424242424242", cvv: "123", pin: "9876", expMonth: "03", expYear: "2028" });
		expect(passport).toMatchObject({ kind: "note", website: "Passport" });
		expect(readNote(passport!.data)).toBe("keep safe");
		expect(customFields(passport!.data)).toEqual([
			{ name: "Number", value: "P1234567", hidden: false },
			{ name: "Expiry date", value: "10/01/2030", hidden: false },
		]);
	});

	test("reads its CSV export, which has no header", () => {
		const csv = [
			"Passky,Username,,E-mail,ana@passky.org,*Password,secret12,Website,https://passky.org,One-time code,JBSWY3DPEHPK3PXP,*Security answer,Rex",
			"Burrowgate,Username,ana,*Password,secret34,Website,https://burrowgate.org,A note at the end",
			"Card,Cardholder,Ana,*Number,4242424242424242,Type,Visa,*CVC,123,Expiry date,03/2028",
			"Recovery codes,These are my codes",
		].join("\n");
		const [passky, burrowgate, card, note] = importEntries("enpass", csv).entries;

		expect(passky).toMatchObject({
			website: "passky.org",
			username: "ana@passky.org",
			password: "secret12",
			otp: "JBSWY3DPEHPK3PXP",
			message: "",
			data: JSON.stringify({ name: "Passky", fields: [{ name: "Security answer", value: "Rex", hidden: true }] }),
		});
		expect(burrowgate).toMatchObject({ website: "burrowgate.org", username: "ana", password: "secret34", message: "A note at the end" });
		expect(card).toMatchObject({ kind: "card" });
		expect(readCard(card!.data)).toMatchObject({ cardholder: "Ana", number: "4242424242424242", cvv: "123", expMonth: "03", expYear: "2028" });
		expect(readNote(note!.data)).toBe("These are my codes");
	});
});

describe("KeePass", () => {
	const string = (key: string, value: string, protect = false) =>
		`<String><Key>${key}</Key><Value${protect ? ' ProtectInMemory="True"' : ""}>${value}</Value></String>`;
	const entry = (strings: string, times = "") => `<Entry><UUID>e</UUID>${times}${strings}<History><Entry>${string("Title", "Old")}</Entry></History></Entry>`;
	const keepass = `<?xml version="1.0" encoding="utf-8" standalone="yes"?>
<KeePassFile>
	<Meta><Generator>KeePass</Generator><RecycleBinUUID>BIN</RecycleBinUUID></Meta>
	<Root>
		<Group>
			<UUID>ROOT</UUID><Name>Database</Name>
			${entry(
				string("Title", "Passky") +
					string("UserName", "ana") +
					string("Password", "s&amp;cret12", true) +
					string("URL", "https://passky.org") +
					string("Notes", "line 1\nline 2") +
					string("PIN", "1234", true) +
					string("TimeOtp-Secret-Base32", "JBSWY3DPEHPK3PXP") +
					string("TimeOtp-Period", "60"),
				"<Times><CreationTime>2023-05-02T08:55:14Z</CreationTime><LastModificationTime>2024-01-01T10:00:00Z</LastModificationTime></Times>",
			)}
			<Group>
				<UUID>G1</UUID><Name>Work</Name>
				<Group>
					<UUID>G2</UUID><Name>Servers</Name>
					${entry(string("Title", "Burrowgate") + string("UserName", "root") + string("Password", "secret34") + string("URL", "https://burrowgate.org") + string("TOTP Seed", "JBSWY3DPEHPK3PXP") + string("TOTP Settings", "30;8"))}
					${entry(string("Title", "Wi-Fi code") + string("Notes", "<![CDATA[guest & home]]>"))}
				</Group>
			</Group>
			<Group>
				<UUID>BIN</UUID><Name>Recycle Bin</Name>
				${entry(string("Title", "Deleted") + string("UserName", "old") + string("Password", "secret56"))}
			</Group>
		</Group>
	</Root>
</KeePassFile>`;

	test("reads entries with their groups, dates, one-time codes and extra fields", () => {
		const [passky, burrowgate] = importEntries("keepass", keepass).entries;

		expect(passky).toMatchObject({
			website: "passky.org",
			username: "ana",
			password: "s&cret12",
			folder: "",
			message: "line 1\nline 2",
			data: JSON.stringify({ name: "Passky", fields: [{ name: "PIN", value: "1234", hidden: true }] }),
			otp: "otpauth://totp/?secret=JBSWY3DPEHPK3PXP&period=60&digits=6&algorithm=SHA1",
			createdAt: "2023-05-02T08:55:14.000Z",
			updatedAt: "2024-01-01T10:00:00.000Z",
		});
		expect(burrowgate).toMatchObject({ folder: "Work/Servers", otp: "otpauth://totp/?secret=JBSWY3DPEHPK3PXP&period=30&digits=8&algorithm=SHA1" });
	});

	test("keeps notes, leaves out the recycle bin and old versions", () => {
		const { entries } = importEntries("keepass", keepass);

		expect(entries.map((item) => item.website)).toEqual(["passky.org", "burrowgate.org", "Wi-Fi code"]);
		expect(readNote(entries[2]!.data)).toBe("guest & home");
	});

	test("refuses files that are not KeePass XML", () => {
		expect(() => importEntries("keepass", "<html><body/></html>")).toThrow(ImportError);
		expect(() => importEntries("keepass", '<!DOCTYPE KeePassFile [<!ENTITY a "b">]><KeePassFile/>')).toThrow(ImportError);
	});
});

describe("Kaspersky", () => {
	const kaspersky = `\ufeffWebsites

Website name: Passky
Website URL: https://passky.org
Login name: Work
Login: ana
Password: secret12
Comment: first line
Password: still the comment

---

Applications

Application: Burrowgate
Login name:
Login: ana
Password: secret34
Comment:

---

Notes

Name: Recovery codes
Text: line 1
Login: not a login

---
`;

	test("reads websites, applications and notes", () => {
		const [website, app, note] = importEntries("kaspersky", kaspersky).entries;

		expect(website).toMatchObject({ website: "passky.org", username: "ana", password: "secret12", message: "first line\nPassword: still the comment" });
		expect(JSON.parse(website!.data).name).toBe("Passky: Work");
		expect(app).toMatchObject({ website: "Burrowgate", username: "ana", password: "secret34" });
		expect(note).toMatchObject({ kind: "note", website: "Recovery codes" });
		expect(readNote(note!.data)).toBe("line 1\nLogin: not a login");
	});

	test("refuses other text files", () => {
		expect(() => importEntries("kaspersky", "just some text")).toThrow(ImportError);
	});
});

describe("Other (CSV)", () => {
	const read = (rows: string[]) => importEntries("csv", rows.join("\n"));

	test.each([
		["Buttercup", ["!group_id,!group_name,title,username,password,URL,id", "1,Work,Passky,ana,secret12,https://passky.org,x"], { folder: "Work" }],
		[
			"Codebook",
			["Category,Favorite,Entry,Note,Username,Password,Website,TOTP", "Work,True,Passky,hello,ana,secret12,https://passky.org,JBSWY3DPEHPK3PXP"],
			{ folder: "Work", favorite: true, message: "hello", otp: "JBSWY3DPEHPK3PXP" },
		],
		[
			"Myki",
			["nickname,url,username,password,additionalInfo,twofaSecret,status,tags", "Passky,passky.org,ana,secret12,hello,JBSWY3DPEHPK3PXP,active,"],
			{ message: "hello", otp: "JBSWY3DPEHPK3PXP" },
		],
		["Passpack", ["Entry Name,User ID,Password,URL,Tags,Notes", "Passky,ana,secret12,https://passky.org,,hello"], { message: "hello" }],
		["Encryptr", ["Entry Type,Label,Username,Password,Site URL,Notes", "Password,Passky,ana,secret12,https://passky.org,hello"], { message: "hello" }],
		["Blur", ["domain,email,username,password,label", "passky.org,ana,,secret12,Passky"], {}],
		[
			"True Key",
			["kind,name,url,login,password,memo,favorite", "login,Passky,https://passky.org,ana,secret12,hello,true"],
			{ message: "hello", favorite: true },
		],
	] as const)("reads %s", (_name, rows, extra) => {
		const { entries, skipped } = read([...rows]);

		expect(skipped).toEqual([]);
		expect(entries[0]).toMatchObject({ website: "passky.org", username: "ana", password: "secret12", ...extra });
	});

	test("reads Zoho Vault, which keeps the username and password in one cell", () => {
		const [entry] = read([
			'"Password Name","Description","Password URL","SecretData","Notes","CustomData","Tags","Classification","Favorite","TOTP","Folder Name"',
			'Passky,,https://passky.org,"SecretType:Web Account\nUser Name:ana\nPassword:secret12\n",hello,"PIN:1234",,E,1,JBSWY3DPEHPK3PXP,Work',
		]).entries;

		expect(entry).toMatchObject({
			website: "passky.org",
			username: "ana",
			password: "secret12",
			message: "hello",
			data: JSON.stringify({ name: "Passky", fields: [{ name: "PIN", value: "1234", hidden: true }] }),
			folder: "Work",
			favorite: true,
			otp: "JBSWY3DPEHPK3PXP",
		});
	});

	test("notices exports from managers that have their own tile, so their cards and notes still come in", () => {
		const lastPass = read([
			"url,username,password,totp,extra,name,grouping,fav",
			'http://sn,,,,"NoteType:Credit Card\nName on Card:Ana\nNumber:4242424242424242\nExpiration Date:March,2028",Card,,0',
		]);
		const bitwarden = read([
			"folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp",
			",,note,Codes,my codes,,0,,,,",
		]);
		const roboForm = read([
			"Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2",
			'Passky,https://passky.org,https://passky.org,\'@ana,secret12,,/Work,"TOTP KEY$,,,txt,JBSWY3DPEHPK3PXP"',
		]);

		expect(lastPass.entries[0]).toMatchObject({ kind: "card" });
		expect(bitwarden.entries[0]).toMatchObject({ kind: "note", website: "Codes" });
		expect(roboForm.entries[0]).toMatchObject({ username: "@ana", folder: "Work", otp: "JBSWY3DPEHPK3PXP" });
	});

	test("refuses files without a header it can read", () => {
		expect(() => read(["Passky,ana,secret12", "Burrowgate,ana,secret34"])).toThrow(ImportError);
		expect(() => read(["just some text"])).toThrow(ImportError);
	});
});

describe("hostile files", () => {
	test("a huge Apple title made to slow down matching is read quickly", () => {
		const title = " (".repeat(200_000) + "x";
		const started = performance.now();
		const { entries } = importEntries("apple", `Title,URL,Username,Password\n"${title}",https://passky.org,ana,secret12`);

		expect(entries).toHaveLength(1);
		expect(performance.now() - started).toBeLessThan(1000);
	});

	test("folder names lose characters that reverse or hide text", () => {
		const { entries } = importEntries("csv", "name,url,username,password,folder\nPasskey,https://passky.org,ana,secret12,\u202eslaicnaniF\u202c\u200b");

		expect(entries[0]!.folder).toBe("slaicnaniF");
	});

	test("websites that are scripts never become links", () => {
		const { entries } = importEntries("csv", "name,url,username,password\nX,javascript:alert(1),ana,secret12");

		expect(websiteUrl(entries[0]!.website)).toBeNull();
	});
});
