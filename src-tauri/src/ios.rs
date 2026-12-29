//! Rust side of ios/Passky.swift. On other systems the commands answer that
//! they are unavailable, so the app can ask whether it runs on iOS.

use std::path::PathBuf;

use tauri::{Runtime, WebviewWindow};

#[cfg(target_os = "ios")]
mod native {
	use std::ffi::c_void;

	unsafe extern "C" {
		pub fn passky_ios_setup(webview: *mut c_void);
		pub fn passky_ios_theme(webview: *mut c_void, theme: i32);
		pub fn passky_ios_save_file(
			controller: *mut c_void,
			path: *const u8,
			path_length: usize,
			context: *mut c_void,
			done: extern "C" fn(*mut c_void, i32),
		);
		pub fn passky_ios_group_folder(buffer: *mut u8, capacity: usize) -> usize;
		pub fn passky_ios_credential_identities(json: *const u8, length: usize);
		pub fn passky_ios_copy_secret(text: *const u8, length: usize, seconds: f64);
	}
}

/// Copies a secret so that it stays on this device and leaves the clipboard by itself after `seconds`.
#[cfg(target_os = "ios")]
pub fn copy_secret(text: &str, seconds: u64) {
	unsafe { native::passky_ios_copy_secret(text.as_ptr(), text.len(), seconds as f64) }
}

/// The folder the app shares with its AutoFill extension.
#[cfg(target_os = "ios")]
pub fn group_folder() -> Option<PathBuf> {
	let mut buffer = vec![0u8; 4096];
	let length = unsafe { native::passky_ios_group_folder(buffer.as_mut_ptr(), buffer.len()) };
	if length == 0 {
		return None;
	}
	buffer.truncate(length);
	String::from_utf8(buffer).ok().map(PathBuf::from)
}

/// Where Face ID unlock keeps its files: the shared folder, so AutoFill can
/// open the vault too. Files that an earlier build kept in the app's own
/// folder move over.
#[cfg(target_os = "ios")]
pub fn biometric_folder(own: PathBuf) -> PathBuf {
	let Some(shared) = group_folder() else {
		return own;
	};
	for name in ["touch-id-unlock.json", "touch-id.json"] {
		let (old, new) = (own.join(name), shared.join(name));
		if old.exists() && !new.exists() {
			let _ = std::fs::rename(&old, &new);
		}
	}
	shared
}

/// The settings and other small values of Passky, one file per key in the
/// folder shared with AutoFill. The file name is the key in hex, so any key
/// makes a safe name. ios/AutoFill reads and writes the same files.
pub mod shared_store {
	use std::io::ErrorKind;
	use std::path::{Path, PathBuf};

	fn file(folder: &Path, key: &str) -> PathBuf {
		let name: String = key.bytes().map(|byte| format!("{byte:02x}")).collect();
		folder.join("store").join(name)
	}

	pub fn get(folder: &Path, key: &str) -> Result<Option<String>, String> {
		match std::fs::read_to_string(file(folder, key)) {
			Ok(value) => Ok(Some(value)),
			Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
			Err(error) => Err(error.to_string()),
		}
	}

	/// Writes to a temporary file first, so AutoFill never reads half a value.
	pub fn set(folder: &Path, key: &str, value: &str) -> Result<(), String> {
		let path = file(folder, key);
		if let Some(parent) = path.parent() {
			std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
		}
		let temporary = path.with_extension(format!("{}.tmp", std::process::id()));
		std::fs::write(&temporary, value).map_err(|error| error.to_string())?;
		std::fs::rename(&temporary, &path).map_err(|error| error.to_string())
	}

	pub fn remove(folder: &Path, key: &str) -> Result<(), String> {
		match std::fs::remove_file(file(folder, key)) {
			Err(error) if error.kind() != ErrorKind::NotFound => Err(error.to_string()),
			_ => Ok(()),
		}
	}

	#[cfg(test)]
	mod tests {
		use super::*;

		#[test]
		fn keeps_values_in_files_named_after_the_key() {
			let folder = std::env::temp_dir().join(format!("passky-shared-store-{}", std::process::id()));
			let _ = std::fs::remove_dir_all(&folder);
			assert_eq!(get(&folder, "settings").unwrap(), None);
			set(&folder, "settings", "{\"theme\":\"dark\"}").unwrap();
			set(&folder, "../escape", "kept inside").unwrap();
			assert_eq!(
				get(&folder, "settings").unwrap().as_deref(),
				Some("{\"theme\":\"dark\"}")
			);
			assert!(folder.join("store").join("73657474696e6773").exists());
			assert_eq!(
				get(&folder, "../escape").unwrap().as_deref(),
				Some("kept inside")
			);
			remove(&folder, "settings").unwrap();
			remove(&folder, "settings").unwrap();
			assert_eq!(get(&folder, "settings").unwrap(), None);
			std::fs::remove_dir_all(&folder).unwrap();
		}
	}
}

