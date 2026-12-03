import type { KeyValueStore } from "../platform/storage.ts";

/**
 * The newest vault index revision this device saw for each account. A server that later answers with an older vault is
 * noticed, even after signing out and in again.
 */
export class VaultAnchors {
	constructor(private readonly store: KeyValueStore) {}

	async get(server: string, username: string): Promise<number> {
		const revision = Number(await this.store.get(this.key(server, username)));
		return Number.isSafeInteger(revision) && revision > 0 ? revision : 0;
	}

	async set(server: string, username: string, revision: number): Promise<void> {
		if (Number.isSafeInteger(revision) && revision > 0) await this.store.set(this.key(server, username), String(revision));
	}

	async forget(server: string, username: string): Promise<void> {
		await this.store.remove(this.key(server, username));
	}

	private key(server: string, username: string): string {
		return `vault-revision:${server.replace(/\/+$/, "").toLowerCase()}:${username.toLowerCase()}`;
	}
}
