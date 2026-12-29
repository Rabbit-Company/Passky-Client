//! Local vaults: one file each, in the `vaults` folder of Passky's data, so they travel with the portable app.
//!
//! The file is already encrypted when it gets here (src/vault-file), and this code never sees a key or a password.
//! Its job is that a save never costs a vault:
//!
//! - A save writes a new file beside the vault, reads it back, and only then puts it in the vault's place. A crash
//!   or a full disk leaves the vault as it was.
//! - A save names the version it replaces. When the file is another one by then, the save is refused and the app
//!   takes in the other changes first, so two windows never save over each other.
//! - Only one save runs at a time, also when Passky is open twice: a save holds a lock on `vaults/.lock` from the
//!   moment it reads the version until the new file is in place.
//! - The file a save replaces is kept as a backup in `vaults/backups/<name>`: the last ten, and the last one of
//!   each of the thirty newest days before those.
//! - A new master password removes the backups, because the old password still opens them.
//!
//! A vault that is synced also has a note in `vaults/sync/<name>.json`: what this device and the storage last agreed
//! on. It holds nothing but an encrypted copy of the vault and the name the storage gave that copy.
//!
//! The name of a vault becomes the name of its file, so it takes letters, numbers, spaces, `-` and `_` and nothing
//! that could lead out of the folder.
//!
//! The computers and iOS keep vaults this way. Android does not yet.

#[cfg(not(target_os = "android"))]
pub use files::*;

#[cfg(not(target_os = "android"))]
mod files {
	use std::fs;
	use std::io::{self, Write};
	use std::path::{Path, PathBuf};
	use std::sync::{Mutex, MutexGuard};
	use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

	use base64::Engine;
	use base64::engine::general_purpose::STANDARD_NO_PAD;
	use sha2::{Digest, Sha256};

	const FOLDER: &str = "vaults";
	const BACKUPS: &str = "backups";
	const SYNC: &str = "sync";
	pub(crate) const ENDING: &str = "passky";
	/// As large as a vault file gets (MAX_VAULT_FILE in src/vault-file/format.ts).
	pub(crate) const MAX_FILE: u64 = 256 * 1024 * 1024;
	const MAX_NAME: usize = 64;
	/// How many of the newest backups are kept whatever their age.
	const RECENT_BACKUPS: usize = 10;
	/// For how many days before those the last backup of the day is kept.
	const DAILY_BACKUPS: usize = 30;
	const DAY: u64 = 24 * 60 * 60 * 1000;
	/// A half written file from a save that never finished is removed once it is this old.
	const STALE: Duration = Duration::from_secs(60 * 60);
	/// Other programs, such as a virus scanner, can hold the vault open for a moment, mostly on Windows.
	const REPLACE_ATTEMPTS: u32 = 5;
	const REPLACE_PAUSE: Duration = Duration::from_millis(40);

	/// One save at a time in this copy of Passky.
	static SAVING: Mutex<()> = Mutex::new(());
	/// The file that a save locks, so that another copy of Passky on this computer waits for it.
	const LOCK: &str = ".lock";
	/// How long a save waits for another copy of Passky to finish its own.
	pub(crate) const TURN_WAIT: Duration = Duration::from_secs(10);
	const TURN_PAUSE: Duration = Duration::from_millis(25);

	/// Held while a save reads what is there and puts the new file in its place. Letting go of it ends the turn.
	pub(crate) struct Turn {
		_here: MutexGuard<'static, ()>,
		_everywhere: Option<fs::File>,
	}

	/// Waits for the turn to save: after every other save in this copy of Passky, and in any other copy of it that
	/// runs on this computer, such as a second window that was started on its own.
	pub(crate) fn take_turn(folder: &Path, wait: Duration) -> Result<Turn, Failure> {
		let here = SAVING
			.lock()
			.unwrap_or_else(|poisoned| poisoned.into_inner());
		make_folder(folder)?;

		let mut options = fs::OpenOptions::new();
		options.write(true).create(true).truncate(false);
		#[cfg(unix)]
		{
			use std::os::unix::fs::OpenOptionsExt;
			options.mode(0o600);
		}
		let file = options.open(folder.join(LOCK))?;
		let started = Instant::now();
		loop {
			match file.try_lock() {
				Ok(()) => {
					return Ok(Turn {
						_here: here,
						_everywhere: Some(file),
					});
				}
				Err(fs::TryLockError::WouldBlock) if started.elapsed() < wait => {
					std::thread::sleep(TURN_PAUSE);
				}
				Err(fs::TryLockError::WouldBlock) => {
					return Err(Failure::Other(
						"another copy of Passky is saving, try again in a moment".into(),
					));
				}
				// Some network drives know no locks. The version check of every save still holds there.
				Err(fs::TryLockError::Error(_)) => {
					return Ok(Turn {
						_here: here,
						_everywhere: None,
					});
				}
			}
		}
	}

