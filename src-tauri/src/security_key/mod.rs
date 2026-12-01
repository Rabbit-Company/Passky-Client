mod protocol;
#[cfg_attr(target_os = "windows", allow(dead_code))]
mod status;

#[cfg(all(desktop, not(target_os = "windows")))]
mod device;
#[cfg(all(desktop, target_os = "windows"))]
mod windows;

use tauri::ipc::Channel;

use protocol::{
    AuthenticationData, CreationOptions, Credential, KeyError, RegistrationData, RequestOptions,
};
use status::KeyStatus;

#[cfg(all(desktop, not(target_os = "windows")))]
pub type Keys = device::Device;

#[cfg(all(desktop, target_os = "windows"))]
pub type Keys = windows::WindowsKeys;

#[cfg(not(desktop))]
#[derive(Default, Clone)]
pub struct Keys;

#[cfg(not(desktop))]
impl Keys {
    pub fn new() -> Self {
        Keys
    }

    fn provide_pin(&self, _pin: &str) -> Result<(), KeyError> {
        Err(KeyError::Unavailable)
    }

    fn cancel(&self) {}

    fn register(
        &self,
        _server: &str,
        _options: CreationOptions,
        _report: impl Fn(KeyStatus),
    ) -> Result<Credential<RegistrationData>, KeyError> {
        Err(KeyError::Unavailable)
    }

    fn authenticate(
        &self,
        _server: &str,
        _options: RequestOptions,
        _report: impl Fn(KeyStatus),
    ) -> Result<Credential<AuthenticationData>, KeyError> {
        Err(KeyError::Unavailable)
    }
}

fn reporter(channel: Channel<KeyStatus>) -> impl Fn(KeyStatus) + Send + 'static {
    move |status| {
        let _ = channel.send(status);
    }
}

#[tauri::command]
pub fn security_key_available() -> bool {
    cfg!(desktop)
}

#[tauri::command]
pub async fn security_key_register(
    keys: tauri::State<'_, Keys>,
    server: String,
    options: CreationOptions,
    status: Channel<KeyStatus>,
) -> Result<Credential<RegistrationData>, KeyError> {
    let keys = keys.inner().clone();
    tauri::async_runtime::spawn_blocking(move || keys.register(&server, options, reporter(status)))
        .await
        .map_err(|_| KeyError::Device)?
}

#[tauri::command]
pub async fn security_key_authenticate(
    keys: tauri::State<'_, Keys>,
    server: String,
    options: RequestOptions,
    status: Channel<KeyStatus>,
) -> Result<Credential<AuthenticationData>, KeyError> {
    let keys = keys.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        keys.authenticate(&server, options, reporter(status))
    })
    .await
    .map_err(|_| KeyError::Device)?
}

#[tauri::command]
pub fn security_key_pin(keys: tauri::State<'_, Keys>, pin: String) -> Result<(), KeyError> {
    keys.provide_pin(&pin)
}

#[tauri::command]
pub fn security_key_cancel(keys: tauri::State<'_, Keys>) {
    keys.cancel();
}
