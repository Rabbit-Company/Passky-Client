import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { emptyEntry, type StoredEntry } from "@rabbit-company/passky-api";

import { register } from "../src/core/connect.ts";
import { countryCode, countryCodes, countryName } from "../src/core/countries.ts";
import { customFields } from "../src/core/custom-fields.ts";
import { exportEntries, type ExportFormat } from "../src/core/exporters.ts";
import { identityData, normalizeDate, readIdentity, splitName, withIdentityKind, type IdentityData } from "../src/core/identities.ts";
import { importEntries, type ImportFormat } from "../src/core/importers.ts";
import { KdfPins } from "../src/core/kdf-pins.ts";
import { searchEntries } from "../src/core/search.ts";
import { identityBroker } from "../src/extension/identity-broker.ts";
import { setBrowserHelp } from "../src/extension/browser-help.ts";
import { IDENTITY_FILL, IDENTITY_GET } from "../src/extension/login-assistant.ts";
import { SESSION_KEY } from "../src/platform/extension-api.ts";
import { memoryStore } from "../src/platform/storage.ts";
import { fakeExtension } from "./support/extension.ts";
import { serverMissing, startServer } from "./support/server.ts";

const ana: IdentityData = {
	firstName: "Ana",
	middleName: "Maria",
	lastName: "Novak",
	email: "ana@passky.org",
	phone: "+386 40 123 456",
	company: "Burrowgate",
	address1: "Slovenska cesta 12a",
	address2: "Floor 2",
	city: "Ljubljana",
	state: "Osrednjeslovenska",
	postalCode: "1000",
	country: "SI",
	birthdate: "1990-06-03",
	taxNumber: "TAX-0000",
	nationalId: "NID-0000",
	passport: "PB1234567",
	license: "998877",
};
const home = emptyEntry({ website: "Home", kind: "identity", message: "Ring twice", folder: "Private", data: identityData(ana) });

describe("identity data", () => {
	test("keeps only what is filled in and says what it is", () => {
		expect(JSON.parse(identityData({ firstName: " Ana ", country: "slovenia", birthdate: "1990-02-31" }))).toEqual({
			type: "identity",
			firstName: "Ana",
			country: "SI",
		});
		expect(readIdentity(home.data)).toEqual(ana);
		expect(readIdentity("not json").firstName).toBe("");
		expect(normalizeDate("1990-6-3")).toBe("1990-06-03");
		expect(splitName("Ana Maria Novak")).toEqual({ firstName: "Ana", middleName: "Maria", lastName: "Novak" });
		expect(splitName("Ana")).toEqual({ firstName: "Ana", middleName: "", lastName: "" });
	});

	test("understands countries by code and by name", () => {
		expect(["si", "SVN", "Slovenija", "Slowenien", "USA", "Czech Republic", "Österreich"].map(countryCode)).toEqual(["SI", "SI", "SI", "SI", "US", "CZ", "AT"]);
		expect(countryCode("Atlantis")).toBe("Atlantis");
		expect(countryName("SI", "de")).toBe("Slowenien");
		// Every name leads back to its own country.
		expect(countryCodes.filter((code) => countryCode(countryName(code, "en")) !== code)).toEqual([]);
	});

	test("turns back an identity that an older Passky saved as a login", () => {
		expect(withIdentityKind({ ...home, kind: "login" })).toMatchObject({ kind: "identity" });
		const login = emptyEntry({ website: "passky.org", username: "ana", password: "Secret-1", data: JSON.stringify({ name: "My identity" }) });
		expect(withIdentityKind(login)).toBe(login);
	});

	test("is found by name and place but not by document number", () => {
		const entries = [{ ...home, id: 1 }] as StoredEntry[];
		for (const query of ["novak", "ljubljana", "ring twice", "slovenska 1000"]) expect(searchEntries(entries, query)).toHaveLength(1);
		for (const query of ["TAX-0000", "NID-0000", "PB1234567", "998877", "1990-06"]) expect(searchEntries(entries, query)).toHaveLength(0);
	});
});

