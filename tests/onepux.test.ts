import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { customFields } from "../src/core/custom-fields.ts";
import { readIdentity } from "../src/core/identities.ts";
import { ImportError, importFile } from "../src/core/importers.ts";
import { MAX_ZIP_ENTRY, ZipError, readZipEntry } from "../src/core/zip.ts";

const zip = Bun.which("zip");
let folder = "";

const seconds = (iso: string) => Date.parse(iso) / 1000;

const exportData = {
	accounts: [
		{
			attrs: { accountName: "Ana", email: "ana@example.com" },
			vaults: [
				{
					attrs: { uuid: "v1", name: "Personal" },
					items: [
						{
							uuid: "i1",
							favIndex: 1,
							createdAt: seconds("2019-03-01T10:00:00Z"),
							updatedAt: seconds("2023-05-01T10:00:00Z"),
							state: "active",
							categoryUuid: "001",
							details: {
								loginFields: [
									{
										value: "ana@example.com",
										name: "username",
										fieldType: "E",
										designation: "username",
									},
									{
										value: "Secret-GitHub-1",
										name: "password",
										fieldType: "P",
										designation: "password",
									},
								],
								notesPlain: "Work account",
								sections: [
									{
										title: "",
										name: "otp",
										fields: [
											{
												title: "one-time password",
												id: "TOTP_1",
												value: {
													totp: "otpauth://totp/GitHub:ana?secret=JBSWY3DPEHPK3PXP",
												},
											},
										],
									},
								],
								passwordHistory: [
									{ value: "Old-1", time: seconds("2020-01-01T00:00:00Z") },
									{ value: "Old-2", time: seconds("2021-06-01T00:00:00Z") },
								],
							},
							overview: {
								title: "GitHub",
								url: "https://burrowgate.org/login",
								urls: [{ label: "", url: "https://burrowgate.org/login" }],
								tags: ["Code"],
							},
						},
						{
							uuid: "i2",
							createdAt: seconds("2022-01-01T00:00:00Z"),
							updatedAt: seconds("2022-01-01T00:00:00Z"),
							state: "active",
							categoryUuid: "005",
							details: { password: "Router-Password-9", sections: [] },
							overview: { title: "Router", url: "http://192.168.1.1" },
						},
						{
							uuid: "i3",
							state: "active",
							categoryUuid: "003",
							details: { notesPlain: "Just a note" },
							overview: { title: "Note" },
						},
						{
							uuid: "i4",
							state: "deleted",
							categoryUuid: "001",
							details: { loginFields: [] },
							overview: { title: "Gone", url: "https://gone.example" },
						},
					],
				},
				{
					attrs: { uuid: "v2", name: "Work" },
					items: [
						{
							uuid: "i5",
							createdAt: seconds("2024-04-04T00:00:00Z"),
							updatedAt: seconds("2024-04-04T00:00:00Z"),
							state: "archived",
							categoryUuid: "114",
							details: {
								sections: [
									{
										fields: [
											{
												title: "private key",
												id: "private_key",
												value: {
													sshKey: {
														privateKey: "-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----",
														metadata: {
															publicKey: "ssh-ed25519 AAAAC3Nza deploy",
															fingerprint: "SHA256:abc",
															keyType: "ed25519",
														},
													},
												},
											},
										],
									},
								],
							},
							overview: { title: "Deploy key" },
						},
					],
				},
			],
		},
	],
};

function archive(name: string, files: Record<string, string | Uint8Array>, level = "-6"): Blob {
	const directory = mkdtempSync(join(folder, "1pux-"));
	for (const [file, content] of Object.entries(files)) writeFileSync(join(directory, file), content);
	const result = Bun.spawnSync([zip!, "-q", level, join(directory, name), ...Object.keys(files)], { cwd: directory });
	if (result.exitCode !== 0) throw new Error(result.stderr.toString());
	return new Blob([readFileSync(join(directory, name))]);
}

beforeAll(() => {
	folder = mkdtempSync(join(tmpdir(), "passky-1pux-"));
});

afterAll(() => {
	rmSync(folder, { recursive: true, force: true });
});

