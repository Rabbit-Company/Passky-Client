import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	DEFAULT_KDF,
	ErrorCode,
	PasskyApiError,
	PasskyServer,
	PasskySession,
	deriveKeys,
	emptyEntry,
	encryptEntry,
	type Entry,
} from "@rabbit-company/passky-api";
import { generateTOTP } from "@rabbit-company/totp";

import { AccountError, sessionRevoked, type Account, type SecurityKeys, type SignInResult } from "../src/core/account.ts";
import { connect, register, restore, signIn } from "../src/core/connect.ts";
import { lockedSnapshot, snapshotKeys } from "../src/core/snapshot-lock.ts";
import type { LegacySnapshot, RestSnapshot } from "../src/core/snapshot.ts";
import { KdfPins } from "../src/core/kdf-pins.ts";
import { passwordHistory } from "../src/core/item-history.ts";
import { LegacyAccount } from "../src/core/legacy-account.ts";
import { loginEmail, withLoginAccount } from "../src/core/login-email.ts";
import { RestAccount, supportsSharingV2 } from "../src/core/rest-account.ts";
import { VaultAnchors } from "../src/core/vault-anchors.ts";
import { memoryStore } from "../src/platform/storage.ts";
import { SoftwareAuthenticator } from "./support/authenticator.ts";
import { serverMissing, startServer } from "./support/server.ts";

const fast = { memory: 19_456, iterations: 2, parallelism: 1 };
const password = "correct horse battery staple";
const entry = (website: string, extra: Partial<Entry> = {}): Entry =>
	emptyEntry({
		website,
		username: "testuser",
		password: `Secret-${website}`,
		...extra,
	});

let server: Awaited<ReturnType<typeof startServer>>;
let counter = 0;

const nextUsername = () => `clientuser${(counter += 1)}`;

type Expected = { legacy: ErrorCode; rest: string };

async function failure(promise: Promise<unknown>): Promise<unknown> {
	return promise.then(
		() => {
			throw new Error("Expected a failure");
		},
		(caught) => caught,
	);
}

async function expectCode(promise: Promise<unknown>, code: ErrorCode | string): Promise<void> {
	const error = (await failure(promise)) as { code: unknown };

	expect(error instanceof AccountError || error instanceof PasskyApiError).toBe(true);
	expect(error.code).toBe(code);
}

function opened(result: SignInResult): Account {
	expect(result.challenge).toBeNull();
	return result.account!;
}

interface Backend {
	name: "legacy" | "rest";
	register(username: string, pins: KdfPins, parameters?: typeof fast): Promise<Account>;
	signIn(username: string, password: string, pins: KdfPins, securityKeys?: SecurityKeys | null): Promise<SignInResult>;
}

const backends: Backend[] = [
	{
		name: "rest",
		register: (username, pins, parameters = fast) =>
			register(server.url, username, `${username}@example.com`, password, { pins, securityKeys: null }, parameters),
		signIn: (username, secret, pins, securityKeys = null) => signIn(server.url, username, secret, { pins, securityKeys }),
	},
	{
		name: "legacy",
		register: (username, pins, parameters = fast) => LegacyAccount.register(server.api, username, `${username}@example.com`, password, pins, parameters),
		signIn: (username, secret, pins) => LegacyAccount.signIn(server.api, username, secret, pins),
	},
];

beforeAll(async () => {
	if (serverMissing) return;
	server = await startServer({
		WEBAUTHN_RP_ID: "vault.passky.org",
		WEBAUTHN_ORIGINS: "https://vault.passky.org",
	});
});

afterAll(async () => {
	if (serverMissing) return;
	await server.stop();
});

