#[cfg(windows)]
mod dpapi;
#[cfg(target_os = "linux")]
mod fingerprint;
#[cfg(any(windows, test))]
mod hello_lock;
#[cfg(target_os = "linux")]
mod keyring;
#[cfg(any(target_os = "macos", target_os = "ios"))]
mod mac_files;
mod scan;
mod store;
#[cfg(any(target_os = "macos", target_os = "ios"))]
mod touch_id;
#[cfg(not(any(
	target_os = "linux",
	windows,
	target_os = "android",
	target_os = "macos",
	target_os = "ios"
)))]
mod unsupported;
#[cfg(windows)]
mod windows_hello;

#[cfg(target_os = "android")]
mod android;
#[cfg(not(any(target_os = "android", windows, target_os = "macos", target_os = "ios")))]
mod desktop;
#[cfg(windows)]
mod hello;
#[cfg(any(target_os = "macos", target_os = "ios"))]
mod macos;

#[cfg(target_os = "android")]
pub use android::*;
#[cfg(not(any(target_os = "android", windows, target_os = "macos", target_os = "ios")))]
pub use desktop::*;
#[cfg(windows)]
pub use hello::*;
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub use macos::*;

use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tokio::sync::Notify;

#[cfg(target_os = "android")]
use android::SystemKeyring;
#[cfg(windows)]
use dpapi::SystemKeyring;
#[cfg(target_os = "linux")]
use keyring::SystemKeyring;
#[cfg(any(target_os = "macos", target_os = "ios"))]
use mac_files::SystemKeyring;
#[cfg(not(any(
	target_os = "linux",
	windows,
	target_os = "android",
	target_os = "macos",
	target_os = "ios"
)))]
use unsupported::SystemKeyring;

use store::{Vault, VaultError};

/** On Linux no fingerprint protects the keyring, so the vault keys stay in memory (see [`store::KeysInMemory`]). */
#[cfg(target_os = "linux")]
type Secrets = store::KeysInMemory<SystemKeyring>;
#[cfg(not(target_os = "linux"))]
type Secrets = SystemKeyring;

#[derive(Default)]
pub struct Biometrics {
	pub(crate) vault: Vault<Secrets>,
	pub(crate) scan: Mutex<Option<Arc<Notify>>>,
}

#[cfg(not(target_os = "android"))]
impl Biometrics {
	pub(crate) async fn scanning<T>(
		&self,
		work: impl AsyncFnOnce(&Notify) -> Result<T, scan::ScanError>,
	) -> Result<T, String> {
		let cancel = {
			let mut current = self
				.scan
				.lock()
				.unwrap_or_else(|poisoned| poisoned.into_inner());
			if current.is_some() {
				return Err(scan::ScanError::Busy.code().into());
			}
			current.insert(Arc::new(Notify::new())).clone()
		};

		let outcome = work(&cancel).await;
		*self
			.scan
			.lock()
			.unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
		outcome.map_err(|error| error.code().into())
	}

	pub(crate) fn cancel_scan(&self) {
		if let Some(cancel) = self
			.scan
			.lock()
			.unwrap_or_else(|poisoned| poisoned.into_inner())
			.as_ref()
		{
			cancel.notify_one();
		}
	}
}

impl<S: Default + store::Secrets> Default for Vault<S> {
	fn default() -> Self {
		Vault::new(S::default())
	}
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
	pub(crate) available: bool,
	pub(crate) enrolled: bool,
	pub(crate) method: &'static str,
	pub(crate) enabled: bool,
	pub(crate) unlockable: bool,
	pub(crate) expires_at: Option<u64>,
}

pub(crate) fn now() -> u64 {
	SystemTime::now()
		.duration_since(UNIX_EPOCH)
		.map_or(0, |elapsed| elapsed.as_secs())
}

pub(crate) fn vault_error(error: VaultError) -> String {
	error.code().into()
}