	#[derive(Debug, PartialEq)]
	pub(crate) enum Failure {
		InvalidName,
		Exists,
		Changed,
		TooLarge,
		Other(String),
	}

	impl Failure {
		/// What the page is told. It knows the first four by these words (src/platform/tauri.ts).
		pub(crate) fn code(self) -> String {
			match self {
				Failure::InvalidName => "invalid-name".into(),
				Failure::Exists => "exists".into(),
				Failure::Changed => "changed".into(),
				Failure::TooLarge => "too-large".into(),
				Failure::Other(detail) => detail,
			}
		}
	}

	impl From<io::Error> for Failure {
		fn from(error: io::Error) -> Self {
			Failure::Other(error.to_string())
		}
	}

	#[derive(serde::Serialize)]
	pub struct Stored {
		text: String,
		version: String,
	}

	#[derive(serde::Serialize)]
	pub struct Chosen {
		name: String,
		text: String,
		/// Where the file is, when this copy of Passky can keep a vault in sync with it (vault_folders.rs).
		path: Option<String>,
	}

	fn allowed(character: char) -> bool {
		character.is_alphanumeric() || matches!(character, ' ' | '-' | '_')
	}

	/// Names that Windows keeps for devices.
	fn reserved(name: &str) -> bool {
		let lower = name.to_lowercase();
		let numbered = |prefix: &str| {
			lower.strip_prefix(prefix).is_some_and(|rest| {
				let mut rest = rest.chars();
				matches!(
					(rest.next(), rest.next()),
					(Some('0'..='9' | '¹' | '²' | '³'), None)
				)
			})
		};
		matches!(lower.as_str(), "con" | "prn" | "aux" | "nul") || numbered("com") || numbered("lpt")
	}

	pub(crate) fn valid_name(name: &str) -> bool {
		let length = name.chars().count();
		(1..=MAX_NAME).contains(&length)
			&& name.chars().all(allowed)
			&& !name.starts_with(' ')
			&& !name.ends_with(' ')
			&& !reserved(name)
	}

	/// A name for a file the person picked, from the name that file has.
	#[cfg(desktop)]
	pub(super) fn name_from(path: &Path) -> String {
		let stem = path
			.file_stem()
			.map(|stem| stem.to_string_lossy().into_owned())
			.unwrap_or_default();
		let kept: String = stem
			.chars()
			.filter(|&character| allowed(character))
			.take(MAX_NAME)
			.collect();
		let name = kept.trim().to_string();
		if valid_name(&name) {
			name
		} else {
			"Vault".into()
		}
	}

	fn file(folder: &Path, name: &str) -> PathBuf {
		folder.join(format!("{name}.{ENDING}"))
	}

	fn backups(folder: &Path, name: &str) -> PathBuf {
		folder.join(BACKUPS).join(name)
	}

	fn sync_note(folder: &Path, name: &str) -> PathBuf {
		folder.join(SYNC).join(format!("{name}.json"))
	}

	pub(crate) fn version(content: &[u8]) -> String {
		STANDARD_NO_PAD.encode(Sha256::digest(content))
	}

	pub(crate) fn now() -> u64 {
		SystemTime::now()
			.duration_since(UNIX_EPOCH)
			.map(|elapsed| elapsed.as_millis() as u64)
			.unwrap_or(0)
	}

	/// Only the person Passky runs as may look into the folder, where the system knows such a rule.
	fn make_folder(folder: &Path) -> io::Result<()> {
		let mut builder = fs::DirBuilder::new();
		builder.recursive(true);
		#[cfg(unix)]
		{
			use std::os::unix::fs::DirBuilderExt;
			builder.mode(0o700);
		}
		builder.create(folder)
	}

	/// Makes the file, which must not be there yet, and waits until the disk has it.
	pub(crate) fn write_new(path: &Path, content: &[u8]) -> io::Result<()> {
		let mut options = fs::OpenOptions::new();
		options.write(true).create_new(true);
		#[cfg(unix)]
		{
			use std::os::unix::fs::OpenOptionsExt;
			options.mode(0o600);
		}
		let mut file = options.open(path)?;
		file.write_all(content)?;
		file.sync_all()?;
		drop(file);

		if fs::read(path)? != content {
			return Err(io::Error::other(
				"the file does not read back as it was written",
			));
		}
		Ok(())
	}