for (const backend of backends) {
	const code = (expected: Expected) => expected[backend.name];

	async function registered(pins = new KdfPins(memoryStore())) {
		const username = nextUsername();
		const account = await backend.register(username, pins);

		return { account, username, pins };
	}

	async function legacyAccount(pins = new KdfPins(memoryStore())) {
		const username = nextUsername();
		const keys = await deriveKeys(username, password, null);
		await server.api.createAccount(username, keys.authenticationHash, `${username}@example.com`, null);

		return {
			account: opened(await backend.signIn(username, password, pins)),
			username,
			pins,
		};
	}

	describe.skipIf(serverMissing)(`${backend.name} API`, () => {
		describe("registering and signing in", () => {
			test("creates an account with the new key derivation and remembers it", async () => {
				const { account, username, pins } = await registered();

				expect(account).toBeInstanceOf(backend.name === "rest" ? RestAccount : LegacyAccount);
				expect(account.usesLegacySecurity).toBe(false);
				expect(account.entries).toEqual([]);
				expect(account.server).toBe(server.url);
				expect(await pins.get(server.url, username)).toStartWith("$argon2id$v=19$m=19456,t=2,p=1$");
			});

			test("signs in with any letter case in the username", async () => {
				const { username, pins } = await registered();

				expect(opened(await backend.signIn(`  ${username.toUpperCase()} `, password, pins)).username).toBe(username);
			});

			test("reports a wrong password", async () => {
				const { username, pins } = await registered();

				await expectCode(
					backend.signIn(username, "wrong password here", pins),
					code({
						legacy: ErrorCode.PASSWORD_INCORRECT,
						rest: "INVALID_CREDENTIALS",
					}),
				);
			});

			test("refuses weaker key derivation than the device remembers", async () => {
				const { username, pins } = await registered();
				await pins.set(server.url, username, "$argon2id$v=19$m=262144,t=8,p=4$c29tZXJhbmRvbXNhbHQxMg");

				await expectCode(backend.signIn(username, password, pins), code({ legacy: ErrorCode.KDF_DOWNGRADE, rest: "KDF_DOWNGRADE" }));
			});
		});

		describe("the vault", () => {
			test("remembers when the vault last matched the server, also in a saved copy", async () => {
				const before = Date.now();
				const { account } = await registered();
				const synced = account.syncedAt!;
				expect(synced).toBeGreaterThanOrEqual(before);

				await Bun.sleep(5);
				await account.refresh();
				expect(account.syncedAt!).toBeGreaterThan(synced);

				const snapshot = lockedSnapshot(account.snapshot() as never) as RestSnapshot | LegacySnapshot;
				expect(snapshot.syncedAt).toBe(account.syncedAt!);
				expect((await restore(snapshot, null)).syncedAt).toBe(account.syncedAt);
			});

			test("adds, edits and removes entries and keeps them sorted", async () => {
				const { account } = await registered();

				await account.add(entry("zebra.example"));
				await account.add(entry("Alpha.example"));
				await account.add(entry("mango.example"));
				expect(account.entries.map((stored) => stored.website)).toEqual(["Alpha.example", "mango.example", "zebra.example"]);

				const mango = account.entries[1]!;
				await account.update(mango.id, {
					...mango,
					password: "Changed-Password",
				});
				expect(account.entries.find((stored) => stored.id === mango.id)?.password).toBe("Changed-Password");

				await account.remove(mango.id);
				expect(account.entries.map((stored) => stored.website)).toEqual(["Alpha.example", "zebra.example"]);

				await expectCode(
					account.removeAll("not the password"),
					code({
						legacy: ErrorCode.PASSWORD_INCORRECT,
						rest: "INVALID_PASSWORD",
					}),
				);
				expect(account.entries).toHaveLength(2);
				await account.removeAll(password);
				expect(account.entries).toEqual([]);
			});

			test("imports many entries at once", async () => {
				const { account } = await registered();
				const summary = await account.import(Array.from({ length: 25 }, (_, index) => entry(`site${index}.example`)));

				expect(summary).toEqual({ imported: 25, failed: 0 });
				expect(account.entries).toHaveLength(25);
			});

			test("keeps markup exactly as text", async () => {
				const { account } = await registered();
				const tricky = entry("x'onerror='alert(1)'", {
					username: "<img src=x onerror=\"import('http://127.0.0.1:19000/x')\">",
					message: "<script>alert(1)</script>",
				});

				await account.add(tricky);
				expect(account.entries[0]).toMatchObject(tricky);
			});

			test("refuses entries that are too long before sending them", async () => {
				const { account } = await registered();

				await expect(account.add(entry("x"))).rejects.toThrow();
				expect(account.entries).toEqual([]);
			});

			test("shows entries changed by someone else as damaged", async () => {
				const { account, username } = await registered();
				await account.add(entry("passky.org"));

				const other = await encryptEntry(
					entry("evil.example"),
					(await deriveKeys(username, "another password", "$argon2id$v=19$m=19456,t=2,p=1$c29tZXJhbmRvbXNhbHQxMg")).vaultKey,
				);
				const login = await server.api.getToken(
					username,
					(await deriveKeys(username, password, ((await server.api.getKdf(username)) as { kdf: string }).kdf)).authenticationHash,
				);
				if (login.error !== ErrorCode.SUCCESS) throw new Error("login failed");
				const saved = await server.api.savePassword({ username, token: login.token }, other);
				// A vault with an index only takes changes that update it, so the legacy API is refused.
				if (backend.name === "rest") return expect(saved.error).toBe(37 as ErrorCode);

				await account.refresh();
				expect(account.entries.map((stored) => stored.website)).toEqual(["passky.org"]);
				expect(account.damaged).toHaveLength(1);
			});

			test("reads its own encrypted backups", async () => {
				const { account } = await registered();
				await account.import([entry("one.example", { folder: "Work" }), entry("two.example")]);

				const backup = await account.readBackup(account.encryptedEntries().map(({ id: _, ...row }) => row));
				expect(backup.failed).toBe(0);
				expect(backup.entries.map((plain) => plain.website).sort()).toEqual(["one.example", "two.example"]);
			});
		});

		describe("password history and Recently deleted", () => {
			test("keeps the earlier passwords of a login, newest first, and forgets them on request", async () => {
				const { account } = await registered();
				expect(account.capabilities.entryFields).toBe(true);
				await account.add(entry("history.example", { password: "First-1" }));
				const id = account.entries[0]!.id;

				for (const next of ["Second-2", "Third-3"]) await account.update(id, { ...account.entries[0]!, password: next });
				// Saving data that does not carry the history, as the save offers do, keeps it as well.
				await account.update(id, { ...account.entries[0]!, password: "Fourth-4", data: "" });
				expect(passwordHistory(account.entries[0]!.data).map((old) => old.password)).toEqual(["Third-3", "Second-2", "First-1"]);

				await account.update(id, { ...account.entries[0]!, message: "Only the note changed" });
				expect(passwordHistory(account.entries[0]!.data)).toHaveLength(3);

				await account.clearPasswordHistory(id);
				expect(passwordHistory(account.entries[0]!.data)).toEqual([]);
				expect(account.entries[0]!.password).toBe("Fourth-4");
			});

			test("keeps no history for items that are not logins", async () => {
				const { account } = await registered();
				await account.add(entry("Server key", { kind: "note", username: "", password: "", data: JSON.stringify({ text: "a" }) }));
				const note = account.entries[0]!;

				await account.update(note.id, { ...note, password: "changed" });
				expect(passwordHistory(account.entries[0]!.data)).toEqual([]);
			});

			test("moves items to Recently deleted, where nothing else sees them, and restores them", async () => {
				const { account } = await registered();
				await account.add(entry("keep.example", { folder: "Work", favorite: true }));
				await account.add(entry("bin.example", { folder: "Old" }));
				const bin = account.entries.find((stored) => stored.website === "bin.example")!;

				expect(account.canMoveToDeleted(bin)).toBe(true);
				await account.moveToDeleted(bin.id);
				expect(account.entries.map((stored) => stored.website)).toEqual(["keep.example"]);
				expect(account.deletedEntries.map((stored) => stored.website)).toEqual(["bin.example"]);
				expect(account.folders.map((folder) => folder.name)).toEqual(["Work"]);
				expect(account.storedCount).toBe(2);
				expect(account.encryptedEntries()).toHaveLength(2);

				await account.restoreDeleted(bin.id);
				expect(account.deletedEntries).toEqual([]);
				expect(account.entries.find((stored) => stored.id === bin.id)).toMatchObject({ website: "bin.example", folder: "Old", data: bin.data });
			});

			test("removes items for good after thirty days, and all of them on request", async () => {
				const { account } = await registered();
				await account.import([entry("old.example"), entry("new.example"), entry("live.example")]);
				const of = (website: string) => account.entries.find((stored) => stored.website === website)!.id;
				const now = Date.now();
				await account.moveToDeleted(of("old.example"), now - 31 * 24 * 60 * 60 * 1000);
				await account.moveToDeleted(of("new.example"), now - 24 * 60 * 60 * 1000);
				expect(account.deletedEntries.map((stored) => stored.website)).toEqual(["new.example", "old.example"]);

				expect(await account.removeExpired(now)).toBe(1);
				expect(account.deletedEntries.map((stored) => stored.website)).toEqual(["new.example"]);
				expect(account.storedCount).toBe(2);

				await account.emptyDeleted();
				expect(account.deletedEntries).toEqual([]);
				expect(account.entries.map((stored) => stored.website)).toEqual(["live.example"]);
				expect(account.encryptedEntries()).toHaveLength(1);
			});

			test("sees items another device moved to Recently deleted", async () => {
				const { account, username, pins } = await registered();
				await account.add(entry("shared.example"));
				await account.moveToDeleted(account.entries[0]!.id);

				const other = opened(await backend.signIn(username, password, pins));
				expect(other.entries).toEqual([]);
				expect(other.deletedEntries.map((stored) => stored.website)).toEqual(["shared.example"]);
			});
		});

		describe("folders, favorites and one time passwords", () => {
			test("list folders with counts and sort favorites first", async () => {
				const { account } = await registered();
				expect(account.supportsEntryFields).toBe(true);

				await account.import([
					entry("zebra.example", { folder: "Work" }),
					entry("alpha.example", { folder: "Personal" }),
					entry("mango.example", { folder: "Work", favorite: true }),
					entry("kiwi.example"),
				]);

				expect(account.folders).toEqual([
					{ name: "Personal", count: 1 },
					{ name: "Work", count: 2 },
				]);
				expect(account.entries.map((stored) => stored.website)).toEqual(["mango.example", "alpha.example", "kiwi.example", "zebra.example"]);

				const kiwi = account.entries.find((stored) => stored.website === "kiwi.example")!;
				await account.setFavorite(kiwi.id, true);
				expect(account.entries.slice(0, 2).map((stored) => stored.website)).toEqual(["kiwi.example", "mango.example"]);
			});

			test("rename and remove a folder on every entry in it", async () => {
				const { account } = await registered();
				await account.import([
					entry("one.example", { folder: "Work" }),
					entry("two.example", { folder: "Work", otp: "JBSWY3DPEHPK3PXP" }),
					entry("three.example", { folder: "Home" }),
				]);

				await account.renameFolder("Work", "Job");
				expect(account.folders).toEqual([
					{ name: "Home", count: 1 },
					{ name: "Job", count: 2 },
				]);
				expect(account.entries.find((stored) => stored.website === "two.example")?.otp).toBe("JBSWY3DPEHPK3PXP");

				await account.renameFolder("Job", "");
				expect(account.folders).toEqual([{ name: "Home", count: 1 }]);
				expect(account.entries).toHaveLength(3);
			});

			test("create empty folders that become real once they hold a password", async () => {
				const { account } = await registered();
				await account.add(entry("passky.org"));

				expect(account.createFolder("  Work  ")).toBe("Work");
				expect(account.folders).toEqual([{ name: "Work", count: 0 }]);
				expect(() => account.createFolder("")).toThrow(AccountError);
				expect(() => account.createFolder("x".repeat(65))).toThrow(AccountError);
				expect(() => account.createFolder("Work\nPlay")).toThrow(AccountError);

				await account.moveToFolder(account.entries[0]!.id, "Work");
				expect(account.folders).toEqual([{ name: "Work", count: 1 }]);

				await account.moveToFolder(account.entries[0]!.id, "");
				expect(account.folders).toEqual([]);
			});

			test("move a password between folders without touching other fields", async () => {
				const { account } = await registered();
				await account.add(
					entry("passky.org", {
						folder: "Home",
						favorite: true,
						otp: "JBSWY3DPEHPK3PXP",
						message: "note",
					}),
				);
				const id = account.entries[0]!.id;

				await account.moveToFolder(id, "Work");

				expect(account.entries[0]).toMatchObject({
					id,
					folder: "Work",
					favorite: true,
					otp: "JBSWY3DPEHPK3PXP",
					message: "note",
				});
				await expectCode(account.moveToFolder(99_999, "Work"), ErrorCode.PASSWORD_NOT_OWNED);
			});
		});

		describe("locking", () => {
			test("forgets decrypted entries and needs the master password again", async () => {
				const { account } = await registered();
				await account.add(entry("passky.org"));

				account.lock();
				expect(account.locked).toBe(true);
				expect(account.entries).toEqual([]);
				expect(account.encryptedEntries()).toHaveLength(1);
				await expectCode(account.add(entry("other.example")), code({ legacy: ErrorCode.INVALID_TOKEN, rest: "LOCKED" }));

				expect(await account.unlock("not the password")).toBe(false);
				expect(account.locked).toBe(true);

				expect(await account.unlock(password)).toBe(true);
				expect(account.entries.map((stored) => stored.website)).toEqual(["passky.org"]);
			});

			test("unlocks with the keys saved before locking, also after a restart", async () => {
				const { account } = await registered();
				await account.add(entry("passky.org"));
				const keys = snapshotKeys(account.snapshot());

				account.lock();
				expect(await account.unlockWith(keys)).toBe(true);
				expect(account.entries.map((stored) => stored.website)).toEqual(["passky.org"]);
				await account.add(entry("after.example"));

				account.lock();
				const restarted = await restore(lockedSnapshot(account.snapshot()), null);
				expect(restarted.locked).toBe(true);
				expect(await restarted.unlockWith(keys)).toBe(true);
				expect(restarted.entries.map((stored) => stored.website)).toEqual(["after.example", "passky.org"]);
			});

			test("keeps saved items, their kinds and times when restored", async () => {
				const { account } = await registered();
				if (!account.capabilities.itemTypes) return;
				await account.add(entry("passky.org"));
				await account.add(
					emptyEntry({
						website: "Deploy key",
						kind: "ssh-key",
						data: JSON.stringify({
							publicKey: "ssh-ed25519 AAAA test",
							privateKey: "",
						}),
					}),
				);

				const restored = await restore(account.snapshot(), null);
				const key = restored.entries.find((item) => item.website === "Deploy key")!;
				expect(key.kind).toBe("ssh-key");
				expect(key.data).toContain("ssh-ed25519");
				if (backend.name === "rest") expect(key.createdAt).toBe(account.entries.find((item) => item.website === "Deploy key")!.createdAt);
			});

			test("refuses keys of another account and damaged keys", async () => {
				const { account } = await registered();
				const { account: other } = await registered();
				account.lock();

				expect(await account.unlockWith(snapshotKeys(other.snapshot()))).toBe(false);
				expect(
					await account.unlockWith({
						authenticationHash: "nope",
						vaultKey: { format: "legacy", key: "x" },
					}),
				).toBe(false);
				expect(await account.unlockWith(null)).toBe(false);
				expect(await account.unlockWith("garbage")).toBe(false);
				expect(account.locked).toBe(true);
			});
		});

		describe("security upgrades", () => {
			test("upgrade a legacy account and keep every entry", async () => {
				const { account, username, pins } = await legacyAccount();
				expect(account.usesLegacySecurity).toBe(true);
				expect(await pins.get(server.url, username)).toBeNull();
				await account.import([
					entry("one.example", {
						folder: "Work",
						favorite: true,
						otp: "JBSWY3DPEHPK3PXP",
					}),
					entry("two.example", { message: "č ž 🔑" }),
				]);

				await account.upgradeSecurity(password, "", pins, fast);
				expect(account.locked).toBe(true);
				expect(await pins.get(server.url, username)).not.toBeNull();

				const upgraded = opened(await backend.signIn(username, password, pins));
				expect(upgraded.usesLegacySecurity).toBe(false);
				expect(
					upgraded.entries.map(({ website, message, folder, favorite, otp }) => ({
						website,
						message,
						folder,
						favorite,
						otp,
					})),
				).toEqual([
					{
						website: "one.example",
						message: "",
						folder: "Work",
						favorite: true,
						otp: "JBSWY3DPEHPK3PXP",
					},
					{
						website: "two.example",
						message: "č ž 🔑",
						folder: "",
						favorite: false,
						otp: "",
					},
				]);
			});

			test("change the master password", async () => {
				const { account, username, pins } = await registered();
				await account.add(entry("passky.org"));

				await expectCode(
					account.changeMasterPassword("not the password", "a brand new passphrase", "", pins, fast),
					code({
						legacy: ErrorCode.PASSWORD_INCORRECT,
						rest: "INVALID_PASSWORD",
					}),
				);
				await account.changeMasterPassword(password, "a brand new passphrase", "", pins, { memory: 32_768, iterations: 2, parallelism: 1 });

				await expectCode(
					backend.signIn(username, password, pins),
					code({
						legacy: ErrorCode.PASSWORD_INCORRECT,
						rest: "INVALID_CREDENTIALS",
					}),
				);
				expect(opened(await backend.signIn(username, "a brand new passphrase", pins)).entries[0]?.website).toBe("passky.org");
			});

			test("refuse to change to weaker settings", async () => {
				const { account, pins } = await registered(new KdfPins(memoryStore()));
				await account
					.changeMasterPassword(password, password, "", pins, {
						memory: 32_768,
						iterations: 2,
						parallelism: 1,
					})
					.catch(() => undefined);
				const relocked = opened(await backend.signIn(account.username, password, pins));

				await expectCode(
					relocked.changeMasterPassword(password, "a brand new passphrase", "", pins, fast),
					code({ legacy: ErrorCode.KDF_DOWNGRADE, rest: "KDF_DOWNGRADE" }),
				);
			});
		});

		describe("account settings", () => {
			test("turn the authenticator app on, require it and turn it off", async () => {
				const { account, username, pins } = await registered();
				const setup = await account.startTotp();
				const codes = backend.name === "rest" ? await account.confirmTotp(await generateTOTP(setup.secret)) : setup.backupCodes;

				expect(codes).toHaveLength(10);
				expect(account.profile.totp).toBe(true);

				const challenge = (await backend.signIn(username, password, pins)).challenge!;
				expect(challenge.methods).toMatchObject({
					code: true,
					backupCode: backend.name === "rest",
					securityKey: false,
				});
				await expectCode(
					challenge.code("000000"),
					code({
						legacy: ErrorCode.INVALID_OTP,
						rest: "INVALID_SECOND_FACTOR",
					}),
				);
				if (backend.name === "rest") expect((await challenge.backupCode(codes![0]!)).username).toBe(username);
				else expect((await challenge.code(await generateTOTP(setup.secret))).username).toBe(username);

				await expectCode(
					account.disableTotp("not the password"),
					code({
						legacy: ErrorCode.PASSWORD_INCORRECT,
						rest: "INVALID_PASSWORD",
					}),
				);
				await account.disableTotp(password);
				expect(account.profile.totp).toBe(false);
				opened(await backend.signIn(username, password, pins));
			});

			test("delete the account after confirming the master password", async () => {
				const { account, username, pins } = await registered();

				await expectCode(
					account.deleteAccount(pins, "not the password"),
					code({
						legacy: ErrorCode.PASSWORD_INCORRECT,
						rest: "INVALID_PASSWORD",
					}),
				);
				await account.deleteAccount(pins, password);
				expect(account.locked).toBe(true);
				expect(await pins.get(server.url, username)).toBeNull();
				await expectCode(
					backend.signIn(username, password, pins),
					code({
						legacy: ErrorCode.USER_NOT_FOUND,
						rest: "INVALID_CREDENTIALS",
					}),
				);
			});
		});
	});
}

