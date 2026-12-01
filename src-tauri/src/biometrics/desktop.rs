#[cfg(target_os = "linux")]
use super::fingerprint as sensor;
#[cfg(not(target_os = "linux"))]
use super::unsupported as sensor;

use tauri::{State, ipc::Channel};

use super::scan::Progress;
use super::store::VaultError;
use super::{Biometrics, Status, now, vault_error};

const METHOD: &str = "fingerprint";

impl Biometrics {
    async fn scan(&self, progress: &Channel<Progress>) -> Result<(), String> {
        self.scanning(async |cancel| {
            sensor::verify(|event| drop(progress.send(event)), cancel).await
        })
        .await
    }
}

#[tauri::command]
pub async fn biometric_status(state: State<'_, Biometrics>) -> Result<Status, String> {
    let enrolled = sensor::enrolled().await;
    let stored = state.vault.stored().await.ok().flatten();

    Ok(Status {
        available: enrolled.is_ok(),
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
    state.scan(&progress).await?;
    state
        .vault
        .enable(locked, keys, now())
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

    state.scan(&progress).await?;
    state.vault.keys(now()).await.map_err(vault_error)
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
    state
        .vault
        .update(locked, keys, now())
        .await
        .map_err(vault_error)
}

#[tauri::command]
pub async fn biometric_renew(state: State<'_, Biometrics>, keys: String) -> Result<(), String> {
    state.vault.renew(keys, now()).await.map_err(vault_error)
}

#[tauri::command]
pub async fn biometric_load(state: State<'_, Biometrics>) -> Result<Option<String>, String> {
    Ok(state
        .vault
        .stored()
        .await
        .map_err(vault_error)?
        .map(|stored| stored.locked))
}

#[tauri::command]
pub async fn biometric_disable(state: State<'_, Biometrics>) -> Result<(), String> {
    state.vault.disable().await.map_err(vault_error)
}