	pub(crate) fn read_optional(path: &Path) -> Result<Option<Vec<u8>>, Failure> {
		let size = match fs::metadata(path) {
			Ok(metadata) => metadata.len(),
			Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
			Err(error) => return Err(error.into()),
		};
		if size > MAX_FILE {
			return Err(Failure::TooLarge);
		}
		Ok(Some(fs::read(path)?))
	}

	pub(crate) fn text_of(content: Vec<u8>) -> Result<String, Failure> {
		String::from_utf8(content).map_err(|_| Failure::Other("the file is not text".into()))
	}

	pub(crate) fn replace(temporary: &Path, path: &Path) -> io::Result<()> {
		let mut attempt = 1;
		loop {
			match fs::rename(temporary, path) {
				Ok(()) => return Ok(()),
				Err(error) if attempt >= REPLACE_ATTEMPTS => return Err(error),
				Err(_) => {
					attempt += 1;
					std::thread::sleep(REPLACE_PAUSE);
				}
			}
		}
	}

	/// Makes sure the folder itself remembers the new file after a power cut. Windows has no such step.
	pub(crate) fn settle(folder: &Path) {
		#[cfg(unix)]
		let _ = fs::File::open(folder).and_then(|folder| folder.sync_all());
		#[cfg(not(unix))]
		let _ = folder;
	}

	fn clear_stale(folder: &Path) {
		let Ok(entries) = fs::read_dir(folder) else {
			return;
		};
		for entry in entries.flatten() {
			let name = entry.file_name();
			let name = name.to_string_lossy();
			let old = entry
				.metadata()
				.and_then(|metadata| metadata.modified())
				.ok()
				.and_then(|modified| modified.elapsed().ok())
				.is_some_and(|age| age > STALE);
			if name.starts_with('.') && name.ends_with(".tmp") && old {
				let _ = fs::remove_file(entry.path());
			}
		}
	}

	/// Which backups stay, given when each was made: the newest ones, then the last one of each day before them.
	pub(super) fn kept(times: &[u64]) -> Vec<u64> {
		let mut newest_first = times.to_vec();
		newest_first.sort_unstable_by(|first, second| second.cmp(first));
		newest_first.dedup();

		let mut kept: Vec<u64> = newest_first.iter().take(RECENT_BACKUPS).copied().collect();
		let mut days: Vec<u64> = Vec::new();
		for &time in newest_first.iter().skip(RECENT_BACKUPS) {
			let day = time / DAY;
			if days.last() == Some(&day) {
				continue;
			}
			if days.len() == DAILY_BACKUPS {
				break;
			}
			days.push(day);
			kept.push(time);
		}
		kept
	}

	fn backup_time(path: &Path) -> Option<u64> {
		if path.extension()?.to_str()? != ENDING {
			return None;
		}
		path.file_stem()?.to_str()?.parse().ok()
	}

	pub(super) fn backup_times(folder: &Path, name: &str) -> Vec<u64> {
		let mut times: Vec<u64> = fs::read_dir(backups(folder, name))
			.map(|entries| {
				entries
					.flatten()
					.filter_map(|entry| backup_time(&entry.path()))
					.collect()
			})
			.unwrap_or_default();
		times.sort_unstable();
		times
	}

	/// Keeps the file that is about to be replaced, then drops the backups that are no longer needed.
	fn keep_backup(folder: &Path, name: &str, current: &Path, now: u64) -> io::Result<()> {
		let directory = backups(folder, name);
		make_folder(&directory)?;

		let mut time = now;
		let target = loop {
			let candidate = directory.join(format!("{time}.{ENDING}"));
			if !candidate.exists() {
				break candidate;
			}
			time += 1;
		};
		fs::copy(current, target)?;

		let times = backup_times(folder, name);
		let stay = kept(&times);
		for time in times.iter().filter(|time| !stay.contains(time)) {
			let _ = fs::remove_file(directory.join(format!("{time}.{ENDING}")));
		}
		Ok(())
	}

	pub(super) fn list(folder: &Path) -> Result<Vec<String>, Failure> {
		let entries = match fs::read_dir(folder) {
			Ok(entries) => entries,
			Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
			Err(error) => return Err(error.into()),
		};

		let mut names: Vec<String> = entries
			.flatten()
			.filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
			.filter_map(|entry| {
				let path = entry.path();
				let name = path.file_stem()?.to_str()?.to_string();
				(path.extension()?.to_str()? == ENDING && valid_name(&name)).then_some(name)
			})
			.collect();
		names.sort_by_key(|name| name.to_lowercase());
		Ok(names)
	}