describe.skipIf(serverMissing)("choosing the API", () => {
	test("uses the REST API on Passky Server 10", async () => {
		expect((await connect(`${server.url}/`)).kind).toBe("rest");
	});

	test("falls back to the legacy API on older servers", async () => {
		const old = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			fetch: async (request) => {
				const url = new URL(request.url);
				if (url.pathname.startsWith("/api/")) return Response.json({ error: 404, info: "Not found" }, { status: 404 });
				const upstream = await fetch(server.url + url.pathname + url.search, {
					method: request.method,
					headers: request.headers,
					body: request.method === "GET" ? undefined : await request.text(),
				});
				return new Response(upstream.body, {
					status: upstream.status,
					headers: upstream.headers,
				});
			},
		});

		try {
			const url = `http://127.0.0.1:${old.port}`;
			const pins = new KdfPins(memoryStore());
			const username = nextUsername();

			expect((await connect(url)).kind).toBe("legacy");
			const account = await register(url, username, `${username}@example.com`, password, { pins, securityKeys: null }, fast);
			expect(account).toBeInstanceOf(LegacyAccount);
			expect(account.capabilities.securityKeys).toBe(false);
		} finally {
			old.stop(true);
		}
	});

	test("reports unreachable servers instead of guessing", async () => {
		await expectCode(connect("http://127.0.0.1:9"), "SERVER_UNREACHABLE");
	});

	test("turns folders off on servers that do not know them", async () => {
		const old = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			fetch: async (request) => {
				if (new URL(request.url).searchParams.get("action") === "getKdf") return Response.json({ error: 401, info: "Action is invalid!" });
				const upstream = await fetch(server.url + new URL(request.url).search, {
					method: request.method,
					headers: request.headers,
					body: request.method === "GET" ? undefined : await request.text(),
				});
				return new Response(upstream.body, {
					status: upstream.status,
					headers: upstream.headers,
				});
			},
		});

		const pins = new KdfPins(memoryStore());
		const username = nextUsername();
		const legacy = await deriveKeys(username, password, null);
		await server.api.createAccount(username, legacy.authenticationHash, `${username}@example.com`, null);

		const account = opened(await LegacyAccount.signIn(new PasskyServer(`http://127.0.0.1:${old.port}`), username, password, pins));
		expect(account.supportsEntryFields).toBe(false);
		old.stop(true);
	});

	test("registers with the original key derivation on servers that do not store settings", async () => {
		const old = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			fetch: async (request) => {
				const url = new URL(request.url);
				const action = url.searchParams.get("action");
				if (url.pathname.startsWith("/api/")) return Response.json({ error: 404, info: "Not found" }, { status: 404 });
				if (action === "getKdf") return Response.json({ error: 401, info: "Action is invalid!" });

				let body = request.method === "GET" ? undefined : await request.text();
				if (action === "createAccount" && body !== undefined) {
					const fields = new URLSearchParams(body);
					fields.delete("kdf");
					body = fields.toString();
				}
				const upstream = await fetch(server.url + url.pathname + url.search, {
					method: request.method,
					headers: request.headers,
					body,
				});
				return new Response(upstream.body, {
					status: upstream.status,
					headers: upstream.headers,
				});
			},
		});

		try {
			const url = `http://127.0.0.1:${old.port}`;
			const pins = new KdfPins(memoryStore());
			const username = nextUsername();

			const created = await register(url, username, `${username}@example.com`, password, { pins, securityKeys: null }, fast);
			expect(created.usesLegacySecurity).toBe(true);
			expect(created.canUpgradeSecurity).toBe(false);
			expect(await pins.get(url, username)).toBeNull();

			const again = opened(
				await signIn(url, username, password, {
					pins: new KdfPins(memoryStore()),
					securityKeys: null,
				}),
			);
			expect(again.username).toBe(username);
		} finally {
			old.stop(true);
		}
	});

	test("uses the default key derivation when nothing else is asked for", async () => {
		const pins = new KdfPins(memoryStore());
		const username = nextUsername();
		await register(server.url, username, `${username}@example.com`, password, {
			pins,
			securityKeys: null,
		});

		expect(await pins.get(server.url, username)).toStartWith(
			`$argon2id$v=19$m=${DEFAULT_KDF.memory},t=${DEFAULT_KDF.iterations},p=${DEFAULT_KDF.parallelism}$`,
		);
	});
});

