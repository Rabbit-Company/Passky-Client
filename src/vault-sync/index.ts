// Syncing a Passky vault file through storage its owner has, such as an S3 bucket. Only the encrypted file ever
// leaves the device. This folder imports nothing from Passky but the vault file code beside it.

export {
	S3Client,
	S3Error,
	signRequest,
	storageEndpoint,
	validS3Settings,
	type S3Object,
	type S3Options,
	type S3Reason,
	type S3Send,
	type S3Settings,
} from "./s3.ts";
export { s3Storage, validObjectName, type DeviceStorage, type S3Storage, type StoredCopy, type VaultStorage } from "./storage.ts";
export { SyncError, syncVault, type SyncOutcome, type SyncReason, type SyncState } from "./sync.ts";