	pub(super) fn read(folder: &Path, name: &str) -> Result<Option<Stored>, Failure> {
		if !valid_name(name) {
			return Err(Failure::InvalidName);
		}
		let Some(content) = read_optional(&file(folder, name))? else {
			return Ok(None);
		};
		let version = version(&content);
		Ok(Some(Stored {
			text: text_of(content)?,
			version,
		}))
	}

	pub(super) fn write(
		folder: &Path,
		name: &str,
		text: &str,
		replaces: Option<&str>,
		forget_backups: bool,
		now: u64,
	) -> Result<String, Failure> {
		if !valid_name(name) {
			return Err(Failure::InvalidName);
		}
		if text.len() as u64 > MAX_FILE {
			return Err(Failure::TooLarge);
		}

		let _turn = take_turn(folder, TURN_WAIT)?;
		clear_stale(folder);

		let path = file(folder, name);
		let current = read_optional(&path)?;
		match (&current, replaces) {
			(Some(_), None) => return Err(Failure::Exists),
			(None, Some(_)) => return Err(Failure::Changed),
			(Some(content), Some(expected)) if version(content) != expected => {
				return Err(Failure::Changed);
			}
			_ => {}
		}

		if current.is_none() {
			// A new vault replaces nothing, and making the file fails when another one took the name meanwhile.
			if let Err(error) = write_new(&path, text.as_bytes()) {
				if error.kind() == io::ErrorKind::AlreadyExists {
					return Err(Failure::Exists);
				}
				let _ = fs::remove_file(&path);
				return Err(error.into());
			}
		} else {
			let temporary = folder.join(format!(".{name}.{}-{now}.tmp", std::process::id()));
			let _ = fs::remove_file(&temporary);
			if let Err(error) = write_new(&temporary, text.as_bytes()) {
				let _ = fs::remove_file(&temporary);
				return Err(error.into());
			}
			// A backup that can not be made does not stop the save: the change the person made matters more.
			if !forget_backups {
				let _ = keep_backup(folder, name, &path, now);
			}
			if let Err(error) = replace(&temporary, &path) {
				let _ = fs::remove_file(&temporary);
				return Err(error.into());
			}
		}
		settle(folder);

		if forget_backups {
			let _ = fs::remove_dir_all(backups(folder, name));
		}
		Ok(version(text.as_bytes()))
	}

	/// When each backup of the vault was made, the newest first.
	pub(super) fn list_backups(folder: &Path, name: &str) -> Result<Vec<u64>, Failure> {
		if !valid_name(name) {
			return Err(Failure::InvalidName);
		}
		let mut times = backup_times(folder, name);
		times.reverse();
		Ok(times)
	}

	/// The backup made at `time`, or nothing when it was removed meanwhile.
	pub(super) fn read_backup(
		folder: &Path,
		name: &str,
		time: u64,
	) -> Result<Option<String>, Failure> {
		if !valid_name(name) {
			return Err(Failure::InvalidName);
		}
		let path = backups(folder, name).join(format!("{time}.{ENDING}"));
		read_optional(&path)?.map(text_of).transpose()
	}

	/// What this device noted about the sync of the vault, or nothing when it never synced.
	pub(super) fn read_sync(folder: &Path, name: &str) -> Result<Option<String>, Failure> {
		if !valid_name(name) {
			return Err(Failure::InvalidName);
		}
		read_optional(&sync_note(folder, name))?
			.map(text_of)
			.transpose()
	}

	/// Keeps the note about the sync of the vault, or removes it when there is nothing to note any more.
	pub(super) fn write_sync(
		folder: &Path,
		name: &str,
		text: Option<&str>,
		now: u64,
	) -> Result<(), Failure> {
		if !valid_name(name) {
			return Err(Failure::InvalidName);
		}
		let _turn = take_turn(folder, TURN_WAIT)?;
		let path = sync_note(folder, name);
		let Some(text) = text else {
			return match fs::remove_file(path) {
				Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error.into()),
				_ => Ok(()),
			};
		};
		if text.len() as u64 > MAX_FILE + 1024 {
			return Err(Failure::TooLarge);
		}