describe("identities in other files", () => {
	test("keeps an ordinary note that starts like an identity field", () => {
		const entry = emptyEntry({ website: "Home", kind: "identity", message: "Company: Picnic", data: identityData({ firstName: "Ana" }) });
		const file = exportEntries("nordpass", [entry]);
		expect(importEntries("nordpass", file.content).entries[0]!.message).toBe("Company: Picnic");
	});

	test.each([
		["passky", {}],
		["bitwarden", {}],
		["lastpass", {}],
		["nordpass", {}],
	] as [Exclude<ExportFormat, "passky-backup"> & ImportFormat, Partial<IdentityData>][])("survive a trip through %s", (format, lost) => {
		const { entries, skipped } = importEntries(format, exportEntries(format, [home]).content);
		expect(skipped).toEqual([]);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({ kind: "identity", website: "Home", folder: "Private" });
		expect(readIdentity(entries[0]!.data)).toEqual({ ...ana, ...lost });
		expect(entries[0]!.message).toBe("Ring twice");
		for (const value of [ana.taxNumber, ana.nationalId, ana.passport, ana.license]) {
			expect(entries[0]!.message).not.toContain(value);
			expect(searchEntries([{ ...entries[0]!, id: 1 }], value)).toEqual([]);
		}
	});

	test("keep what Passky has no field for when they come from Bitwarden and LastPass", () => {
		const bitwarden = importEntries(
			"bitwarden",
			JSON.stringify({
				encrypted: false,
				items: [
					{
						type: 4,
						name: "Me",
						notes: "Old",
						fields: [{ name: "Shoe size", value: "39", type: 0 }],
						identity: {
							title: "Ms",
							firstName: "Ana",
							address1: "A 1",
							address2: "B",
							address3: "C",
							country: "Slovenia",
							username: "ananovak",
							ssn: "NID-0000",
						},
					},
				],
			}),
		).entries[0]!;
		expect(bitwarden.message).toBe("Old");
		expect(customFields(bitwarden.data).map(({ name, value }) => [name, value])).toEqual([
			["Title", "Ms"],
			["Username", "ananovak"],
			["Shoe size", "39"],
		]);
		expect(readIdentity(bitwarden.data)).toMatchObject({ address2: "B, C", country: "SI", nationalId: "NID-0000" });

		const note = `NoteType:Address\nLanguage:en-US\nFirst Name:Ana\nBirthday:June,3,1990\nPhone:{"num":"40123456","ext":"","cc3l":"SVN"}\nMobile Phone:{"num":"41999888","ext":"7","cc3l":"SVN"}\nNotes:First\nSecond`;
		const csv = `url,username,password,totp,extra,name,grouping,fav\nhttp://sn,,,,"${note.replaceAll('"', '""')}",Me,,0`;
		const lastPass = importEntries("lastpass", csv).entries[0]!;
		expect(readIdentity(lastPass.data)).toMatchObject({ firstName: "Ana", birthdate: "1990-06-03", phone: "40123456" });
		expect(lastPass.message).toBe("First\nSecond");
		expect(customFields(lastPass.data)).toEqual([{ name: "Mobile Phone", value: "41999888 7", hidden: false }]);
	});

	test("come in from Proton Pass with the fields Passky does not have as custom fields", () => {
		const content = {
			fullName: "Ana Novak",
			email: "ana@passky.org",
			phoneNumber: "40123456",
			birthdate: "3 June",
			gender: "F",
			streetAddress: "A 1",
			countryOrRegion: "Slovenia",
			organization: "Burrowgate",
			company: "Passky",
			passportNumber: "PB1",
			extraPersonalDetails: [{ fieldName: "Nickname", type: "text", data: { content: "Ani" } }],
		};
		const item = { state: 1, data: { type: "identity", metadata: { name: "Me", note: "Old" }, extraFields: [], content } };
		const entry = importEntries("protonpass", JSON.stringify({ encrypted: false, vaults: { a: { name: "Personal", items: [item] } } })).entries[0]!;
		expect(entry).toMatchObject({ kind: "identity", website: "Me" });
		expect(readIdentity(entry.data)).toMatchObject({
			firstName: "Ana",
			lastName: "Novak",
			address1: "A 1",
			country: "SI",
			company: "Burrowgate",
			passport: "PB1",
		});
		expect(entry.message).toBe("Old");
		expect(
			customFields(entry.data)
				.map(({ name, value }) => `${name}: ${value}`)
				.sort(),
		).toEqual(["Birthdate: 3 June", "Company: Passky", "Gender: F", "Nickname: Ani"]);
	});
});

describe.skipIf(serverMissing)("identities on a server", () => {
	let server: Awaited<ReturnType<typeof startServer>>;
	beforeAll(async () => void (server = await startServer()));
	afterAll(() => server.stop());
	const open = (name: string) =>
		register(
			server.url,
			name,
			`${name}@example.com`,
			"correct horse battery staple",
			{ pins: new KdfPins(memoryStore()), securityKeys: null },
			{ memory: 19_456, iterations: 2, parallelism: 1 },
		);

	test("are read as identities after an older Passky saved them as logins, and newer types stay as they are", async () => {
		const account = await open("identityold");
		await account.import([
			{ ...home, kind: "login", username: "ana", password: "Secret-1" },
			emptyEntry({ website: "Home Wi-Fi", kind: "wifi-network", data: "{}" }),
		]);
		expect(account.entries.map((entry) => [entry.website, entry.kind])).toEqual([
			["Home", "identity"],
			["Home Wi-Fi", "wifi-network"],
		]);
		await account.setFavorite(account.entries[1]!.id, true);
		expect(account.entries[0]).toMatchObject({ website: "Home Wi-Fi", kind: "wifi-network", favorite: true });
	});

	test("are offered to a page and filled without document numbers", async () => {
		const account = await open("identityfill");
		await account.add(home);
		const fake = fakeExtension();
		const send = (message: object) => fake.api.runtime.sendMessage(message);
		fake.setSender({ id: "passky-id", url: "https://shop.example.com/checkout", tab: { id: 8, url: "https://shop.example.com/checkout" } });
		identityBroker(fake.api);
		expect(await send({ type: IDENTITY_GET })).toEqual([]);

		fake.session.set(SESSION_KEY, { snapshot: account.snapshot(), lockAt: Date.now() + 60_000 });
		const id = account.entries[0]!.id;
		expect(await send({ type: IDENTITY_GET })).toEqual([{ id, title: "Home", detail: "Ana Maria Novak, Slovenska cesta 12a, Ljubljana" }]);
		expect(await send({ type: IDENTITY_FILL, id: 999_999 })).toBe(false);
		expect(await send({ type: IDENTITY_FILL, id })).toBe(true);
		expect(fake.injected).toHaveLength(1);
		expect(fake.injected[0]!.args).toMatchObject([{ firstName: "Ana", country: "SI" }, "shop.example.com"]);
		expect(JSON.stringify(fake.injected[0]!.args)).not.toMatch(/TAX-0000|NID-0000|PB1234567|998877/);

		await setBrowserHelp(fake.api, "suggestIdentities", false);
		expect(await send({ type: IDENTITY_GET })).toBeNull();
		expect(await send({ type: IDENTITY_FILL, id })).toBeNull();
		fake.setSender({ id: "passky-id", url: "http://shop.example.com/checkout", tab: { id: 8, url: "http://shop.example.com/checkout" } });
		expect(await send({ type: IDENTITY_GET })).toBeNull();
	});
});
