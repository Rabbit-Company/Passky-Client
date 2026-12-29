mod biometrics;
mod clipboard;
mod commands;
mod ios;
mod mobile;
mod profile;
mod save_file;
mod security_key;
mod ssh_agent;
mod storage_request;
mod updater;
mod vault_files;
mod vault_folders;

use tauri::{WebviewUrl, WebviewWindowBuilder};

pub fn is_app_url(url: &url::Url) -> bool {
	(url.scheme() == "tauri" && url.host_str() == Some("localhost"))
		|| (url.scheme() == "http" && url.host_str() == Some("tauri.localhost"))
		|| (cfg!(debug_assertions)
			&& url.scheme() == "http"
			&& url.host_str() == Some("localhost")
			&& url.port() == Some(1420))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
	if let Err(folder) = profile::prepare() {
		profile::explain_unwritable(&folder);
		return;
	}

	let builder = tauri::Builder::default();

	#[cfg(all(feature = "updater", desktop))]
	let builder = builder
		.plugin(tauri_plugin_updater::Builder::new().build())
		.manage(updater::Pending::default());

	builder
		.plugin(tauri_plugin_clipboard_manager::init())
		.plugin(tauri_plugin_opener::init())
		.plugin(mobile::plugin())
		.manage(security_key::Keys::new())
		.manage(biometrics::Biometrics::default())
		.invoke_handler(tauri::generate_handler![
			commands::open_url,
			clipboard::clipboard_write,
			clipboard::clipboard_clear,
			commands::loopback_only,
			commands::app_store,
			commands::custom_title_bar,
			mobile::android_bars,
			mobile::android_move_to_back,
			ios::ios_setup,
			ios::ios_theme,
			ios::ios_store_get,
			ios::ios_store_set,
			ios::ios_store_remove,
			ios::ios_credential_identities,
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
			biometrics::biometric_disable,
			updater::update_supported,
			updater::update_check,
			updater::update_install,
			vault_files::vault_list,
			vault_files::vault_read,
			vault_files::vault_write,
			vault_files::vault_remove,
			vault_files::vault_backups,
			vault_files::vault_backup_read,
			vault_files::vault_sync_read,
			vault_files::vault_sync_write,
			vault_files::vault_choose,
			vault_folders::vault_folder_available,
			vault_folders::vault_folder_choose,
			vault_folders::vault_folder_read,
			vault_folders::vault_folder_write,
			vault_folders::vault_folder_remove,
			storage_request::storage_request
		])
		.setup(|app| {
			use tauri::Manager;
			#[cfg(any(target_os = "android", target_os = "macos"))]
			biometrics::set_folder(app.path().app_data_dir()?);
			#[cfg(target_os = "ios")]
			biometrics::set_folder(ios::biometric_folder(app.path().app_data_dir()?));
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
			let builder = {
				let available = app
					.primary_monitor()
					.ok()
					.flatten()
					.map(|monitor| f64::from(monitor.work_area().size.height) / monitor.scale_factor());
				builder
					.inner_size(1100.0, window_height(available))
					.min_inner_size(360.0, MIN_WINDOW_HEIGHT)
					.decorations(!commands::custom_title_bar_enabled())
			};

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

#[cfg(desktop)]
const WINDOW_HEIGHT: f64 = 800.0;
#[cfg(desktop)]
const MIN_WINDOW_HEIGHT: f64 = 560.0;
#[cfg(desktop)]
const WINDOW_FRAME: f64 = 48.0;

#[cfg(desktop)]
fn window_height(available: Option<f64>) -> f64 {
	match available {
		Some(height) if height.is_finite() => WINDOW_HEIGHT
			.min(height - WINDOW_FRAME)
			.max(MIN_WINDOW_HEIGHT),
		_ => WINDOW_HEIGHT,
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[cfg(desktop)]
	#[test]
	fn a_new_window_is_never_taller_than_the_screen() {
		assert_eq!(window_height(None), 800.0);
		assert_eq!(window_height(Some(1080.0)), 800.0);
		assert_eq!(window_height(Some(848.0)), 800.0);
		assert_eq!(window_height(Some(728.0)), 680.0);
		assert_eq!(window_height(Some(500.0)), 560.0);
		assert_eq!(window_height(Some(f64::NAN)), 800.0);
	}

	#[test]
	fn only_app_urls_are_navigable() {
		for allowed in ["tauri://localhost/index.html", "http://tauri.localhost/"] {
			assert!(is_app_url(&url::Url::parse(allowed).unwrap()), "{allowed}");
		}
		assert_eq!(
			is_app_url(&url::Url::parse("http://localhost:1420/").unwrap()),
			cfg!(debug_assertions)
		);

		for blocked in [
			"https://evil.example/",
			"tauri://evil.example/",
			"https://tauri.localhost/",
			"http://tauri.localhost.evil.example/",
			"http://127.0.0.1:19000/x",
			"http://localhost:19000/x",
			"file:///etc/passwd",
			"https://tauri.localhost.evil.example/",
		] {
			assert!(!is_app_url(&url::Url::parse(blocked).unwrap()), "{blocked}");
		}
	}
}