		let directory = folder.join(SYNC);
		make_folder(&directory)?;
		let temporary = directory.join(format!(".{name}.{}-{now}.tmp", std::process::id()));
		let _ = fs::remove_file(&temporary);
		let written = write_new(&temporary, text.as_bytes()).and_then(|()| replace(&temporary, &path));
		if let Err(error) = written {
			let _ = fs::remove_file(&temporary);
			return Err(error.into());
		}
		settle(&directory);
		Ok(())
	}

	pub(super) fn remove(folder: &Path, name: &str) -> Result<(), Failure> {
		if !valid_name(name) {
			return Err(Failure::InvalidName);
		}
		if !folder.exists() {
			return Ok(());
		}
		let _turn = take_turn(folder, TURN_WAIT)?;

		let _ = fs::remove_file(sync_note(folder, name));
		match fs::remove_file(file(folder, name)) {
			Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error.into()),
			_ => {}
		}
		match fs::remove_dir_all(backups(folder, name)) {
			Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error.into()),
			_ => Ok(()),
		}
	}

	pub(crate) fn folder(app: &tauri::AppHandle) -> Result<PathBuf, String> {
		use tauri::Manager;
		let data = match crate::profile::directory() {
			Some(directory) => directory,
			None => app
				.path()
				.app_data_dir()
				.map_err(|error| error.to_string())?,
		};
		Ok(data.join(FOLDER))
	}

	#[cfg(all(desktop, target_os = "linux"))]
	async fn pick(window: &tauri::WebviewWindow) -> Option<PathBuf> {
		rfd::AsyncFileDialog::new()
			.add_filter("Passky", &[ENDING])
			.set_parent(window)
			.pick_file()
			.await
			.map(|file| file.path().to_path_buf())
	}

	#[cfg(all(desktop, not(target_os = "linux")))]
	async fn pick(window: &tauri::WebviewWindow) -> Option<PathBuf> {
		let (sender, receiver) = tokio::sync::oneshot::channel();
		let parent = window.clone();
		window
			.run_on_main_thread(move || {
				let _ = sender.send(
					rfd::FileDialog::new()
						.add_filter("Passky", &[ENDING])
						.set_parent(&parent)
						.pick_file(),
				);
			})
			.ok()?;
		receiver.await.ok().flatten()
	}

	#[tauri::command]
	pub async fn vault_list(app: tauri::AppHandle) -> Result<Vec<String>, String> {
		list(&folder(&app)?).map_err(Failure::code)
	}

	#[tauri::command]
	pub async fn vault_read(app: tauri::AppHandle, name: String) -> Result<Option<Stored>, String> {
		read(&folder(&app)?, &name).map_err(Failure::code)
	}

	#[tauri::command]
	pub async fn vault_write(
		app: tauri::AppHandle,
		name: String,
		text: String,
		replaces: Option<String>,
		forget_backups: bool,
	) -> Result<String, String> {
		write(
			&folder(&app)?,
			&name,
			&text,
			replaces.as_deref(),
			forget_backups,
			now(),
		)
		.map_err(Failure::code)
	}

	#[tauri::command]
	pub async fn vault_backups(app: tauri::AppHandle, name: String) -> Result<Vec<u64>, String> {
		list_backups(&folder(&app)?, &name).map_err(Failure::code)
	}

	#[tauri::command]
	pub async fn vault_backup_read(
		app: tauri::AppHandle,
		name: String,
		time: u64,
	) -> Result<Option<String>, String> {
		read_backup(&folder(&app)?, &name, time).map_err(Failure::code)
	}

	#[tauri::command]
	pub async fn vault_sync_read(
		app: tauri::AppHandle,
		name: String,
	) -> Result<Option<String>, String> {
		read_sync(&folder(&app)?, &name).map_err(Failure::code)
	}

	#[tauri::command]
	pub async fn vault_sync_write(
		app: tauri::AppHandle,
		name: String,
		text: Option<String>,
	) -> Result<(), String> {
		write_sync(&folder(&app)?, &name, text.as_deref(), now()).map_err(Failure::code)
	}

	#[tauri::command]
	pub async fn vault_remove(app: tauri::AppHandle, name: String) -> Result<(), String> {
		remove(&folder(&app)?, &name).map_err(Failure::code)
	}

	/// On a phone the page asks for the file itself, as the system has a picker for pages there.
	#[cfg(mobile)]
	#[tauri::command]
	pub async fn vault_choose() -> Result<Option<Chosen>, String> {
		Err("unavailable".into())
	}

	/// Lets the person pick a vault file from anywhere. The page checks and opens it before Passky keeps a copy.
	#[cfg(desktop)]
	#[tauri::command]
	pub async fn vault_choose(
		app: tauri::AppHandle,
		window: tauri::WebviewWindow,
	) -> Result<Option<Chosen>, String> {
		let Some(path) = pick(&window).await else {
			return Ok(None);
		};
		let content = read_optional(&path)
			.map_err(Failure::code)?
			.ok_or("the file is gone")?;
		Ok(Some(Chosen {
			name: name_from(&path),
			text: text_of(content).map_err(Failure::code)?,
			// The person picked this file, so Passky may sync a vault with it when they ask for that.
			path: crate::vault_folders::picked(&folder(&app)?, &path),
		}))
	}
}

