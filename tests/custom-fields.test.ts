import { describe, expect, test } from "bun:test";
import { emptyEntry, type Entry, type StoredEntry } from "@rabbit-company/passky-api";

import { cardData, noteData, readCard, readNote } from "../src/core/cards.ts";
import { customFields, fieldsInNote, soundsSecret, withCustomFields, type CustomField } from "../src/core/custom-fields.ts";
import { exportCannotKeepHiddenFields, exportEntries } from "../src/core/exporters.ts";
import { identityData, readIdentity } from "../src/core/identities.ts";
import { identityFill } from "../src/core/identity-fill.ts";
import { importEntries } from "../src/core/importers.ts";
import { loginApps } from "../src/core/login-apps.ts";
import { loginName } from "../src/core/login-name.ts";
import { searchEntries } from "../src/core/search.ts";

const fields: CustomField[] = [
	{ name: "Member number", value: "M-4821", hidden: false },
	{ name: "Door code", value: "7395", hidden: true },
];

const login = emptyEntry({
	website: "passky.org",
	username: "ana",
	password: "Secret-1",
	data: withCustomFields('{"name":"Passky","apps":["org.passky.app"]}', fields),
});
const note = emptyEntry({ website: "Alarm", kind: "note", data: withCustomFields(noteData("Back door"), fields) });
const card = emptyEntry({
	website: "Visa",
	kind: "card",
	data: withCustomFields(cardData({ ...readCard(""), number: "4242424242424242", pin: "9876" }), fields),
});
const identity = emptyEntry({
	website: "Home",
	kind: "identity",
	data: withCustomFields(identityData({ firstName: "Ana", birthdate: "1990-06-03", taxNumber: "TAX-0000" }), fields),
});
const stored = (entry: Entry, id: number) => ({ ...entry, id }) as StoredEntry;

describe("custom fields", () => {
	test("are kept next to what the item already holds", () => {
		expect(customFields(login.data)).toEqual(fields);
		expect(loginName(login)).toBe("Passky");
		expect(loginApps(login.data)).toEqual(["org.passky.app"]);
		expect(readNote(note.data)).toBe("Back door");
		expect(readCard(card.data)).toMatchObject({ number: "4242424242424242", pin: "9876" });
		expect(readIdentity(identity.data)).toMatchObject({ firstName: "Ana", taxNumber: "TAX-0000" });
	});

	test("leave the data as it was once they are all removed", () => {
		expect(withCustomFields(login.data, [])).toBe('{"name":"Passky","apps":["org.passky.app"]}');
		expect(withCustomFields(withCustomFields("", fields), [])).toBe("");
		expect(withCustomFields("", [])).toBe("");
	});

	test("ignore data that is broken", () => {
		for (const data of ["", "no json", "[]", '{"fields":"x"}', '{"fields":[null,1,{"name":"a"},{"name":1,"value":"b"}]}'])
			expect(customFields(data)).toEqual([]);
	});

	test("keep their type, unless the value does not fit it", () => {
		const typed: CustomField[] = [
			{ name: "Renewal", value: "2030-01-31", hidden: false, type: "date" },
			{ name: "Codes", value: "one line", hidden: true, type: "multiline" },
		];
		expect(customFields(withCustomFields("", typed))).toEqual(typed);
		const broken = {
			fields: [
				{ name: "A", value: "soon", type: "date" },
				{ name: "B", value: "x", type: "color" },
				{ name: "C", value: "1\n2" },
			],
		};
		expect(customFields(JSON.stringify(broken)).map(({ type }) => type)).toEqual([undefined, undefined, "multiline"]);
	});

	test("are found by their name and visible value, never by a hidden value", () => {
		for (const entry of [login, note, card, identity]) {
			const found = (query: string) => searchEntries([stored(entry, 1)], query).length;
			expect(found("member number")).toBe(1);
			expect(found("M-4821")).toBe(1);
			expect(found("door code")).toBe(1);
			expect(found("7395")).toBe(0);
		}
	});

	test("are never part of what fills a website", () => {
		expect(JSON.stringify(identityFill(identity.data))).not.toMatch(/M-4821|7395/);
	});

	test("move into the note where there is no place for them", () => {
		const moved = fieldsInNote({ ...login, message: "Main" });
		expect(moved.message).toBe("Main\nMember number: M-4821\nDoor code: 7395");
		expect(customFields(moved.data)).toEqual([]);
		expect(loginName(moved)).toBe("Passky");
	});

	test("are hidden when the name of an imported one sounds secret", () => {
		for (const name of ["PIN", "Password", "Security answer", "API key", "Geslo", "Recovery codes", "Backup codes", "One-time code", "2FA codes"])
			expect(soundsSecret(name)).toBe(true);
		for (const name of ["Opinion", "Member number", "Shipping"]) expect(soundsSecret(name)).toBe(false);
	});
});

