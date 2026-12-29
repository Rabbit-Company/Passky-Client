//! Self-updates from GitHub releases, for builds made with the `updater`
//! feature. Flatpak, Snap and distribution packages are updated by their
//! package manager, so they never update themselves, even when built with it.
//!
//! The page only learns whether an update exists and asks to install it; the
//! signature check against the public key in tauri.updater.conf.json happens
//! inside the plugin before anything is installed.

use serde::Serialize;
use tauri::AppHandle;
use tauri::ipc::Channel;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FoundUpdate {
	pub version: String,
	pub current: String,
	pub notes: Option<String>,
	/// False where Passky can tell people about the update but should not
	/// replace itself: a .deb or .rpm belongs to the system's package manager,
	/// and a portable copy is replaced by unpacking the new download.
	pub installable: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
	pub downloaded: u64,
	pub total: Option<u64>,
}

fn sandboxed(variable: &dyn Fn(&str) -> bool) -> bool {
	variable("FLATPAK_ID") || variable("SNAP")
}

#[cfg_attr(not(all(feature = "updater", desktop)), allow(dead_code))]
/// On Linux only an AppImage replaces itself: it sets APPIMAGE to its path.
fn replaces_itself(linux: bool, variable: &dyn Fn(&str) -> bool) -> bool {
	!linux || variable("APPIMAGE")
}

fn is_set(name: &str) -> bool {
	std::env::var_os(name).is_some_and(|value| !value.is_empty())
}

pub fn supported() -> bool {
	cfg!(all(feature = "updater", desktop)) && !crate::profile::test() && !sandboxed(&is_set)
}

/// A portable copy learns about the update but is not replaced: the update is an installer, which would install
/// Passky on the computer the drive happens to be in.
#[cfg_attr(not(all(feature = "updater", desktop)), allow(dead_code))]
pub fn installable() -> bool {
	replaces_itself(cfg!(target_os = "linux"), &is_set) && !crate::profile::portable()
}

#[tauri::command]
pub fn update_supported() -> bool {
	supported()
}

#[cfg(all(feature = "updater", desktop))]
#[derive(Default)]
pub struct Pending(std::sync::Mutex<Option<tauri_plugin_updater::Update>>);

#[cfg(all(feature = "updater", desktop))]
#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<Option<FoundUpdate>, String> {
	use tauri::Manager;
	use tauri_plugin_updater::UpdaterExt;

	if !supported() {
		return Err("this copy of Passky is updated by its package manager".to_string());
	}

	let update = app
		.updater()
		.map_err(|error| error.to_string())?
		.check()
		.await
		.map_err(|error| error.to_string())?;
	let found = update.as_ref().map(|update| FoundUpdate {
		version: update.version.clone(),
		current: update.current_version.clone(),
		notes: update.body.clone().filter(|notes| !notes.trim().is_empty()),
		installable: installable(),
	});
	*app
		.state::<Pending>()
		.0
		.lock()
		.map_err(|_| "update state is unavailable")? = update;
	Ok(found)
}

#[cfg(all(feature = "updater", desktop))]
#[tauri::command]
pub async fn update_install(app: AppHandle, progress: Channel<Progress>) -> Result<(), String> {
	use tauri::Manager;

	if !supported() || !installable() {
		return Err("this copy of Passky can not update itself".to_string());
	}

	let update = app
		.state::<Pending>()
		.0
		.lock()
		.map_err(|_| "update state is unavailable")?
		.clone()
		.ok_or("check for updates first")?;

	let mut downloaded = 0u64;
	update
		.download_and_install(
			|chunk, total| {
				downloaded += chunk as u64;
				let _ = progress.send(Progress { downloaded, total });
			},
			|| {},
		)
		.await
		.map_err(|error| {
			eprintln!("Passky could not install the update: {error}");
			error.to_string()
		})?;

	app.restart()
}

#[cfg(not(all(feature = "updater", desktop)))]
#[tauri::command]
pub async fn update_check(_app: AppHandle) -> Result<Option<FoundUpdate>, String> {
	Err("this copy of Passky is updated by its package manager".to_string())
}

#[cfg(not(all(feature = "updater", desktop)))]
#[tauri::command]
pub async fn update_install(_app: AppHandle, _progress: Channel<Progress>) -> Result<(), String> {
	Err("this copy of Passky can not update itself".to_string())
}

#[cfg(test)]
mod tests {
	use super::*;

	fn with(names: &'static [&'static str]) -> impl Fn(&str) -> bool {
		move |name| names.contains(&name)
	}

	#[test]
	fn sandboxed_copies_leave_updates_to_their_store() {
		assert!(sandboxed(&with(&["FLATPAK_ID"])));
		assert!(sandboxed(&with(&["SNAP"])));
		assert!(!sandboxed(&with(&["APPIMAGE"])));
		assert!(!sandboxed(&with(&[])));
	}

	#[test]
	fn on_linux_only_an_appimage_replaces_itself() {
		assert!(replaces_itself(true, &with(&["APPIMAGE"])));
		assert!(!replaces_itself(true, &with(&[])));
		assert!(replaces_itself(false, &with(&[])));
	}
}