#[cfg(target_os = "android")]
mod unavailable {
	#[tauri::command]
	pub async fn vault_list() -> Result<Vec<String>, String> {
		Err("unavailable".into())
	}

	#[tauri::command]
	pub async fn vault_read(_name: String) -> Result<Option<String>, String> {
		Err("unavailable".into())
	}

	#[tauri::command]
	pub async fn vault_write(
		_name: String,
		_text: String,
		_replaces: Option<String>,
		_forget_backups: bool,
	) -> Result<String, String> {
		Err("unavailable".into())
	}

	#[tauri::command]
	pub async fn vault_backups(_name: String) -> Result<Vec<u64>, String> {
		Err("unavailable".into())
	}

	#[tauri::command]
	pub async fn vault_backup_read(_name: String, _time: u64) -> Result<Option<String>, String> {
		Err("unavailable".into())
	}

	#[tauri::command]
	pub async fn vault_sync_read(_name: String) -> Result<Option<String>, String> {
		Err("unavailable".into())
	}

	#[tauri::command]
	pub async fn vault_sync_write(_name: String, _text: Option<String>) -> Result<(), String> {
		Err("unavailable".into())
	}

	#[tauri::command]
	pub async fn vault_remove(_name: String) -> Result<(), String> {
		Err("unavailable".into())
	}

	#[tauri::command]
	pub async fn vault_choose() -> Result<Option<String>, String> {
		Err("unavailable".into())
	}
}

#[cfg(target_os = "android")]
pub use unavailable::*;

#[cfg(all(test, desktop))]
mod tests {
	use std::fs;
	use std::path::PathBuf;

	use super::files::*;

	const DAY: u64 = 24 * 60 * 60 * 1000;

	fn scratch(test: &str) -> PathBuf {
		let folder = std::env::temp_dir().join(format!("passky-vaults-{test}-{}", std::process::id()));
		let _ = fs::remove_dir_all(&folder);
		folder
	}

	#[test]
	fn a_name_can_not_lead_out_of_the_folder() {
		for name in ["Personal", "Work 2026", "družina", "my-vault_1", "a"] {
			assert!(valid_name(name), "{name}");
		}
		for name in [
			"",
			" ",
			" lead",
			"trail ",
			".",
			"..",
			"../etc",
			"a/b",
			"a\\b",
			"a.passky",
			"C:",
			"a:b",
			"a\0b",
			"a\nb",
			"con",
			"NUL",
			"com1",
			"LPT9",
			&"x".repeat(65),
		] {
			assert!(!valid_name(name), "{name:?}");
		}
		assert!(valid_name(&"x".repeat(64)));
		assert!(valid_name("computer"));
	}

	#[test]
	fn a_picked_file_gets_a_name_that_is_allowed() {
		assert_eq!(
			name_from(&PathBuf::from("/home/me/Personal.passky")),
			"Personal"
		);
		assert_eq!(
			name_from(&PathBuf::from("/home/me/my.vault (1).passky")),
			"myvault 1"
		);
		assert_eq!(name_from(&PathBuf::from("/home/me/!!.passky")), "Vault");
		assert_eq!(name_from(&PathBuf::from("/home/me/nul.passky")), "Vault");
	}

	#[test]
	fn a_vault_is_made_read_listed_and_removed() {
		let folder = scratch("round");
		assert_eq!(list(&folder), Ok(Vec::new()));
		assert!(read(&folder, "Personal").unwrap().is_none());

		let first = write(&folder, "Personal", "one", None, false, 1).unwrap();
		assert_eq!(first, version(b"one"));
		write(&folder, "work", "w", None, false, 1).unwrap();
		assert_eq!(list(&folder).unwrap(), ["Personal", "work"]);
		assert_eq!(
			fs::read_to_string(folder.join("Personal.passky")).unwrap(),
			"one"
		);

		// Files that are not vaults are not listed.
		fs::write(folder.join("notes.txt"), "x").unwrap();
		fs::write(folder.join("bad name!.passky"), "x").unwrap();
		assert_eq!(list(&folder).unwrap(), ["Personal", "work"]);

		remove(&folder, "Personal").unwrap();
		remove(&folder, "Personal").unwrap();
		assert_eq!(list(&folder).unwrap(), ["work"]);
		assert!(!folder.join("backups").join("Personal").exists());
		let _ = fs::remove_dir_all(&folder);
	}

