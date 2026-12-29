#[cfg(desktop)]
use std::path::PathBuf;

#[cfg(target_os = "linux")]
pub(crate) async fn choose(window: &tauri::WebviewWindow, name: &str) -> Option<PathBuf> {
	rfd::AsyncFileDialog::new()
		.set_file_name(name)
		.set_parent(window)
		.save_file()
		.await
		.map(|file| file.path().to_path_buf())
}

#[cfg(all(desktop, not(target_os = "linux")))]
pub(crate) async fn choose(window: &tauri::WebviewWindow, name: &str) -> Option<PathBuf> {
	let (sender, receiver) = tokio::sync::oneshot::channel();
	let name = name.to_string();
	let parent = window.clone();
	window
		.run_on_main_thread(move || {
			let _ = sender.send(
				rfd::FileDialog::new()
					.set_file_name(&name)
					.set_parent(&parent)
					.save_file(),
			);
		})
		.ok()?;
	receiver.await.ok().flatten()
}

#[cfg(desktop)]
#[tauri::command]
pub async fn save_file(
	window: tauri::WebviewWindow,
	name: String,
	content: String,
) -> Result<bool, String> {
	let Some(path) = choose(&window, &name).await else {
		return Ok(false);
	};
	std::fs::write(&path, content).map_err(|error| error.to_string())?;
	Ok(true)
}

#[cfg(target_os = "ios")]
#[tauri::command]
pub async fn save_file(
	window: tauri::WebviewWindow,
	name: String,
	content: String,
) -> Result<bool, String> {
	crate::ios::save_file(window, &name, &content).await
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn save_file(_name: String, _content: String) -> Result<bool, String> {
	Err("unavailable".into())
}
