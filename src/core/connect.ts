import { Passky, PasskyApiError, PasskyServer, ErrorCode, type KdfParameters } from "@rabbit-company/passky-api";

import { AccountError, type Account, type SignInOptions, type SignInResult } from "./account.ts";
import { LegacyAccount } from "./legacy-account.ts";
import { LocalAccount } from "./local-account.ts";
import { RestAccount } from "./rest-account.ts";
import { SnapshotError, type AccountSnapshot } from "./snapshot.ts";
import type { VaultFiles } from "./vault-files.ts";

type Server = { kind: "rest"; passky: Passky; url: string; securityKeys: boolean } | { kind: "legacy"; api: PasskyServer; url: string };

export async function connect(url: string): Promise<Server> {
	const address = url.trim().replace(/\/+$/, "");
	const passky = new Passky(address);

	try {
		const info = await passky.info();
		return {
			kind: "rest",
			passky,
			url: address,
			securityKeys: info.features.securityKeys,
		};
	} catch (caught) {
		if (!(caught instanceof PasskyApiError) || !["UNSUPPORTED_SERVER", "INVALID_RESPONSE"].includes(caught.code)) throw caught;

		const api = new PasskyServer(address);
		if ((await api.getInfo()).error === ErrorCode.SUCCESS) return { kind: "legacy", api, url: address };
		throw caught;
	}
}

export async function signIn(url: string, username: string, password: string, options: SignInOptions): Promise<SignInResult> {
	const server = await connect(url);

	if (server.kind === "legacy") return LegacyAccount.signIn(server.api, username, password, options.pins);
	return RestAccount.signIn(
		server.passky,
		server.url,
		username,
		password,
		options.pins,
		options.securityKeys,
		server.securityKeys,
		options.anchors,
		options.ipBound !== false,
	);
}

export async function register(
	url: string,
	username: string,
	email: string,
	password: string,
	options: SignInOptions,
	parameters?: Omit<KdfParameters, "salt">,
): Promise<Account> {
	const server = await connect(url);

	if (server.kind === "legacy") return LegacyAccount.register(server.api, username, email, password, options.pins, parameters);
	return RestAccount.register(
		server.passky,
		server.url,
		username,
		email,
		password,
		options.pins,
		options.securityKeys,
		server.securityKeys,
		parameters,
		options.anchors,
	);
}

export async function remindUsername(url: string, email: string): Promise<void> {
	const server = await connect(url);

	if (server.kind === "rest") return server.passky.usernameReminder(email.trim());

	const result = await server.api.forgotUsername(email.trim());
	if (result.error !== ErrorCode.SUCCESS && result.error !== ErrorCode.EMAIL_NOT_FOUND) throw new AccountError(result.error);
}

export async function restore(
	snapshot: AccountSnapshot,
	securityKeys: SignInOptions["securityKeys"],
	anchors?: SignInOptions["anchors"],
	vaults: VaultFiles | null = null,
): Promise<Account> {
	if (snapshot?.kind === "rest") return RestAccount.restore(snapshot, securityKeys, anchors);
	if (snapshot?.kind === "legacy") return LegacyAccount.restore(snapshot);
	if (snapshot?.kind === "local") return LocalAccount.restore(snapshot, vaults);
	throw new SnapshotError();
}