describe("custom fields in files", () => {
	test("only blocks hidden fields on items that the format would export", () => {
		const pgp = emptyEntry({ website: "Recovery key", kind: "pgp-key", data: withCustomFields("", fields) });
		expect(exportCannotKeepHiddenFields("keepassxc", [pgp])).toBe(false);
		expect(exportEntries("keepassxc", [pgp]).content).not.toContain("7395");
		expect(exportCannotKeepHiddenFields("bitwarden", [pgp])).toBe(true);
		expect(() => exportEntries("bitwarden", [pgp])).toThrow("This format cannot keep hidden custom fields.");
		expect(exportEntries("passky", [pgp]).content).toContain("7395");
	});

	test.each(["passky", "bitwarden"] as const)("survive a trip through %s for every type", (format) => {
		const { entries, skipped } = importEntries(format, exportEntries(format, [login, note, card, identity]).content);
		expect(skipped).toEqual([]);
		expect(entries.map((entry) => entry.kind)).toEqual(["login", "note", "card", "identity"]);
		for (const entry of entries) expect(customFields(entry.data)).toEqual(fields);
		expect(readCard(entries[2]!.data).pin).toBe("9876");
		expect(readIdentity(entries[3]!.data)).toMatchObject({ birthdate: "1990-06-03", taxNumber: "TAX-0000" });
	});

	test.each(["lastpass", "keepassxc", "nordpass", "keeper", "dashlane"] as const)("block a %s export with hidden fields", (format) => {
		expect(() => exportEntries(format, [login])).toThrow("This format cannot keep hidden custom fields.");
		const visible = {
			...login,
			data: withCustomFields(
				login.data,
				fields.filter((field) => !field.hidden),
			),
		};
		const { content } = exportEntries(format, [visible]);
		expect(content).toContain("Member number: M-4821");
		expect(content).not.toContain("7395");
	});

	test("hides imported recovery codes when the source has no hidden flag", () => {
		const source = { records: [{ title: "Vault", custom_fields: { "$text:Recovery codes": "alpha\nbeta" } }] };
		const [entry] = importEntries("keeper", JSON.stringify(source)).entries;
		expect(customFields(entry!.data)).toEqual([{ name: "Recovery codes", value: "alpha\nbeta", hidden: true, type: "multiline" }]);
		expect(searchEntries([stored(entry!, 1)], "alpha")).toEqual([]);
	});

	test("keep the second field of a name that Passky has a place for", () => {
		const item = { type: 3, name: "Visa", card: { number: "4242424242424242" }, fields: ["1111", "2222"].map((value) => ({ name: "PIN", value, type: 1 })) };
		const [entry] = importEntries("bitwarden", JSON.stringify({ encrypted: false, items: [item] })).entries;
		expect(readCard(entry!.data).pin).toBe("1111");
		expect(customFields(entry!.data)).toEqual([{ name: "PIN", value: "2222", hidden: true }]);
	});

	test("keep several lines and dates when they are imported", () => {
		const values = ["one\ntwo", "2030-01-31", "2030-02-31", "short"];
		const item = {
			type: 1,
			name: "Passky",
			login: { username: "ana", password: "Secret-1", uris: [{ uri: "https://passky.org" }] },
			fields: values.map((value, index) => ({ name: `F${index}`, value, type: 0 })),
		};
		const { entries } = importEntries("bitwarden", JSON.stringify({ encrypted: false, items: [item] }));
		expect(entries[0]!.message).toBe("");
		expect(customFields(entries[0]!.data)).toEqual([
			{ name: "F0", value: "one\ntwo", hidden: false, type: "multiline" },
			{ name: "F1", value: "2030-01-31", hidden: false, type: "date" },
			{ name: "F2", value: "2030-02-31", hidden: false },
			{ name: "F3", value: "short", hidden: false },
		]);
	});

	test("and the note of a login that only holds a passkey go to the passkey", async () => {
		const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
		const key = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64url");
		const credential = {
			credentialId: "b64.AQIDBA",
			keyType: "public-key",
			keyValue: key,
			keyAlgorithm: "ECDSA",
			keyCurve: "P-256",
			rpId: "passky.org",
			userHandle: "AQ",
			userName: "ana",
		};
		const item = {
			type: 1,
			name: "Passky",
			notes: "Main",
			login: { fido2Credentials: [credential] },
			fields: [
				{ name: "Plan", value: "Pro", type: 0 },
				{ name: "PIN", value: "1234", type: 1 },
			],
		};
		const { entries } = importEntries("bitwarden", JSON.stringify({ encrypted: false, items: [item] }));
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({ kind: "passkey", message: "Main" });
		expect(customFields(entries[0]!.data)).toEqual([
			{ name: "Plan", value: "Pro", hidden: false },
			{ name: "PIN", value: "1234", hidden: true },
		]);
		expect(JSON.parse(entries[0]!.data)).toMatchObject({ rpId: "passky.org", privateKey: key });
	});

	test("read the dates of Keeper and Proton Pass", () => {
		// Midnight in Ljubljana and in New York.
		const days = { "$date:Renewal": Date.parse("2030-01-31T00:00:00+01:00"), "$date:Start": Date.parse("2030-01-31T00:00:00-05:00"), "$text:Count": 12 };
		const keeper = importEntries("keeper", JSON.stringify({ records: [{ title: "Club", custom_fields: days }] })).entries[0]!;
		expect(customFields(keeper.data)).toEqual([
			{ name: "Renewal", value: "2030-01-31", hidden: false, type: "date" },
			{ name: "Start", value: "2030-01-31", hidden: false, type: "date" },
			{ name: "Count", value: "12", hidden: false },
		]);
		const extraFields = [{ fieldName: "Renewal", type: "timestamp", data: { timestamp: "2030-01-31T00:00:00.000Z" } }];
		const item = { state: 1, data: { type: "note", metadata: { name: "Club", note: "Text" }, extraFields, content: {} } };
		const proton = importEntries("protonpass", JSON.stringify({ encrypted: false, vaults: { a: { name: "Personal", items: [item] } } })).entries[0]!;
		expect(customFields(proton.data)).toEqual([{ name: "Renewal", value: "2030-01-31", hidden: false, type: "date" }]);
	});

	test("keeps hidden multiline imports out of the note and search", () => {
		const item = {
			type: 1,
			name: "Passky",
			login: { username: "ana", password: "Secret-1", uris: [{ uri: "https://passky.org" }] },
			fields: [
				{ name: "Recovery codes", value: "alpha\nbeta", type: 1 },
				{ name: "API key", value: "gamma\ndelta", type: 1 },
			],
		};
		const { entries } = importEntries("bitwarden", JSON.stringify({ encrypted: false, items: [item] }));
		expect(entries[0]!.message).toBe("");
		expect(customFields(entries[0]!.data)).toEqual([
			{ name: "Recovery codes", value: "alpha\nbeta", hidden: true, type: "multiline" },
			{ name: "API key", value: "gamma\ndelta", hidden: true, type: "multiline" },
		]);
		const saved = stored(entries[0]!, 1);
		expect(searchEntries([saved], "alpha")).toEqual([]);
		expect(searchEntries([saved], "gamma")).toEqual([]);
	});
});
