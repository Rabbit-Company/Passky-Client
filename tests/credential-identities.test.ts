import { describe, expect, test } from "bun:test";

import { credentialIdentitiesOf } from "../src/ui/credential-identities.ts";

const passkey = JSON.stringify({
	rpId: "webauthn.io",
	credentialId: "AQID",
	userHandle: "dXNlcg",
	userName: "alex",
	userDisplayName: "Alex",
	privateKey: "secret",
	algorithm: -7,
	created: "2026-12-15T00:00:00.000Z",
});

function entry(fields: Record<string, unknown>) {
	return { id: 1, kind: "login", website: "", username: "", password: "", data: "", ...fields } as never;
}

describe("the logins and passkeys the system lists for Passky", () => {
	test("leaves out a passkey the website said it no longer accepts", () => {
		const removed = JSON.stringify({ ...JSON.parse(passkey), siteRemovedAt: "2026-12-20T00:00:00.000Z" });
		expect(credentialIdentitiesOf([entry({ id: 2, kind: "passkey", website: "webauthn.io", data: removed })])).toEqual([]);
	});

	test("names the website and the account, never the password or the key", () => {
		const identities = credentialIdentitiesOf([
			entry({ id: 1, website: "https://www.github.com/login", username: "alex", password: "hunter2" }),
			entry({ id: 2, kind: "passkey", website: "webauthn.io", data: passkey }),
		]);

		expect(identities).toEqual([
			{ kind: "password", id: "1", domain: "github.com", userName: "alex" },
			{ kind: "passkey", id: "2", domain: "webauthn.io", userName: "alex", credentialId: "AQID", userHandle: "dXNlcg" },
		]);
		expect(JSON.stringify(identities)).not.toContain("hunter2");
		expect(JSON.stringify(identities)).not.toContain("secret");
	});

	test("leaves out what the system could not offer", () => {
		expect(
			credentialIdentitiesOf([
				entry({ website: "github.com", username: "", password: "hunter2" }),
				entry({ website: "not a website", username: "alex", password: "hunter2" }),
				entry({ website: "github.com", username: "alex", password: "" }),
				entry({ kind: "note", website: "github.com", username: "alex", password: "hunter2" }),
				entry({ kind: "passkey", data: "{broken" }),
			]),
		).toEqual([]);
	});
});
