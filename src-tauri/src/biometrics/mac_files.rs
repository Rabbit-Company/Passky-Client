//! Files for Touch ID unlock on macOS and Face ID or Touch ID unlock on iOS.
//! Neither file is useful away from this device: the vault keys in them are
//! sealed to a Secure Enclave key that only opens after Touch ID or Face ID.
//! They are still kept readable by this user alone.

use std::fs::OpenOptions;
use std::io::{ErrorKind, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::PathBuf;
use std::sync::OnceLock;

use super::store::Secrets;
use super::touch_id::TouchLock;

const VAULT_FILE: &str = "touch-id-unlock.json";
const LOCK_FILE: &str = "touch-id.json";
static FOLDER: OnceLock<PathBuf> = OnceLock::new();

pub fn set_folder(folder: PathBuf) {
	let _ = FOLDER.set(folder);
}

fn path(name: &str) -> Result<PathBuf, String> {
	if let Some(directory) = crate::profile::directory() {
		return Ok(directory.join(name));
	}
	FOLDER
		.get()
		.map(|folder| folder.join(name))
		.ok_or_else(|| "no app data folder".to_string())
}

fn read(name: &str) -> Result<Option<Vec<u8>>, String> {
	match std::fs::read(path(name)?) {
		Ok(bytes) => Ok(Some(bytes)),
		Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
		Err(error) => Err(error.to_string()),
	}
}

fn write(name: &str, data: &[u8]) -> Result<(), String> {
	let path = path(name)?;
	if let Some(folder) = path.parent() {
		std::fs::create_dir_all(folder).map_err(|error| error.to_string())?;
	}
	let temporary = path.with_extension("tmp");
	let _ = std::fs::remove_file(&temporary);
	let mut file = OpenOptions::new()
		.write(true)
		.create_new(true)
		.mode(0o600)
		.open(&temporary)
		.map_err(|error| error.to_string())?;
	file
		.write_all(data)
		.and_then(|()| file.sync_all())
		.map_err(|error| error.to_string())?;
	std::fs::rename(&temporary, &path).map_err(|error| error.to_string())
}

fn remove(name: &str) -> Result<(), String> {
	match std::fs::remove_file(path(name)?) {
		Ok(()) => Ok(()),
		Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
		Err(error) => Err(error.to_string()),
	}
}

#[derive(Default)]
pub struct SystemKeyring;

impl Secrets for SystemKeyring {
	async fn read(&self) -> Result<Option<Vec<u8>>, String> {
		read(VAULT_FILE)
	}

	async fn write(&self, data: Vec<u8>) -> Result<(), String> {
		write(VAULT_FILE, &data)
	}

	async fn remove(&self) -> Result<(), String> {
		remove(VAULT_FILE)
	}
}

pub fn read_lock() -> Result<Option<TouchLock>, String> {
	Ok(read(LOCK_FILE)?.and_then(|bytes| serde_json::from_slice(&bytes).ok()))
}

pub fn write_lock(lock: &TouchLock) -> Result<(), String> {
	write(
		LOCK_FILE,
		&serde_json::to_vec(lock).map_err(|error| error.to_string())?,
	)
}

pub fn remove_lock() -> Result<(), String> {
	remove(LOCK_FILE)
}