	#[test]
	fn a_save_is_refused_when_the_file_is_not_the_expected_one() {
		let folder = scratch("expected");
		let first = write(&folder, "Personal", "one", None, false, 1).unwrap();

		assert_eq!(
			write(&folder, "Personal", "other", None, false, 2),
			Err(Failure::Exists)
		);
		assert_eq!(
			write(&folder, "Personal", "other", Some("wrong"), false, 2),
			Err(Failure::Changed)
		);
		assert_eq!(
			write(&folder, "Missing", "other", Some(&first), false, 2),
			Err(Failure::Changed)
		);
		assert_eq!(
			write(&folder, "../escape", "other", None, false, 2),
			Err(Failure::InvalidName)
		);
		assert_eq!(
			fs::read_to_string(folder.join("Personal.passky")).unwrap(),
			"one"
		);

		let second = write(&folder, "Personal", "two", Some(&first), false, 2).unwrap();
		assert_eq!(
			write(&folder, "Personal", "three", Some(&first), false, 3),
			Err(Failure::Changed)
		);
		let stored = read(&folder, "Personal").unwrap().unwrap();
		assert_eq!(serde_json::to_value(&stored).unwrap()["text"], "two");
		assert_eq!(serde_json::to_value(&stored).unwrap()["version"], second);

		// Nothing half written stays behind.
		let left: Vec<String> = fs::read_dir(&folder)
			.unwrap()
			.flatten()
			.map(|entry| entry.file_name().to_string_lossy().into_owned())
			.filter(|name| name.ends_with(".tmp"))
			.collect();
		assert!(left.is_empty(), "{left:?}");
		let _ = fs::remove_dir_all(&folder);
	}

	#[test]
	fn the_replaced_file_is_kept_as_a_backup() {
		let folder = scratch("backup");
		let mut version = write(&folder, "Personal", "v0", None, false, 1_000).unwrap();
		assert!(backup_times(&folder, "Personal").is_empty());

		for save in 1..=3u64 {
			version = write(
				&folder,
				"Personal",
				&format!("v{save}"),
				Some(&version),
				false,
				1_000 + save,
			)
			.unwrap();
		}
		assert_eq!(backup_times(&folder, "Personal"), [1_001, 1_002, 1_003]);
		let backup = folder.join("backups").join("Personal").join("1003.passky");
		assert_eq!(fs::read_to_string(backup).unwrap(), "v2");

		// The backups are listed with the newest first and read by the time they were made.
		assert_eq!(
			list_backups(&folder, "Personal"),
			Ok(vec![1_003, 1_002, 1_001])
		);
		assert_eq!(
			read_backup(&folder, "Personal", 1_001),
			Ok(Some("v0".into()))
		);
		assert_eq!(read_backup(&folder, "Personal", 999), Ok(None));
		assert_eq!(
			read_backup(&folder, "../Personal", 1_001),
			Err(Failure::InvalidName)
		);
		assert_eq!(list_backups(&folder, "a/b"), Err(Failure::InvalidName));
		assert_eq!(list_backups(&folder, "Other"), Ok(Vec::new()));

		// Two saves in the same instant keep both files.
		version = write(&folder, "Personal", "v4", Some(&version), false, 1_003).unwrap();
		assert_eq!(backup_times(&folder, "Personal").len(), 4);

		// A new master password removes them: the old password still opens them.
		write(&folder, "Personal", "v5", Some(&version), true, 2_000).unwrap();
		assert!(backup_times(&folder, "Personal").is_empty());
		assert_eq!(
			fs::read_to_string(folder.join("Personal.passky")).unwrap(),
			"v5"
		);
		let _ = fs::remove_dir_all(&folder);
	}

	#[test]
	fn the_note_about_a_sync_is_kept_beside_the_vaults_and_goes_with_its_vault() {
		let folder = scratch("sync");
		write(&folder, "Personal", "one", None, false, 1).unwrap();
		assert_eq!(read_sync(&folder, "Personal"), Ok(None));

		write_sync(&folder, "Personal", Some("first"), 1).unwrap();
		write_sync(&folder, "Personal", Some("second"), 2).unwrap();
		assert_eq!(read_sync(&folder, "Personal"), Ok(Some("second".into())));
		assert_eq!(
			fs::read_to_string(folder.join("sync").join("Personal.json")).unwrap(),
			"second"
		);
		// It is no vault, so it is not listed as one.
		assert_eq!(list(&folder).unwrap(), ["Personal"]);
		assert_eq!(
			write_sync(&folder, "../Personal", Some("x"), 3),
			Err(Failure::InvalidName)
		);
		assert_eq!(read_sync(&folder, "a/b"), Err(Failure::InvalidName));

		write_sync(&folder, "Personal", None, 3).unwrap();
		write_sync(&folder, "Personal", None, 4).unwrap();
		assert_eq!(read_sync(&folder, "Personal"), Ok(None));

		write_sync(&folder, "Personal", Some("third"), 5).unwrap();
		remove(&folder, "Personal").unwrap();
		assert_eq!(read_sync(&folder, "Personal"), Ok(None));
		let _ = fs::remove_dir_all(&folder);
	}

