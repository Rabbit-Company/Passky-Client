use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

pub const LIFETIME_SECONDS: u64 = 14 * 24 * 60 * 60;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stored {
	pub locked: String,
	pub keys: Option<String>,
	pub expires_at: u64,
}

impl Stored {
	pub fn new(locked: String, keys: String, now: u64) -> Self {
		Self {
			locked,
			keys: Some(keys),
			expires_at: now + LIFETIME_SECONDS,
		}
	}

	pub fn unlockable(&self, now: u64) -> bool {
		self.keys.is_some() && now < self.expires_at
	}

	fn updated(&self, locked: String, keys: Option<String>, now: u64) -> Self {
		let keys = if self.unlockable(now) {
			keys.or_else(|| self.keys.clone())
		} else {
			None
		};
		Self {
			locked,
			keys,
			expires_at: self.expires_at,
		}
	}

	fn renewed(&self, keys: String, now: u64) -> Self {
		Self {
			locked: self.locked.clone(),
			keys: Some(keys),
			expires_at: now + LIFETIME_SECONDS,
		}
	}

	fn without_keys(&self) -> Self {
		Self {
			keys: None,
			..self.clone()
		}
	}
}

#[derive(Debug, PartialEq, Eq)]
pub enum VaultError {
	NotEnabled,
	Expired,
	Keyring(String),
}

impl VaultError {
	pub fn code(&self) -> &'static str {
		match self {
			Self::NotEnabled => "not-enabled",
			Self::Expired => "expired",
			Self::Keyring(_) => "keyring",
		}
	}
}

pub(crate) trait Secrets {
	async fn read(&self) -> Result<Option<Vec<u8>>, String>;
	async fn write(&self, data: Vec<u8>) -> Result<(), String>;
	async fn remove(&self) -> Result<(), String>;
}

/**
 * Keeps the vault keys in this process only and stores everything else in `inner`. Used where the operating system can
 * not tie a secret to a fingerprint (Linux), so the keys never rest where other programs of the same user can read
 * them. After Passky starts, the master password is needed once before the fingerprint works again.
 */
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
#[derive(Default)]
pub struct KeysInMemory<S> {
	inner: S,
	keys: std::sync::Mutex<Option<zeroize::Zeroizing<String>>>,
}

#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
impl<S: Secrets> KeysInMemory<S> {
	fn set_keys(&self, keys: Option<String>) {
		*self
			.keys
			.lock()
			.unwrap_or_else(|poisoned| poisoned.into_inner()) = keys.map(zeroize::Zeroizing::new);
	}

	fn keys(&self) -> Option<String> {
		self
			.keys
			.lock()
			.unwrap_or_else(|poisoned| poisoned.into_inner())
			.as_ref()
			.map(|keys| keys.to_string())
	}

	async fn write_inner(&self, stored: &Stored) -> Result<(), String> {
		let data = serde_json::to_vec(stored).map_err(|error| error.to_string())?;
		self.inner.write(data).await
	}
}

impl<S: Secrets> Secrets for KeysInMemory<S> {
	async fn read(&self) -> Result<Option<Vec<u8>>, String> {
		let Some(bytes) = self.inner.read().await? else {
			self.set_keys(None);
			return Ok(None);
		};
		let Ok(mut stored) = serde_json::from_slice::<Stored>(&bytes) else {
			return Ok(Some(bytes));
		};

		// Earlier versions kept the keys in the keyring. Take them out of it.
		if let Some(keys) = stored.keys.take() {
			self.write_inner(&stored).await?;
			if self.keys().is_none() {
				self.set_keys(Some(keys));
			}
		}

		stored.keys = self.keys();
		serde_json::to_vec(&stored)
			.map(Some)
			.map_err(|error| error.to_string())
	}

	async fn write(&self, data: Vec<u8>) -> Result<(), String> {
		let mut stored = serde_json::from_slice::<Stored>(&data).map_err(|error| error.to_string())?;
		let keys = stored.keys.take();

		let unchanged = match self.inner.read().await? {
			Some(bytes) => {
				serde_json::from_slice::<Stored>(&bytes).is_ok_and(|current| current == stored)
			}
			None => false,
		};
		if !unchanged {
			self.write_inner(&stored).await?;
		}
		self.set_keys(keys);
		Ok(())
	}

	async fn remove(&self) -> Result<(), String> {
		self.set_keys(None);
		self.inner.remove().await
	}
}

pub struct Vault<S> {
	secrets: S,
	busy: Mutex<()>,
}

impl<S: Secrets> Vault<S> {
	pub fn new(secrets: S) -> Self {
		Self {
			secrets,
			busy: Mutex::new(()),
		}
	}

	async fn current(&self) -> Result<Option<Stored>, VaultError> {
		let bytes = self.secrets.read().await.map_err(VaultError::Keyring)?;
		Ok(bytes.and_then(|bytes| serde_json::from_slice(&bytes).ok()))
	}

