// The keys of a vault file and what each one seals. See format.ts for the file itself.

import Blake2b from "@rabbit-company/blake2b";
import { deriveKeys, type VaultKey } from "@rabbit-company/passky-api";
import XChaCha20Poly1305 from "@rabbit-company/xchacha20/poly1305";

import { VAULT_FORMAT, VAULT_VERSION, VaultFileError } from "./format.ts";

const KEY_LENGTH = 32;
const LABEL = `${VAULT_FORMAT}-v${VAULT_VERSION}`;

function toBase64(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
	return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}

function fromHex(hex: string): Uint8Array {
	return Uint8Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16));
}

/** A key for one purpose, made from another key. Knowing one of them tells nothing about the others. */
function subkey(key: Uint8Array, purpose: string): Uint8Array {
	return fromHex(Blake2b.hash(`${LABEL}:${purpose}`, key, KEY_LENGTH));
}

/** 16 random bytes in base64url, the ID of a new vault. */
export function newVaultId(): string {
	return toBase64(crypto.getRandomValues(new Uint8Array(16)))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

/** A new item ID: a random whole number that two devices do not pick twice, so their new items never collide. */
export function newItemId(): number {
	const [high, low] = crypto.getRandomValues(new Uint32Array(2));
	// 53 random bits, the most a number holds exactly, and never 0.
	return (high! >>> 11) * 2 ** 32 + low! || 1;
}

/**
 * The key a master password gives for a vault: Argon2id with the costs and salt of `kdf`, as for a Passky account.
 * It only ever opens the vault key.
 */
export async function passwordKey(password: string, kdf: string): Promise<Uint8Array> {
	if (typeof password !== "string" || password === "") throw new VaultFileError("no-password");
	const { vaultKey } = await deriveKeys("", password, kdf);
	if (vaultKey.format !== "xchacha20poly1305") throw new VaultFileError("unsafe-kdf");
	const key = subkey(vaultKey.key, "password");
	vaultKey.key.fill(0);
	return key;
}

/** The keys of an open vault. */
export class VaultKeys {
	private constructor(
		/** The vault key itself, which the other two are made from. */
		private readonly root: Uint8Array,
		private readonly body: Uint8Array,
		/** The key that encrypts the fields of the items. */
		readonly items: VaultKey,
	) {}

	static from(root: Uint8Array): VaultKeys {
		if (root.length !== KEY_LENGTH) throw new VaultFileError("damaged");
		const own = root.slice();
		return new VaultKeys(own, subkey(own, "body"), { format: "xchacha20poly1305", key: subkey(own, "items") });
	}

	static create(): VaultKeys {
		const root = XChaCha20Poly1305.generateKey();
		const keys = VaultKeys.from(root);
		root.fill(0);
		return keys;
	}

	/** Opens the vault key of a file with the password key. Fails for a wrong password and for a changed `kdf` or `key` alike. */
	static async unwrap(wrapped: string, password: Uint8Array, id: string, kdf: string): Promise<VaultKeys> {
		let root: Uint8Array;
		try {
			root = fromBase64(await XChaCha20Poly1305.decrypt(wrapped, password, keyLabel(id, kdf)));
		} catch {
			throw new VaultFileError("wrong-password");
		}
		try {
			return VaultKeys.from(root);
		} finally {
			root.fill(0);
		}
	}

	/** The vault key encrypted with the password key, bound to this vault and to the costs the password key was made with. */
	wrap(password: Uint8Array, id: string, kdf: string): Promise<string> {
		return XChaCha20Poly1305.encrypt(toBase64(this.root), password, keyLabel(id, kdf));
	}

	seal(content: string, id: string): Promise<string> {
		return XChaCha20Poly1305.encrypt(content, this.body, bodyLabel(id));
	}

	async open(body: string, id: string): Promise<string> {
		try {
			return await XChaCha20Poly1305.decrypt(body, this.body, bodyLabel(id));
		} catch {
			throw new VaultFileError("damaged");
		}
	}

	/** A copy of the vault key, for a system keystore that unlocks the vault without the master password. */
	export(): Uint8Array {
		return this.root.slice();
	}

	/**
	 * A mark of the vault key that tells nothing about it. A vault keeps it while locked, to know its own key again
	 * when a system keystore hands one back.
	 */
	mark(): string {
		return Blake2b.hash(`${LABEL}:mark`, this.root, KEY_LENGTH);
	}

	/**
	 * A mark that only a holder of this vault key can make. A vault with a newer key lists the marks of its earlier
	 * keys, which shows a device with one of those keys that the newer copy comes from its own.
	 */
	descent(): string {
		const mark = subkey(this.root, "descent");
		try {
			return toBase64(mark);
		} finally {
			mark.fill(0);
		}
	}

	/** Whether `other` holds the same vault key. */
	same(other: VaultKeys): boolean {
		let difference = 0;
		for (let index = 0; index < KEY_LENGTH; index += 1) difference |= this.root[index]! ^ other.root[index]!;
		return difference === 0;
	}

	/** Overwrites the keys, so they are gone from memory when the vault locks. */
	destroy(): void {
		this.root.fill(0);
		this.body.fill(0);
		if (this.items.format !== "xchacha20poly1305") return;
		this.items.key.fill(0);
		// A key of no length encrypts nothing: whoever still held this object can not go on with a key of zeros.
		this.items.key = new Uint8Array(0);
	}
}

const keyLabel = (id: string, kdf: string): string => `${LABEL}:key:${id}:${kdf}`;
const bodyLabel = (id: string): string => `${LABEL}:body:${id}`;
