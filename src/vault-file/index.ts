// The Passky vault file: a local vault that needs no server. This folder imports nothing from the rest of Passky, so
// it can become a package of its own.

export {
	MAX_VAULT_FILE,
	MAX_VAULT_ITEMS,
	PADDING_BLOCK,
	VAULT_FORMAT,
	VAULT_VERSION,
	VaultFileError,
	type DeletedItem,
	type VaultContent,
	type VaultSetting,
	type VaultFileReason,
} from "./format.ts";
export { mergeContents, type MergeConflict, type MergeResult } from "./merge.ts";
export { VaultFile, type CreateOptions, type KeyRelation, type MergeReport, type UpdateOptions, type VaultFileOptions } from "./vault.ts";