describe.skipIf(serverMissing)("REST sessions", () => {
	async function restAccount(securityKeys: SecurityKeys | null = null) {
		const pins = new KdfPins(memoryStore());
		const username = nextUsername();
		const account = await register(server.url, username, `${username}@example.com`, password, { pins, securityKeys }, fast);

		return { account, username, pins };
	}

	test("checks vault revisions and manages active sessions", async () => {
		const { account, username, pins } = await restAccount();
		const first = account as RestAccount;
		const second = opened(await signIn(server.url, username, password, { pins, securityKeys: null })) as RestAccount;
		expect(first["session"].deviceBound).toBe(true);
		await first.reportClient("linux", "10.2.0");
		await second.reportClient("android", "10.2.0");
		const checkedAt = Date.now();
		expect(await first.checkForChanges()).toBe(false);
		expect(first.syncedAt!).toBeGreaterThanOrEqual(checkedAt);
		await second.add(entry("changed.example"));
		expect(await first.checkForChanges()).toBe(true);
		expect(first.entries.map((item) => item.website)).toContain("changed.example");
		const sessions = await first.activeSessions();
		expect(sessions).toHaveLength(2);
		const other = sessions!.find((session) => !session.current)!;
		expect(other.client).toBe("android");
		await first.revokeSession(other.id);
		expect(await first.activeSessions()).toHaveLength(1);
		expect(sessionRevoked(await second.checkForChanges().catch((error: unknown) => error))).toBe(true);
		await first.revokeAllSessions();
		await expectCode(first.activeSessions(), "UNAUTHORIZED");
		expect(sessionRevoked(await first.checkForChanges().catch((error: unknown) => error))).toBe(true);
	});

	test("follows the device to other networks only when asked at sign in, and binds again on request", async () => {
		const { username, pins } = await restAccount();
		const bound = opened(await signIn(server.url, username, password, { pins, securityKeys: null })) as RestAccount;
		expect(bound.ipBound).toBe(true);

		const roaming = opened(await signIn(server.url, username, password, { pins, securityKeys: null, ipBound: false })) as RestAccount;
		expect(roaming.ipBound).toBe(false);
		await roaming.reportClient("android", "10.7.0");
		const current = async (account: RestAccount) => (await account.activeSessions())!.find((session) => session.current)!;
		expect((await current(roaming)).ipBound).toBe(false);

		const restored = (await restore(roaming.snapshot(), null)) as RestAccount;
		expect(restored.ipBound).toBe(false);
		await restored.bindToIp();
		expect(restored.ipBound).toBe(true);
		expect((await current(restored)).ipBound).toBe(true);
		expect(((await restore(restored.snapshot(), null)) as RestAccount).ipBound).toBe(true);
	});

	test("still lists sessions and checks the vault on a server that does not know this kind of client", async () => {
		const { account } = await restAccount();
		const rest = account as RestAccount;
		await rest.reportClient("a-future-device", "10.7.0");

		const sessions = await rest.activeSessions();
		const current = sessions!.find((session) => session.current)!;
		expect(current.client).toBe("unknown");
		expect(current.version).toBe("10.7.0");
		expect(await rest.checkForChanges()).toBe(false);
	});

	test("only count a new password or key as a password change", async () => {
		const { account } = await restAccount();
		await account.import([
			{
				...entry("passky.org"),
				createdAt: "2020-01-01T00:00:00.000Z",
			} as Entry,
		]);
		const stored = account.entries[0]!;
		expect(stored.passwordChangedAt).toBe("2020-01-01T00:00:00.000Z");

		await account.update(stored.id, {
			...stored,
			folder: "Work",
			favorite: true,
			message: "moved",
		});
		const moved = account.entries[0]!;
		expect(moved.passwordChangedAt).toBe("2020-01-01T00:00:00.000Z");

		await account.update(moved.id, { ...moved, ...withLoginAccount(moved.data, { username: moved.username, email: "alice@example.com" }) });
		await account.nameLogins([{ id: moved.id, name: "Work" }]);
		expect(loginEmail(account.entries[0]!)).toBe("alice@example.com");
		expect(account.entries[0]!.passwordChangedAt).toBe("2020-01-01T00:00:00.000Z");
		expect(Date.parse(moved.updatedAt!)).toBeGreaterThan(Date.parse("2020-01-01T00:00:00.000Z"));

		await account.update(stored.id, {
			...moved,
			password: "A-Brand-New-Password-2026!",
		});
		expect(Date.parse(account.entries[0]!.passwordChangedAt!)).toBeGreaterThan(Date.now() - 60_000);
	});

	test("send nothing when an edit changes nothing", async () => {
		const { account } = await restAccount();
		await account.add(entry("passky.org"));
		const before = account.entries[0]!;

		await account.update(before.id, { ...before });
		expect(account.entries[0]!.updatedAt).toBe(before.updatedAt);
	});

	test("renew silently after the session ended", async () => {
		const { account } = await restAccount();
		const session = (account as RestAccount)["session"];
		await account.add(entry("passky.org"));
		await PasskySession.restore(JSON.parse(JSON.stringify(session.snapshot()))).signOut();

		await account.refresh();
		expect(account.entries.map((stored) => stored.website)).toEqual(["passky.org"]);
	});

	test("do not renew after another device signs out everywhere", async () => {
		const { account, username, pins } = await restAccount();
		const other = opened(
			await signIn(server.url, username, password, {
				pins,
				securityKeys: null,
			}),
		);
		await (other as RestAccount)["session"].signOutEverywhere();

		expect(sessionRevoked(await account.refresh().catch((error: unknown) => error))).toBe(true);
	});

	test("end on the server when signing out", async () => {
		const { account, username, pins } = await restAccount();
		const session = (account as RestAccount)["session"];
		await account.signOut();

		expect(account.locked).toBe(true);
		await expectCode(session.refresh(), "UNAUTHORIZED");
		opened(
			await signIn(server.url, username, password, {
				pins,
				securityKeys: null,
			}),
		);
	});

	test("sign in with a security key", async () => {
		const authenticator = await SoftwareAuthenticator.create();
		const device: SecurityKeys = {
			register: (options) => authenticator.register(options),
			authenticate: (options) => authenticator.authenticate(options),
		};
		const { account, username, pins } = await restAccount(device);

		expect(account.capabilities.securityKeys).toBe(true);
		const codes = await account.addSecurityKey("Blue key");
		expect(codes).toHaveLength(10);
		expect(account.profile.securityKeys).toBe(1);

		const [key] = await account.securityKeys();
		expect(key).toMatchObject({ name: "Blue key", lastUsed: null });

		const elsewhere = (await signIn(server.url, username, password, { pins, securityKeys: null })).challenge!;
		expect(elsewhere.methods).toEqual({
			code: false,
			backupCode: true,
			securityKey: true,
			securityKeyHere: false,
		});
		await expectCode(elsewhere.securityKey(), "SECURITY_KEY_UNAVAILABLE");

		const challenge = (
			await signIn(server.url, username, password, {
				pins,
				securityKeys: device,
			})
		).challenge!;
		expect(challenge.methods.securityKeyHere).toBe(true);
		const signedIn = await challenge.securityKey();
		expect((await signedIn.securityKeys())[0]!.lastUsed).not.toBeNull();

		await signedIn.renameSecurityKey(key!.id, "Office key");
		expect((await signedIn.securityKeys())[0]!.name).toBe("Office key");

		await expectCode(signedIn.removeSecurityKey(key!.id, "not the password"), "INVALID_PASSWORD");
		await signedIn.removeSecurityKey(key!.id, password);
		expect(signedIn.profile).toMatchObject({ securityKeys: 0, backupCodes: 0 });
		opened(
			await signIn(server.url, username, password, {
				pins,
				securityKeys: null,
			}),
		);
	});

	test("replace backup codes", async () => {
		const { account, username, pins } = await restAccount();
		const setup = await account.startTotp();
		const first = (await account.confirmTotp(await generateTOTP(setup.secret)))!;

		const replaced = await account.replaceBackupCodes(password);
		expect(account.profile.backupCodes).toBe(10);

		const challenge = (await signIn(server.url, username, password, { pins, securityKeys: null })).challenge!;
		await expectCode(challenge.backupCode(first[0]!), "INVALID_SECOND_FACTOR");
		await challenge.backupCode(replaced[0]!);
	});

	test("remember the sharing revision with its identity, so setting up sharing again is not a rollback", async () => {
		const { account, username, pins } = await restAccount();
		const store = memoryStore();
		const key = `sharing-revision:${server.url}:${username}`;
		const first = await account.setUpSharing(password, store);
		expect(JSON.parse((await store.get(key))!)).toEqual({ revision: first.revision, identity: first.identityId });

		const device = async () => (await signIn(server.url, username, password, { pins, securityKeys: null })).account!;
		await store.set(key, JSON.stringify({ revision: 99, identity: first.identityId }));
		expect(((await failure((await device()).sharing(store))) as { code: string }).code).toBe("ROLLBACK");

		await account.stopSharing(password, memoryStore());
		const again = await account.setUpSharing(password, memoryStore());
		expect(again.identityId).not.toBe(first.identityId);

		const opened = await (await device()).sharing(store);
		expect(opened?.identityId).toBe(again.identityId);
		expect(JSON.parse((await store.get(key))!)).toEqual({ revision: again.revision, identity: again.identityId });

		await store.set(key, "99");
		expect((await (await device()).sharing(store))?.identityId).toBe(again.identityId);
	});

	test("explain that sharing needs a newer server instead of failing on its keys", async () => {
		const { account } = await restAccount();
		const realFetch = globalThis.fetch;
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const response = await realFetch(input, init);
			const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
			if (!url.pathname.endsWith("/api/v1/server")) return response;
			return Response.json({ ...((await response.json()) as object), version: "10.0.0" });
		}) as typeof fetch;

		try {
			await expectCode(account.setUpSharing(password, memoryStore()), "SERVER_UPDATE_REQUIRED");
			await expectCode(account.sharing(memoryStore()), "SERVER_UPDATE_REQUIRED");
		} finally {
			globalThis.fetch = realFetch;
		}
	});

	test.each([
		["10.1.0", true],
		["10.2.3", true],
		["11.0.0", true],
		["10.0.0", false],
		["9.0.0", false],
		["development", true],
	])("treat server %s as %s for sharing", (version, supported) => {
		expect(supportsSharingV2(version)).toBe(supported);
	});

	test("keep two factor setup to two steps", async () => {
		const { account } = await restAccount();
		await account.startTotp();

		expect(account.profile.totp).toBe(false);
		await expectCode(account.confirmTotp("12"), "VALIDATION_FAILED");
	});
});

