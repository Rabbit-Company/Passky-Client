mod biometrics;
mod commands;
mod mobile;
mod profile;
mod save_file;
mod security_key;
mod ssh_agent;

use tauri::{WebviewUrl, WebviewWindowBuilder};

pub fn is_app_url(url: &url::Url) -> bool {
    matches!(url.scheme(), "tauri")
        || matches!(url.host_str(), Some("tauri.localhost") | Some("localhost"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(mobile::plugin())
        .manage(security_key::Keys::new())
        .manage(biometrics::Biometrics::default())
        .invoke_handler(tauri::generate_handler![
            commands::open_url,
            commands::loopback_only,
            commands::custom_title_bar,
            mobile::android_bars,
            mobile::android_move_to_back,
            mobile::android_save_file,
            save_file::save_file,
            mobile::android_autofill_request,
            mobile::android_autofill_fill,
            mobile::android_autofill_status,
            mobile::android_autofill_setup,
            mobile::android_credential_request,
            mobile::android_credential_finish,
            mobile::android_credential_cancel,
            security_key::security_key_available,
            security_key::security_key_register,
            security_key::security_key_authenticate,
            security_key::security_key_pin,
            security_key::security_key_cancel,
            ssh_agent::ssh_agent_status,
            ssh_agent::ssh_agent_set_keys,
            ssh_agent::ssh_agent_attach,
            ssh_agent::ssh_agent_answer,
            ssh_agent::ssh_agent_setup,
            biometrics::biometric_status,
            biometrics::biometric_enable,
            biometrics::biometric_unlock,
            biometrics::biometric_cancel,
            biometrics::biometric_save,
            biometrics::biometric_renew,
            biometrics::biometric_load,
            biometrics::biometric_disable
        ])
        .setup(|app| {
            use tauri::Manager;
            #[cfg(target_os = "android")]
            biometrics::set_folder(app.path().app_data_dir()?);
            app.manage(ssh_agent::SshAgent::start(app.handle()));

            let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("Passky")
                .on_navigation(is_app_url)
                .disable_drag_drop_handler()
                .on_new_window(|_url, _features| tauri::webview::NewWindowResponse::Deny)
                .on_download(|_webview, event| {
                    matches!(
                        event,
                        tauri::webview::DownloadEvent::Requested { .. }
                            | tauri::webview::DownloadEvent::Finished { .. }
                    )
                });

            #[cfg(desktop)]
            let builder = builder
                .inner_size(1100.0, 720.0)
                .min_inner_size(360.0, 560.0)
                .decorations(!commands::custom_title_bar_enabled());

            let builder = match profile::directory() {
                Some(directory) => builder.data_directory(directory.join("webview")),
                None => builder,
            };

            builder.build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Passky");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_app_urls_are_navigable() {
        for allowed in [
            "tauri://localhost/index.html",
            "http://tauri.localhost/",
            "http://localhost:1420/",
        ] {
            assert!(is_app_url(&url::Url::parse(allowed).unwrap()), "{allowed}");
        }

        for blocked in [
            "https://evil.example/",
            "http://127.0.0.1:19000/x",
            "file:///etc/passwd",
            "https://tauri.localhost.evil.example/",
        ] {
            assert!(!is_app_url(&url::Url::parse(blocked).unwrap()), "{blocked}");
        }
    }
}
