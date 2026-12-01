use serde_json::{Value, json};
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{AppHandle, Runtime};

#[cfg(target_os = "android")]
pub struct Native<R: Runtime>(pub tauri::plugin::PluginHandle<R>);

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("passky-native")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            {
                use tauri::Manager;
                let handle =
                    _api.register_android_plugin("com.rabbitcompany.passky", "PasskyPlugin")?;
                _app.manage(Native(handle));
            }
            Ok(())
        })
        .build()
}

#[cfg(target_os = "android")]
pub(crate) fn call<R: Runtime>(
    app: &AppHandle<R>,
    command: &str,
    payload: Value,
) -> Result<Value, String> {
    use tauri::Manager;
    app.state::<Native<R>>()
        .0
        .run_mobile_plugin::<Value>(command, payload)
        .map_err(|error| match error {
            tauri::plugin::mobile::PluginInvokeError::InvokeRejected(rejected) => {
                rejected.message.unwrap_or_else(|| "failed".into())
            }
            other => other.to_string(),
        })
}

#[cfg(not(target_os = "android"))]
pub(crate) fn call<R: Runtime>(
    _app: &AppHandle<R>,
    _command: &str,
    _payload: Value,
) -> Result<Value, String> {
    Err("only available on Android".into())
}

#[tauri::command]
pub fn android_bars<R: Runtime>(
    app: AppHandle<R>,
    dark: bool,
    color: String,
) -> Result<(), String> {
    if !color.starts_with('#')
        || color.len() != 7
        || !color[1..]
            .chars()
            .all(|character| character.is_ascii_hexdigit())
    {
        return Err("invalid color".into());
    }
    call(&app, "setBars", json!({ "dark": dark, "color": color })).map(|_| ())
}

#[tauri::command]
pub fn android_move_to_back<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    call(&app, "moveToBack", json!({})).map(|_| ())
}

#[tauri::command]
pub async fn android_save_file<R: Runtime>(
    app: AppHandle<R>,
    name: String,
    mime_type: String,
    content: String,
) -> Result<bool, String> {
    let saved = tauri::async_runtime::spawn_blocking(move || {
        call(
            &app,
            "saveFile",
            json!({ "name": name, "mimeType": mime_type, "content": content }),
        )
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(saved.get("saved").and_then(Value::as_bool).unwrap_or(false))
}

#[tauri::command]
pub fn android_autofill_request<R: Runtime>(app: AppHandle<R>) -> Result<Value, String> {
    call(&app, "autofillRequest", json!({}))
}

#[tauri::command]
pub fn android_autofill_fill<R: Runtime>(
    app: AppHandle<R>,
    username: String,
    password: String,
) -> Result<(), String> {
    call(
        &app,
        "autofillFill",
        json!({ "username": username, "password": password }),
    )
    .map(|_| ())
}

#[tauri::command]
pub async fn android_credential_request<R: Runtime>(app: AppHandle<R>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || call(&app, "credentialRequest", json!({})))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn android_credential_finish<R: Runtime>(
    app: AppHandle<R>,
    json: String,
) -> Result<(), String> {
    call(&app, "credentialFinish", json!({ "json": json })).map(|_| ())
}

#[tauri::command]
pub fn android_credential_cancel<R: Runtime>(
    app: AppHandle<R>,
    name: String,
) -> Result<(), String> {
    call(&app, "credentialCancel", json!({ "name": name })).map(|_| ())
}

#[tauri::command]
pub fn android_autofill_status<R: Runtime>(app: AppHandle<R>) -> Result<bool, String> {
    Ok(call(&app, "autofillStatus", json!({}))?
        .get("enabled")
        .and_then(Value::as_bool)
        .unwrap_or(false))
}

#[tauri::command]
pub fn android_autofill_setup<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    call(&app, "autofillSetup", json!({})).map(|_| ())
}