describe.skipIf(!zip)("1Password .1pux files", () => {
	test("import logins, notes and SSH keys with their dates, folders and codes", async () => {
		const { entries, skipped } = await importFile(
			"onepassword",
			archive("export.1pux", {
				"export.data": JSON.stringify(exportData),
				"export.attributes": "{}",
			}),
		);

		expect(entries.map((entry) => `${entry.kind} ${entry.website}`)).toEqual(["login burrowgate.org/login", "note Note", "ssh-key Deploy key"]);
		expect(skipped).toHaveLength(1);
		expect(JSON.parse(entries[1]!.data)).toEqual({ text: "Just a note" });

		expect(entries[0]).toMatchObject({
			username: "ana@example.com",
			password: "Secret-GitHub-1",
			message: "Work account",
			otp: "otpauth://totp/GitHub:ana?secret=JBSWY3DPEHPK3PXP",
			folder: "Code",
			favorite: true,
			createdAt: "2019-03-01T10:00:00.000Z",
			updatedAt: "2023-05-01T10:00:00.000Z",
			passwordChangedAt: "2021-06-01T00:00:00.000Z",
		});
		expect(entries[2]).toMatchObject({
			folder: "Work",
			createdAt: "2024-04-04T00:00:00.000Z",
		});
		expect(JSON.parse(entries[2]!.data)).toEqual({
			publicKey: "ssh-ed25519 AAAAC3Nza deploy",
			privateKey: "-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----",
		});
	});

	test("import credit cards with their expiry and PIN", async () => {
		const card = {
			uuid: "c1",
			state: "active",
			categoryUuid: "002",
			createdAt: seconds("2023-03-03T00:00:00Z"),
			updatedAt: seconds("2023-03-03T00:00:00Z"),
			details: {
				sections: [
					{
						fields: [
							{ id: "cardholder", value: { string: "Ana Novak" } },
							{ id: "type", value: { creditCardType: "visa" } },
							{ id: "ccnum", value: { creditCardNumber: "4242424242424242" } },
							{ id: "cvv", value: { concealed: "321" } },
							{ id: "expiry", value: { monthYear: 202812 } },
							{ id: "pin", value: { concealed: "9876" } },
						],
					},
				],
			},
			overview: { title: "Travel card" },
		};
		const data = {
			accounts: [{ attrs: {}, vaults: [{ attrs: { name: "Personal" }, items: [card] }] }],
		};
		const { entries } = await importFile("onepassword", archive("cards.1pux", { "export.data": JSON.stringify(data) }));

		expect(entries[0]).toMatchObject({
			website: "Travel card",
			kind: "card",
			createdAt: "2023-03-03T00:00:00.000Z",
		});
		expect(JSON.parse(entries[0]!.data)).toEqual({
			cardholder: "Ana Novak",
			number: "4242424242424242",
			expMonth: "12",
			expYear: "2028",
			cvv: "321",
			pin: "9876",
		});
	});

	test("import identities with their address", async () => {
		const field = (id: string, title: string, value: object) => ({ id, title, value });
		const sections = [
			{
				fields: [
					field("firstname", "first name", { string: "Ana" }),
					field("lastname", "last name", { string: "Novak" }),
					field("birthdate", "birth date", { date: Date.UTC(1990, 5, 3, 12) / 1000 }),
					field("jobtitle", "job title", { string: "Engineer" }),
					field("address", "address", { address: { street: "A 1", city: "Ljubljana", zip: "1000", state: "", country: "si" } }),
					field("defphone", "default phone", { phone: "40123456" }),
					field("email", "email", { email: { email_address: "ana@passky.org", provider: null } }),
				],
			},
		];
		const file = {
			accounts: [{ vaults: [{ attrs: {}, items: [{ categoryUuid: "004", state: "active", overview: { title: "Me" }, details: { sections } }] }] }],
		};
		const entry = (await importFile("onepassword", archive("identity.1pux", { "export.data": JSON.stringify(file) }))).entries[0]!;
		expect(entry).toMatchObject({ kind: "identity", website: "Me", message: "" });
		expect(customFields(entry.data)).toEqual([{ name: "job title", value: "Engineer", hidden: false }]);
		expect(readIdentity(entry.data)).toMatchObject({
			firstName: "Ana",
			lastName: "Novak",
			birthdate: "1990-06-03",
			address1: "A 1",
			city: "Ljubljana",
			postalCode: "1000",
			country: "SI",
			phone: "40123456",
			email: "ana@passky.org",
		});
	});

	test("read archives without compression too", async () => {
		const { entries } = await importFile("onepassword", archive("stored.1pux", { "export.data": JSON.stringify(exportData) }, "-0"));
		expect(entries).toHaveLength(3);
	});

	test("refuse damaged archives and archives without vault data", async () => {
		const good = new Uint8Array(
			await archive("good.1pux", {
				"export.data": JSON.stringify(exportData),
			}).arrayBuffer(),
		);
		const cut = good.slice(0, Math.floor(good.length / 2));
		await expect(importFile("onepassword", new Blob([cut]))).rejects.toBeInstanceOf(ImportError);
		await expect(importFile("onepassword", archive("other.1pux", { "notes.txt": "hello" }))).rejects.toBeInstanceOf(ImportError);
	});

	test("refuse a zip bomb before unpacking it", async () => {
		const huge = new Uint8Array(MAX_ZIP_ENTRY + 1024);
		const bomb = new Uint8Array(await archive("bomb.1pux", { "export.data": huge }, "-9").arrayBuffer());
		expect(bomb.length).toBeLessThan(1024 * 1024);
		await expect(readZipEntry(bomb, "export.data")).rejects.toMatchObject({
			reason: "too-large",
		} satisfies Partial<ZipError>);
	});

	test("still read 1Password CSV files", async () => {
		const csv = "Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\nGitHub,https://burrowgate.org,ana,Secret-1,,true,false,,\n";
		const { entries } = await importFile("onepassword", new Blob([csv]));
		expect(entries[0]).toMatchObject({
			website: "burrowgate.org",
			username: "ana",
			password: "Secret-1",
		});
	});
});
