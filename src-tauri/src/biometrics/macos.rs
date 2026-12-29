use tauri::{State, ipc::Channel};

use super::mac_files::{read_lock, remove_lock, write_lock};
use super::scan::{Progress, ScanError};
use super::store::VaultError;
use super::touch_id::{self, Device, Opened, TouchLock};
use super::{Biometrics, Status, now, vault_error};

pub use super::mac_files::set_folder;

#[cfg(target_os = "macos")]
fn method() -> &'static str {
	"touch-id"
}

/** The iPhone or iPad asks for Face ID or for Touch ID, and Passky names the one it has. */
#[cfg(target_os = "ios")]
fn method() -> &'static str {
	match touch_id::kind() {
		touch_id::Kind::TouchId => "ios-touch-id",
		touch_id::Kind::FaceId | touch_id::Kind::Other => "face-id",
	}
}
const INVALIDATED: &str = "invalidated";

fn scan_error(error: ScanError) -> String {
	error.code().into()
}

impl Biometrics {
	async fn open(
		&self,
		lock: &TouchLock,
		sealed: &str,
		reason: Option<String>,
		progress: impl Fn(Progress),
	) -> Result<Opened, String> {
		let reason = reason.unwrap_or_default();
		self
			.scanning(async move |cancel| lock.open(sealed, reason, progress, cancel).await)
			.await
	}

	async fn invalidate(&self) -> Result<String, String> {
		self.vault.forget_keys().await.map_err(vault_error)?;
		remove_lock()?;
		Err(INVALIDATED.into())
	}
}

#[tauri::command]
pub async fn biometric_status(state: State<'_, Biometrics>) -> Result<Status, String> {
	let device = touch_id::device().await;
	let stored = state.vault.stored().await.ok().flatten();

	Ok(Status {
		// A Mac whose Touch ID keyboard is away still keeps what was stored.
		available: device != Device::Unavailable || stored.is_some(),
		enrolled: device == Device::Enrolled,
		method: method(),
		enabled: stored.is_some(),
		unlockable: stored
			.as_ref()
			.is_some_and(|stored| stored.unlockable(now())),
		expires_at: stored.map(|stored| stored.expires_at),
	})
}

#[tauri::command]
pub async fn biometric_enable(
	state: State<'_, Biometrics>,
	locked: String,
	keys: String,
	progress: Channel<Progress>,
	reason: Option<String>,
) -> Result<(), String> {
	let lock = TouchLock::create().await.map_err(scan_error)?;
	let sealed = lock.seal(&keys).map_err(scan_error)?;

	// Like on Android: only turn it on once Touch ID has really opened it.
	match state
		.open(&lock, &sealed, reason, |event| drop(progress.send(event)))
		.await?
	{
		Opened::Text(opened) if *opened == keys => {}
		_ => return Err(scan_error(ScanError::Failed)),
	}

	write_lock(&lock)?;
	state
		.vault
		.enable(locked, sealed, now())
		.await
		.map_err(vault_error)
}

#[tauri::command]
pub async fn biometric_unlock(
	state: State<'_, Biometrics>,
	progress: Channel<Progress>,
	reason: Option<String>,
) -> Result<String, String> {
	let stored = state
		.vault
		.stored()
		.await
		.map_err(vault_error)?
		.ok_or_else(|| vault_error(VaultError::NotEnabled))?;
	if !stored.unlockable(now()) {
		return state.vault.keys(now()).await.map_err(vault_error);
	}

	let Some(lock) = read_lock()? else {
		return state.invalidate().await;
	};
	let sealed = state.vault.keys(now()).await.map_err(vault_error)?;
	match state
		.open(&lock, &sealed, reason, |event| drop(progress.send(event)))
		.await?
	{
		Opened::Text(keys) => Ok(keys.to_string()),
		Opened::Invalidated => state.invalidate().await,
	}
}

#[tauri::command]
pub fn biometric_cancel(state: State<'_, Biometrics>) {
	state.cancel_scan();
}

#[tauri::command]
pub async fn biometric_save(
	state: State<'_, Biometrics>,
	locked: String,
	keys: Option<String>,
) -> Result<(), String> {
	let unlockable = state
		.vault
		.stored()
		.await
		.ok()
		.flatten()
		.is_some_and(|stored| stored.unlockable(now()));
	let sealed = match (keys, unlockable, read_lock()?) {
		(Some(keys), true, Some(lock)) => Some(lock.seal(&keys).map_err(scan_error)?),
		_ => None,
	};
	state
		.vault
		.update(locked, sealed, now())
		.await
		.map_err(vault_error)
}

#[tauri::command]
pub async fn biometric_renew(state: State<'_, Biometrics>, keys: String) -> Result<(), String> {
	if state.vault.stored().await.map_err(vault_error)?.is_none() {
		return Err(vault_error(VaultError::NotEnabled));
	}

	// After the fingerprints changed the old key is gone. The master password
	// that was just entered is enough to make a key for the current ones.
	let lock = match read_lock()? {
		Some(lock) => lock,
		None => {
			let lock = TouchLock::create().await.map_err(scan_error)?;
			write_lock(&lock)?;
			lock
		}
	};
	let sealed = lock.seal(&keys).map_err(scan_error)?;
	state.vault.renew(sealed, now()).await.map_err(vault_error)
}

#[tauri::command]
pub async fn biometric_load(state: State<'_, Biometrics>) -> Result<Option<String>, String> {
	Ok(
		state
			.vault
			.stored()
			.await
			.map_err(vault_error)?
			.map(|stored| stored.locked),
	)
}

#[tauri::command]
pub async fn biometric_disable(state: State<'_, Biometrics>) -> Result<(), String> {
	state.vault.disable().await.map_err(vault_error)?;
	remove_lock()
}
