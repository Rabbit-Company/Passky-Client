use tauri::{State, ipc::Channel};
use zeroize::Zeroizing;

use super::dpapi;
use super::hello_lock::{HelloLock, LockError};
use super::scan::Progress;
use super::store::VaultError;
use super::windows_hello::{self, Signed};
use super::{Biometrics, Status, now, vault_error};

const METHOD: &str = "windows-hello";
const INVALIDATED: &str = "invalidated";

fn lock_error(error: LockError) -> String {
	error.code().into()
}

impl Biometrics {
	async fn signature(
		&self,
		challenge: [u8; 32],
		create: bool,
		progress: impl Fn(Progress),
	) -> Result<Option<Zeroizing<Vec<u8>>>, String> {
		let signed = self
			.scanning(async |cancel| windows_hello::sign(challenge, create, progress, cancel).await)
			.await?;
		Ok(match signed {
			Signed::Signature(signature) => Some(Zeroizing::new(signature)),
			Signed::KeyMissing => None,
		})
	}

	async fn new_lock(&self, progress: impl Fn(Progress)) -> Result<HelloLock, String> {
		let challenge = HelloLock::new_challenge().map_err(lock_error)?;
		let signature = self
			.signature(challenge, true, progress)
			.await?
			.ok_or_else(|| lock_error(LockError::Invalidated))?;
		let lock = HelloLock::create(challenge, &signature).map_err(lock_error)?;
		dpapi::write_lock(&lock)?;
		Ok(lock)
	}

	/// Replaces a lock that uses X25519 alone with an X-Wing one. Windows Hello
	/// signs the challenge the same way every time, so the signature that just
	/// opened the old lock wraps the new one. If anything fails, the old lock and
	/// the keys sealed to it stay as they were.
	async fn upgrade(&self, lock: &HelloLock, signature: &[u8], keys: &str) {
		let Ok(Some(stored)) = self.vault.stored().await else {
			return;
		};
		let Ok(upgraded) = lock
			.challenge()
			.and_then(|challenge| HelloLock::create(challenge, signature))
		else {
			return;
		};
		let Ok(sealed) = upgraded.seal(keys) else {
			return;
		};
		if dpapi::write_lock(&upgraded).is_err() {
			return;
		}
		if self
			.vault
			.update(stored.locked, Some(sealed), now())
			.await
			.is_err()
		{
			let _ = dpapi::write_lock(lock);
		}
	}

	async fn invalidate(&self) -> Result<String, String> {
		self.vault.forget_keys().await.map_err(vault_error)?;
		dpapi::remove_lock()?;
		Err(INVALIDATED.into())
	}
}

#[tauri::command]
pub async fn biometric_status(state: State<'_, Biometrics>) -> Result<Status, String> {
	let enrolled = windows_hello::enrolled().await;
	let stored = state.vault.stored().await.ok().flatten();

	// Windows Hello keys belong to one computer and one Windows account, so a portable copy, which moves between
	// computers, is unlocked with the master password.
	let portable = crate::profile::portable();

	Ok(Status {
		available: enrolled.is_ok() && !portable,
		enrolled: enrolled.unwrap_or(false),
		method: METHOD,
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
) -> Result<(), String> {
	let lock = state.new_lock(|event| drop(progress.send(event))).await?;
	let sealed = lock.seal(&keys).map_err(lock_error)?;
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

	let Some(lock) = dpapi::read_lock()? else {
		return state.invalidate().await;
	};
	let challenge = lock.challenge().map_err(lock_error)?;
	let Some(signature) = state
		.signature(challenge, false, |event| drop(progress.send(event)))
		.await?
	else {
		return state.invalidate().await;
	};

	let sealed = state.vault.keys(now()).await.map_err(vault_error)?;
	match lock.open(&signature, &sealed) {
		Err(LockError::Invalidated) => state.invalidate().await,
		Ok(keys) => {
			if lock.is_legacy() {
				state.upgrade(&lock, &signature, &keys).await;
			}
			Ok(keys)
		}
		Err(error) => Err(lock_error(error)),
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
	let sealed = match (keys, unlockable, dpapi::read_lock()?) {
		(Some(keys), true, Some(lock)) => Some(lock.seal(&keys).map_err(lock_error)?),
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

	let lock = match dpapi::read_lock()? {
		Some(lock) => lock,
		None => state.new_lock(|_| {}).await?,
	};
	let sealed = lock.seal(&keys).map_err(lock_error)?;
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
	dpapi::remove_lock()
}