describe.skipIf(serverMissing)("REST vault check", () => {
	const originalFetch = globalThis.fetch;
	type VaultBody = { passwords: { id: number }[]; index: { data: string; revision: number } | null };

	/** Plays a server that changes its answers to GET /passwords. */
	function tamper(change: (body: VaultBody) => VaultBody): void {
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const response = await originalFetch(input, init);
			const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
			if ((init?.method ?? "GET") !== "GET" || !url.pathname.endsWith("/api/v1/passwords") || !response.ok) return response;
			return Response.json(change((await response.json()) as VaultBody));
		}) as typeof fetch;
	}

	afterAll(() => {
		globalThis.fetch = originalFetch;
	});

	async function indexed(store = memoryStore()) {
		const username = nextUsername();
		const anchors = new VaultAnchors(store);
		const options = { pins: new KdfPins(memoryStore()), securityKeys: null, anchors };
		const account = await register(server.url, username, `${username}@example.com`, password, options, fast);
		return { account, username, anchors, options };
	}

	test("remembers the newest revision on the device", async () => {
		const { account, username, anchors } = await indexed();
		await account.add(entry("passky.org"));
		await account.add(entry("rabbit-company.com"));

		expect(await anchors.get(server.url, username)).toBe(3);
		expect(account.vaultProblem).toBeNull();
	});

	test("keeps the device copy when the server hides an item, and restores it", async () => {
		const { account } = await indexed();
		await account.add(entry("passky.org"));
		await account.add(entry("hidden.example"));
		const hidden = account.entries.find((item) => item.website === "hidden.example")!;

		tamper((body) => ({ ...body, passwords: body.passwords.filter((row) => row.id !== hidden.id) }));
		try {
			await account.refresh();
			expect(account.vaultProblem).toEqual({ older: false, missing: 1, unexpected: 0, damaged: false, restorable: 1 });
			expect(account.entries.map((item) => item.website)).toEqual(["hidden.example", "passky.org"]);
			await expectCode(account.add(entry("another.example")), "VAULT_CHECK_FAILED");

			await account.restoreFromDevice();
			expect(account.vaultProblem).toBeNull();

			await account.refresh();
			expect(account.vaultProblem).toBeNull();
			expect(account.entries.map((item) => item.website)).toEqual(["hidden.example", "passky.org"]);
			expect(account.entries.find((item) => item.website === "hidden.example")!.createdAt).toBe(hidden.createdAt);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("notices a vault rolled back after signing in again, and keeps the server's version when asked", async () => {
		const store = memoryStore();
		const { account, username, options } = await indexed(store);
		await account.add(entry("passky.org"));
		let old: VaultBody | null = null;
		tamper((body) => (old = structuredClone(body)));
		await account.refresh();
		globalThis.fetch = originalFetch;
		await account.add(entry("newer.example"));
		await account.signOut();

		const again = opened(await signIn(server.url, username, password, options));
		expect(again.vaultProblem).toBeNull();
		tamper(() => old!);
		try {
			await again.refresh();
			expect(again.vaultProblem).toMatchObject({ older: true, restorable: 1 });
			expect(again.entries.map((item) => item.website)).toEqual(["newer.example", "passky.org"]);
		} finally {
			globalThis.fetch = originalFetch;
		}

		await again.keepServerVault();
		expect(again.vaultProblem).toBeNull();
		expect(again.entries.map((item) => item.website).sort()).toEqual(["newer.example", "passky.org"]);
		await again.add(entry("after.example"));
	});

	test("finds the problem again after the app restarts", async () => {
		const { account, username, anchors } = await indexed();
		await account.add(entry("passky.org"));
		const known = await anchors.get(server.url, username);

		const restored = await restore(account.snapshot(), null, anchors);
		tamper((body) => ({ ...body, index: null }));
		try {
			await restored.refresh();
			expect(restored.vaultProblem).toMatchObject({ damaged: true });
		} finally {
			globalThis.fetch = originalFetch;
		}
		expect(await anchors.get(server.url, username)).toBe(known);
	});
});
