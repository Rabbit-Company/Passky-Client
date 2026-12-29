use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

pub fn external_url(value: &str) -> Result<url::Url, String> {
	let url = url::Url::parse(value).map_err(|_| "invalid link".to_string())?;

	if url.scheme() != "https"
		|| url.host_str().is_none()
		|| !url.username().is_empty()
		|| url.password().is_some()
	{
		return Err("only https links can be opened".to_string());
	}

	Ok(url)
}

pub fn custom_title_bar_enabled() -> bool {
	cfg!(windows) || std::env::var_os("PASSKY_CUSTOM_TITLE_BAR").is_some_and(|value| value == "1")
}

#[tauri::command]
pub fn custom_title_bar() -> bool {
	custom_title_bar_enabled()
}

/// Whether this build comes from Apple's App Store: the iOS app, or the Mac app, which only the App Store build runs in
/// the sandbox. Apple allows no other way to buy Premium there.
#[tauri::command]
pub fn app_store() -> bool {
	cfg!(target_os = "ios")
		|| (cfg!(target_os = "macos") && std::env::var_os("APP_SANDBOX_CONTAINER_ID").is_some())
}

#[tauri::command]
pub fn loopback_only() -> bool {
	crate::profile::test()
}

#[tauri::command]
pub fn open_url(app: AppHandle, url: String) -> Result<(), String> {
	if loopback_only() {
		return Err("links are not opened in a test profile".to_string());
	}
	let url = external_url(&url)?;

	app
		.opener()
		.open_url(url.as_str(), None::<&str>)
		.map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn opens_only_plain_https_links() {
		assert!(external_url("https://passky.org/login").is_ok());

		for blocked in [
			"http://passky.org",
			"javascript:alert(1)",
			"file:///etc/passwd",
			"https://user:pass@passky.org",
			"mailto:info@passky.org",
			"not a url",
			"smb://share/x",
		] {
			assert!(external_url(blocked).is_err(), "{blocked}");
		}
	}
}
