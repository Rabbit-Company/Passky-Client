// Copies secrets and clears them again.
//
// On Linux this goes through the GTK clipboard of the window, the way every GTK app copies. The clipboard plugin uses
// arboard, which reaches Wayland only through the data control protocol that GNOME does not offer, and falls back to
// X11. Flatpak and Snap give no X11 on a Wayland desktop, so copying failed there.

use tauri::AppHandle;

#[cfg(target_os = "linux")]
mod system {
	use tauri::AppHandle;
	use tokio::sync::oneshot;

	fn clipboard() -> gtk::Clipboard {
		gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD)
	}

	/// GTK may only be used on the main thread.
	async fn on_main_thread<T: Send + 'static>(
		app: &AppHandle,
		work: impl FnOnce(oneshot::Sender<T>) + Send + 'static,
	) -> Result<T, String> {
		let (sender, receiver) = oneshot::channel();
		app
			.run_on_main_thread(move || work(sender))
			.map_err(|error| error.to_string())?;
		receiver
			.await
			.map_err(|_| "the clipboard did not answer".to_string())
	}

	pub async fn write(
		app: &AppHandle,
		text: String,
		_clear_after: Option<u64>,
	) -> Result<(), String> {
		on_main_thread(app, move |done| {
			clipboard().set_text(&text);
			let _ = done.send(());
		})
		.await
	}

	pub async fn clear(app: &AppHandle, expected: String) -> Result<(), String> {
		on_main_thread(app, move |done| {
			clipboard().request_text(move |clipboard, current| {
				// Leave the clipboard alone when something else was copied since.
				if current.is_none_or(|current| current == expected) {
					clipboard.set_text("");
					clipboard.clear();
				}
				let _ = done.send(());
			});
		})
		.await
	}
}

#[cfg(not(target_os = "linux"))]
mod system {
	use tauri::AppHandle;
	use tauri_plugin_clipboard_manager::ClipboardExt;

	/// A secret is one Passky clears again after `clear_after` seconds. It is written so that the system keeps it to
	/// itself where it can: out of clipboard history and cloud sync on Windows, marked as concealed on macOS, hidden
	/// from the preview on Android, and on iOS not sent to other devices and gone by itself when the time is up.
	pub async fn write(
		app: &AppHandle,
		text: String,
		clear_after: Option<u64>,
	) -> Result<(), String> {
		let Some(seconds) = clear_after else {
			return app
				.clipboard()
				.write_text(text)
				.map_err(|error| error.to_string());
		};

		// iOS suspends Passky soon after it leaves the screen, so its own timer never clears what was copied. The
		// clipboard of iOS takes an expiry and does it itself.
		#[cfg(target_os = "ios")]
		{
			let _ = app;
			crate::ios::copy_secret(&text, seconds);
			Ok(())
		}

		#[cfg(not(target_os = "ios"))]
		{
			let _ = seconds;
			app
				.clipboard()
				.write_secret(text)
				.map_err(|error| error.to_string())
		}
	}

	pub async fn clear(app: &AppHandle, expected: String) -> Result<(), String> {
		let current = app.clipboard().read_text().ok();
		if current.is_none_or(|current| current == expected) {
			app.clipboard().clear().map_err(|error| error.to_string())?;
		}
		Ok(())
	}
}

#[tauri::command]
pub async fn clipboard_write(
	app: AppHandle,
	text: String,
	clear_after: Option<u64>,
) -> Result<(), String> {
	system::write(&app, text, clear_after).await
}

#[tauri::command]
pub async fn clipboard_clear(app: AppHandle, expected: String) -> Result<(), String> {
	system::clear(&app, expected).await
}