	async fn write(&self, before: &Stored, after: Stored) -> Result<(), VaultError> {
		if *before == after {
			return Ok(());
		}
		let data =
			serde_json::to_vec(&after).map_err(|error| VaultError::Keyring(error.to_string()))?;
		self.secrets.write(data).await.map_err(VaultError::Keyring)
	}

	pub async fn stored(&self) -> Result<Option<Stored>, VaultError> {
		let _busy = self.busy.lock().await;
		self.current().await
	}

	pub async fn enable(&self, locked: String, keys: String, now: u64) -> Result<(), VaultError> {
		let _busy = self.busy.lock().await;
		let data = serde_json::to_vec(&Stored::new(locked, keys, now))
			.map_err(|error| VaultError::Keyring(error.to_string()))?;
		self.secrets.write(data).await.map_err(VaultError::Keyring)
	}

	pub async fn update(
		&self,
		locked: String,
		keys: Option<String>,
		now: u64,
	) -> Result<(), VaultError> {
		let _busy = self.busy.lock().await;
		let Some(stored) = self.current().await? else {
			return Ok(());
		};
		self.write(&stored, stored.updated(locked, keys, now)).await
	}

	pub async fn renew(&self, keys: String, now: u64) -> Result<(), VaultError> {
		let _busy = self.busy.lock().await;
		let Some(stored) = self.current().await? else {
			return Err(VaultError::NotEnabled);
		};
		self.write(&stored, stored.renewed(keys, now)).await
	}

	pub async fn keys(&self, now: u64) -> Result<String, VaultError> {
		let _busy = self.busy.lock().await;
		let Some(stored) = self.current().await? else {
			return Err(VaultError::NotEnabled);
		};
		if !stored.unlockable(now) {
			self.write(&stored, stored.without_keys()).await?;
			return Err(VaultError::Expired);
		}
		stored.keys.ok_or(VaultError::Expired)
	}

	#[cfg_attr(
		not(any(windows, target_os = "android", target_os = "macos")),
		allow(dead_code)
	)]
	pub async fn forget_keys(&self) -> Result<(), VaultError> {
		let _busy = self.busy.lock().await;
		let Some(stored) = self.current().await? else {
			return Ok(());
		};
		self.write(&stored, stored.without_keys()).await
	}

	pub async fn disable(&self) -> Result<(), VaultError> {
		let _busy = self.busy.lock().await;
		self.secrets.remove().await.map_err(VaultError::Keyring)
	}
}

#[cfg(test)]
pub mod tests {
	use super::*;
	use std::sync::Mutex as StdMutex;

	#[derive(Default)]
	pub struct MemorySecrets {
		pub data: StdMutex<Option<Vec<u8>>>,
		pub writes: StdMutex<u32>,
	}

	impl Secrets for MemorySecrets {
		async fn read(&self) -> Result<Option<Vec<u8>>, String> {
			Ok(self.data.lock().unwrap().clone())
		}

		async fn write(&self, data: Vec<u8>) -> Result<(), String> {
			*self.writes.lock().unwrap() += 1;
			*self.data.lock().unwrap() = Some(data);
			Ok(())
		}

		async fn remove(&self) -> Result<(), String> {
			*self.data.lock().unwrap() = None;
			Ok(())
		}
	}

	const DAY: u64 = 24 * 60 * 60;

	fn vault() -> Vault<MemorySecrets> {
		Vault::new(MemorySecrets::default())
	}

	#[tokio::test]
	async fn forgets_only_the_keys_and_keeps_the_locked_vault() {
		let vault = vault();
		vault
			.enable("locked".into(), "keys".into(), 100)
			.await
			.unwrap();
		vault.forget_keys().await.unwrap();

		let stored = vault.stored().await.unwrap().unwrap();
		assert_eq!(stored.locked, "locked");
		assert_eq!(stored.keys, None);
		assert_eq!(vault.keys(101).await, Err(VaultError::Expired));
		vault.renew("new keys".into(), 200).await.unwrap();
		assert_eq!(vault.keys(201).await.unwrap(), "new keys");
	}

	#[tokio::test]
	async fn nothing_is_kept_until_enabled() {
		let vault = vault();
		vault
			.update("locked".into(), Some("keys".into()), 0)
			.await
			.unwrap();

		assert_eq!(vault.stored().await.unwrap(), None);
		assert_eq!(vault.keys(0).await, Err(VaultError::NotEnabled));
		assert_eq!(
			vault.renew("keys".into(), 0).await,
			Err(VaultError::NotEnabled)
		);
	}

	#[tokio::test]
	async fn gives_the_keys_back_for_fourteen_days() {
		let vault = vault();
		vault
			.enable("locked".into(), "keys".into(), 1_000)
			.await
			.unwrap();

		assert_eq!(vault.keys(1_000 + 13 * DAY).await, Ok("keys".into()));
		assert_eq!(vault.keys(1_000 + 14 * DAY).await, Err(VaultError::Expired));

		let stored = vault.stored().await.unwrap().unwrap();
		assert_eq!(stored.keys, None);
		assert_eq!(stored.locked, "locked");
	}