	#[test]
	fn old_backups_thin_out_to_one_a_day() {
		// Forty saves on one day: the ten newest stay, and the newest of the rest stands for the day.
		let one_day: Vec<u64> = (0..40).map(|save| 100 * DAY + save).collect();
		let mut stay = kept(&one_day);
		stay.sort_unstable();
		let mut expected: Vec<u64> = (30..40).map(|save| 100 * DAY + save).collect();
		expected.insert(0, 100 * DAY + 29);
		assert_eq!(stay, expected);

		// One save a day for a hundred days: the ten newest, then thirty more days.
		let daily: Vec<u64> = (0..100).map(|day| day * DAY).collect();
		let stay = kept(&daily);
		assert_eq!(stay.len(), 40);
		assert_eq!(stay.iter().min(), Some(&(60 * DAY)));

		assert!(kept(&[]).is_empty());
		assert_eq!(kept(&[5, 5, 3]), [5, 3]);
	}

	/// Another copy of Passky, as far as the lock goes: a lock held through a file handle of its own.
	fn other_copy(folder: &PathBuf) -> fs::File {
		fs::create_dir_all(folder).unwrap();
		let file = fs::OpenOptions::new()
			.write(true)
			.create(true)
			.truncate(false)
			.open(folder.join(".lock"))
			.unwrap();
		file.lock().unwrap();
		file
	}

	#[test]
	fn a_save_waits_for_another_copy_of_passky_to_finish() {
		let folder = scratch("turn");
		let version = write(&folder, "Personal", "one", None, false, 1).unwrap();

		let busy = other_copy(&folder);
		let release = std::thread::spawn(move || {
			std::thread::sleep(std::time::Duration::from_millis(200));
			drop(busy);
		});
		let started = std::time::Instant::now();
		let second = write(&folder, "Personal", "two", Some(&version), false, 2).unwrap();
		assert!(started.elapsed() >= std::time::Duration::from_millis(150));
		release.join().unwrap();
		let stored = read(&folder, "Personal").unwrap().unwrap();
		assert_eq!(serde_json::to_value(&stored).unwrap()["text"], "two");
		assert_eq!(serde_json::to_value(&stored).unwrap()["version"], second);

		// The file it locks is no vault, and it stays for the next save.
		assert_eq!(list(&folder).unwrap(), ["Personal"]);
		assert!(folder.join(".lock").exists());
		let _ = fs::remove_dir_all(&folder);
	}

	#[test]
	fn a_save_gives_up_when_another_copy_of_passky_never_finishes() {
		let folder = scratch("stuck");
		let busy = other_copy(&folder);
		let waited = std::time::Instant::now();
		let refused = take_turn(&folder, std::time::Duration::from_millis(120));
		assert!(
			matches!(refused, Err(Failure::Other(ref detail)) if detail.contains("another copy of Passky"))
		);
		assert!(waited.elapsed() >= std::time::Duration::from_millis(120));
		// Nothing is half saved, and once the other copy is done the turn is free.
		assert_eq!(list(&folder).unwrap(), Vec::<String>::new());
		drop(busy);
		assert!(take_turn(&folder, std::time::Duration::from_millis(120)).is_ok());
		// A turn that ended lets the next one in, in this copy of Passky as well.
		assert!(take_turn(&folder, std::time::Duration::from_millis(120)).is_ok());
		let _ = fs::remove_dir_all(&folder);
	}

	#[cfg(unix)]
	#[test]
	fn only_the_owner_can_read_the_vault() {
		use std::os::unix::fs::PermissionsExt;

		let folder = scratch("private");
		let version = write(&folder, "Personal", "one", None, false, 1).unwrap();
		write(&folder, "Personal", "two", Some(&version), false, 2).unwrap();

		let mode = |path: PathBuf| fs::metadata(path).unwrap().permissions().mode() & 0o777;
		assert_eq!(mode(folder.clone()), 0o700);
		assert_eq!(mode(folder.join("Personal.passky")), 0o600);
		assert_eq!(
			mode(folder.join("backups").join("Personal").join("2.passky")),
			0o600
		);
		let _ = fs::remove_dir_all(&folder);
	}
}
