import type { LocalSnapshot } from "../core/snapshot.ts";
import { VaultFilesError, vaultInboxKey, type VaultFiles } from "../core/vault-files.ts";
import type { KeyValueStore } from "./storage.ts";

/**
 * The local vault as AutoFill has it on a system where AutoFill runs outside the app, as on iOS. It can not reach
 * the vault files of the app. So it opens the copy that the saved session carries, and what it changes it leaves in
 * the store it shares with the app, where the app takes it in (`VaultFiles.inbox`). It never syncs and keeps no
 * earlier copies: both are the app's to do.
 */
export function autofillVaultFiles(store: KeyValueStore): VaultFiles & {
	/** Takes the vault from a saved session, when that session is one of a local vault. */
	hold(snapshot: unknown): void;
} {
	let held: { name: string; id: string; text: string; version: number } | null = null;
	const versionOf = (count: number) => `autofill-${count}`;

	return {
		offline: true,
		inbox: {
			read: (id) => store.get(vaultInboxKey(id)),
			// The app takes the copy away once it has it. Until then AutoFill starts from it every time.
			done: async () => undefined,
		},
		hold(snapshot) {
			const { kind, name, id, file } = (snapshot ?? {}) as Partial<LocalSnapshot>;
			held = kind === "local" && typeof name === "string" && typeof id === "string" && typeof file === "string" ? { name, id, text: file, version: 0 } : null;
		},
		list: async () => (held ? [held.name] : []),
		read: async (name) => (held?.name === name ? { text: held.text, version: versionOf(held.version) } : null),
		async write(name, text, replaces) {
			if (held?.name !== name) throw new VaultFilesError("missing");
			if (replaces !== versionOf(held.version)) throw new VaultFilesError("changed");
			await store.set(vaultInboxKey(held.id), text);
			held = { ...held, text, version: held.version + 1 };
			return versionOf(held.version);
		},
		backups: async () => [],
		readBackup: async () => null,
		readSync: async () => null,
		writeSync: async () => undefined,
		remove: async () => undefined,
		choose: async () => null,
	};
}