	#[tokio::test]
	async fn updates_keep_the_expiry_and_never_bring_back_expired_keys() {
		let vault = vault();
		vault.enable("old".into(), "keys".into(), 0).await.unwrap();

		vault.update("newer".into(), None, DAY).await.unwrap();
		assert_eq!(
			vault.stored().await.unwrap().unwrap(),
			Stored {
				locked: "newer".into(),
				keys: Some("keys".into()),
				expires_at: 14 * DAY
			}
		);

		vault
			.update("newest".into(), Some("changed".into()), 2 * DAY)
			.await
			.unwrap();
		assert_eq!(vault.keys(2 * DAY).await, Ok("changed".into()));

		vault
			.update("late".into(), Some("changed".into()), 15 * DAY)
			.await
			.unwrap();
		assert_eq!(vault.stored().await.unwrap().unwrap().keys, None);
	}

	#[tokio::test]
	async fn the_master_password_renews_the_period() {
		let vault = vault();
		vault
			.enable("locked".into(), "keys".into(), 0)
			.await
			.unwrap();
		assert_eq!(vault.keys(20 * DAY).await, Err(VaultError::Expired));

		vault.renew("keys".into(), 20 * DAY).await.unwrap();
		assert_eq!(vault.keys(33 * DAY).await, Ok("keys".into()));
	}

	#[tokio::test]
	async fn unchanged_snapshots_are_not_written_again() {
		let vault = vault();
		vault
			.enable("locked".into(), "keys".into(), 0)
			.await
			.unwrap();
		vault.update("locked".into(), None, 1).await.unwrap();
		vault
			.update("locked".into(), Some("keys".into()), 2)
			.await
			.unwrap();

		assert_eq!(*vault.secrets.writes.lock().unwrap(), 1);
	}

	fn keyring_without_keys(vault: &Vault<KeysInMemory<MemorySecrets>>) -> Stored {
		let bytes = vault.secrets.inner.data.lock().unwrap().clone().unwrap();
		serde_json::from_slice(&bytes).unwrap()
	}

	#[tokio::test]
	async fn keys_in_memory_never_reach_the_keyring() {
		let vault = Vault::new(KeysInMemory::<MemorySecrets>::default());
		vault
			.enable("locked".into(), "keys".into(), 0)
			.await
			.unwrap();
		assert_eq!(vault.keys(1).await, Ok("keys".into()));
		assert_eq!(keyring_without_keys(&vault).keys, None);

		vault
			.update("newer".into(), Some("changed".into()), 2)
			.await
			.unwrap();
		assert_eq!(vault.keys(3).await, Ok("changed".into()));
		assert_eq!(keyring_without_keys(&vault).locked, "newer");
		assert_eq!(keyring_without_keys(&vault).keys, None);
	}

	#[tokio::test]
	async fn keys_in_memory_are_gone_after_a_restart_until_the_master_password() {
		let vault = Vault::new(KeysInMemory::<MemorySecrets>::default());
		vault
			.enable("locked".into(), "keys".into(), 0)
			.await
			.unwrap();
		let keyring = vault.secrets.inner.data.lock().unwrap().clone();

		let restarted = Vault::new(KeysInMemory::<MemorySecrets>::default());
		*restarted.secrets.inner.data.lock().unwrap() = keyring;
		let stored = restarted.stored().await.unwrap().unwrap();
		assert_eq!(stored.locked, "locked");
		assert!(!stored.unlockable(1));
		assert_eq!(restarted.keys(1).await, Err(VaultError::Expired));

		restarted.renew("keys".into(), 2).await.unwrap();
		assert_eq!(restarted.keys(3).await, Ok("keys".into()));
		assert_eq!(keyring_without_keys(&restarted).keys, None);
	}

	#[tokio::test]
	async fn keys_left_in_the_keyring_by_older_versions_are_moved_out() {
		let vault = Vault::new(KeysInMemory::<MemorySecrets>::default());
		*vault.secrets.inner.data.lock().unwrap() =
			Some(serde_json::to_vec(&Stored::new("locked".into(), "old keys".into(), 0)).unwrap());

		assert_eq!(vault.keys(1).await, Ok("old keys".into()));
		assert_eq!(keyring_without_keys(&vault).keys, None);

		vault.disable().await.unwrap();
		assert_eq!(vault.keys(2).await, Err(VaultError::NotEnabled));
	}

	#[tokio::test]
	async fn disabling_forgets_everything_and_damaged_data_counts_as_nothing() {
		let vault = vault();
		vault
			.enable("locked".into(), "keys".into(), 0)
			.await
			.unwrap();
		vault.disable().await.unwrap();
		assert_eq!(vault.stored().await.unwrap(), None);

		*vault.secrets.data.lock().unwrap() = Some(b"not json".to_vec());
		assert_eq!(vault.keys(0).await, Err(VaultError::NotEnabled));
	}
}