#[cfg(target_os = "ios")]
fn store_folder() -> Result<PathBuf, String> {
	group_folder().ok_or_else(|| "unavailable".to_string())
}

#[cfg(not(target_os = "ios"))]
fn store_folder() -> Result<PathBuf, String> {
	Err("unavailable".to_string())
}

#[tauri::command]
pub fn ios_store_get(key: String) -> Result<Option<String>, String> {
	shared_store::get(&store_folder()?, &key)
}

#[tauri::command]
pub fn ios_store_set(key: String, value: String) -> Result<(), String> {
	shared_store::set(&store_folder()?, &key, &value)
}

#[tauri::command]
pub fn ios_store_remove(key: String) -> Result<(), String> {
	shared_store::remove(&store_folder()?, &key)
}

/// Replaces the logins and passkeys iOS suggests for Passky, see
/// src/ui/credential-identities.ts.
#[tauri::command]
pub fn ios_credential_identities(json: String) -> Result<(), String> {
	#[cfg(target_os = "ios")]
	{
		unsafe { native::passky_ios_credential_identities(json.as_ptr(), json.len()) };
		Ok(())
	}

	#[cfg(not(target_os = "ios"))]
	{
		let _ = json;
		Err("unavailable".into())
	}
}

/// Makes the web view behave like an app and follow the system text size.
#[tauri::command]
pub fn ios_setup<R: Runtime>(window: WebviewWindow<R>) -> Result<(), String> {
	#[cfg(target_os = "ios")]
	return window
		.with_webview(|webview| unsafe { native::passky_ios_setup(webview.inner()) })
		.map_err(|error| error.to_string());

	#[cfg(not(target_os = "ios"))]
	{
		let _ = window;
		Err("unavailable".into())
	}
}

/// Gives the system parts of the app the theme of Passky. Without a theme
/// they follow the system.
#[tauri::command]
pub fn ios_theme<R: Runtime>(
	window: WebviewWindow<R>,
	theme: Option<String>,
) -> Result<(), String> {
	let style = match theme.as_deref() {
		Some("light") => 1,
		Some("dark") => 2,
		_ => 0,
	};

	#[cfg(target_os = "ios")]
	return window
		.with_webview(move |webview| unsafe { native::passky_ios_theme(webview.inner(), style) })
		.map_err(|error| error.to_string());

	#[cfg(not(target_os = "ios"))]
	{
		let _ = (window, style);
		Err("unavailable".into())
	}
}

#[cfg(target_os = "ios")]
extern "C" fn saved(context: *mut std::ffi::c_void, outcome: i32) {
	let sender = unsafe { Box::from_raw(context.cast::<tokio::sync::oneshot::Sender<i32>>()) };
	let _ = sender.send(outcome);
}

/// Shows the Files picker to save an export. Gives back whether it was saved.
#[cfg(target_os = "ios")]
pub async fn save_file<R: Runtime>(
	window: WebviewWindow<R>,
	name: &str,
	content: &str,
) -> Result<bool, String> {
	let file_name = std::path::Path::new(name)
		.file_name()
		.filter(|file_name| !file_name.is_empty())
		.ok_or_else(|| "invalid name".to_string())?
		.to_owned();
	let folder = std::env::temp_dir().join("passky-export");
	std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
	let path = folder.join(file_name);
	std::fs::write(&path, content).map_err(|error| error.to_string())?;

	let written = path.clone();
	let (sender, receiver) = tokio::sync::oneshot::channel::<i32>();
	let context = Box::into_raw(Box::new(sender)).cast::<std::ffi::c_void>() as usize;
	let shown = window.with_webview(move |webview| {
		let path = path.to_string_lossy().into_owned();
		unsafe {
			native::passky_ios_save_file(
				webview.view_controller(),
				path.as_ptr(),
				path.len(),
				context as *mut std::ffi::c_void,
				saved,
			)
		}
	});
	if let Err(error) = shown {
		let _ = std::fs::remove_file(&written);
		drop(unsafe {
			Box::from_raw((context as *mut std::ffi::c_void).cast::<tokio::sync::oneshot::Sender<i32>>())
		});
		return Err(error.to_string());
	}

	match receiver.await {
		Ok(1) => Ok(true),
		Ok(0) => Ok(false),
		_ => {
			let _ = std::fs::remove_file(&written);
			Err("The file could not be saved".into())
		}
	}
}
