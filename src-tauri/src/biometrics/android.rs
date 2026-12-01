use std::io::ErrorKind;
use std::path::PathBuf;
use std::sync::OnceLock;

use serde_json::{Value, json};
use tauri::{AppHandle, State, ipc::Channel};

use super::scan::Progress;
use super::store::{Secrets, VaultError};
use super::{Biometrics, Status, now, vault_error};

const METHOD: &str = "android";
static FOLDER: OnceLock<PathBuf> = OnceLock::new();

pub fn set_folder(folder: PathBuf) {
    let _ = FOLDER.set(folder);
}

fn file() -> Result<PathBuf, String> {
    FOLDER
        .get()
        .map(|folder| folder.join("biometric-unlock.json"))
        .ok_or_else(|| "no app folder".to_string())
}

#[derive(Default)]
pub struct SystemKeyring;

impl Secrets for SystemKeyring {
    async fn read(&self) -> Result<Option<Vec<u8>>, String> {
        match std::fs::read(file()?) {
            Ok(data) => Ok(Some(data)),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    async fn write(&self, data: Vec<u8>) -> Result<(), String> {
        let path = file()?;
        if let Some(folder) = path.parent() {
            std::fs::create_dir_all(folder).map_err(|error| error.to_string())?;
        }
        let temporary = path.with_extension("tmp");
        std::fs::write(&temporary, data).map_err(|error| error.to_string())?;
        std::fs::rename(&temporary, &path).map_err(|error| error.to_string())
    }

    async fn remove(&self) -> Result<(), String> {
        match std::fs::remove_file(file()?) {
            Err(error) if error.kind() != ErrorKind::NotFound => Err(error.to_string()),
            _ => Ok(()),
        }
    }
}

async fn native(app: &AppHandle, command: &'static str, payload: Value) -> Result<Value, String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || crate::mobile::call(&app, command, payload))
        .await
        .map_err(|error| error.to_string())?
}

async fn seal(app: &AppHandle, keys: &str) -> Result<String, String> {
    let sealed = native(app, "biometricSeal", json!({ "text": keys })).await?;
    sealed
        .get("sealed")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| "failed".to_string())
}

async fn open(app: &AppHandle, sealed: &str) -> Result<String, String> {
    let opened = native(
        app,
        "biometricOpen",
        json!({ "sealed": sealed, "title": "Unlock Passky", "cancel": "Use master password" }),
    )
    .await?;
    opened
        .get("text")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| "failed".to_string())
}

#[tauri::command]
pub async fn biometric_status(
    app: AppHandle,
    state: State<'_, Biometrics>,
) -> Result<Status, String> {
    let device = native(&app, "biometricStatus", json!({}))
        .await
        .unwrap_or(Value::Null);
    let stored = state.vault.stored().await.ok().flatten();

    Ok(Status {
        available: device
            .get("available")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        enrolled: device
            .get("enrolled")
            .and_then(Value::as_bool)
            .unwrap_or(false),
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
    app: AppHandle,
    state: State<'_, Biometrics>,
    locked: String,
    keys: String,
    progress: Channel<Progress>,
) -> Result<(), String> {
    drop(progress);
    let sealed = seal(&app, &keys).await?;
    if open(&app, &sealed).await? != keys {
        return Err("failed".into());
    }
    state
        .vault
        .enable(locked, sealed, now())
        .await
        .map_err(vault_error)
}

#[tauri::command]
pub async fn biometric_unlock(
    app: AppHandle,
    state: State<'_, Biometrics>,
    progress: Channel<Progress>,
) -> Result<String, String> {
    drop(progress);
    let sealed = state.vault.keys(now()).await.map_err(vault_error)?;

    match open(&app, &sealed).await {
        Err(reason) if reason == "invalidated" => {
            state.vault.forget_keys().await.map_err(vault_error)?;
            Err(reason)
        }
        opened => opened,
    }
}

#[tauri::command]
pub async fn biometric_cancel(app: AppHandle) -> Result<(), String> {
    native(&app, "biometricCancel", json!({})).await.map(|_| ())
}

#[tauri::command]
pub async fn biometric_save(
    app: AppHandle,
    state: State<'_, Biometrics>,
    locked: String,
    keys: Option<String>,
) -> Result<(), String> {
    let sealed = match keys {
        Some(keys)
            if state
                .vault
                .stored()
                .await
                .ok()
                .flatten()
                .is_some_and(|stored| stored.unlockable(now())) =>
        {
            Some(seal(&app, &keys).await?)
        }
        _ => None,
    };
    state
        .vault
        .update(locked, sealed, now())
        .await
        .map_err(vault_error)
}

#[tauri::command]
pub async fn biometric_renew(
    app: AppHandle,
    state: State<'_, Biometrics>,
    keys: String,
) -> Result<(), String> {
    if state.vault.stored().await.map_err(vault_error)?.is_none() {
        return Err(vault_error(VaultError::NotEnabled));
    }
    let sealed = seal(&app, &keys).await?;
    state.vault.renew(sealed, now()).await.map_err(vault_error)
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
pub async fn biometric_disable(app: AppHandle, state: State<'_, Biometrics>) -> Result<(), String> {
    state.vault.disable().await.map_err(vault_error)?;
    native(&app, "biometricForget", json!({})).await.map(|_| ())
}
