//! A local vault can sync through a file in a folder that another program carries to the other devices, such as
//! Dropbox, Syncthing or iCloud Drive. To Passky that file is a storage like any other (src/vault-sync): every
//! device keeps its own vault in Passky's folder and only exchanges copies through this file. Whatever happens to
//! the file, a device loses nothing, and a copy that comes back older is merged and takes nothing away.
//!
//! - The page never names a file of its own accord. Passky reads and writes only the paths that the person picked
//!   in a file dialog of the system, and it remembers those in `vaults/folders.json`.
//! - A write names the copy it replaces. When the file is another one by then, the write is refused and the sync
//!   starts over with that copy. The new file is written beside the old one and then put in its place, so the
//!   program that carries the folder never sees half a file.
//!
//! Not in the Mac App Store, Flatpak and Snap builds. Their sandbox hands out a picked file in a way that does not
//! let Passky put a new file in its place, and it forgets the file when Passky is closed unless more is done.

#[cfg(desktop)]
pub use folders::*;

#[cfg(desktop)]
mod folders {
	use std::fs;
	use std::io;
	use std::path::{Path, PathBuf};

	use crate::vault_files::{
		ENDING, Failure, MAX_FILE, TURN_WAIT, folder, now, read_optional, replace, settle, take_turn,
		text_of, valid_name, version, write_new,
	};

	const PICKED: &str = "folders.json";
	/// More than anyone picks. The oldest fall out, and a file that fell out is picked again when it is needed.
	const MAX_PICKED: usize = 64;
	const MAX_PATH: usize = 4096;

	/// What the file in the folder holds, as the page is told.
	#[derive(Debug, PartialEq, serde::Serialize)]
	#[serde(tag = "state", rename_all = "lowercase")]
	pub enum Found {
		Missing,
		Unchanged,
		Copy { text: String, tag: String },
	}

	/// Whether this copy of Passky can sync through a folder: not inside a sandbox that keeps it from the files.
	pub(crate) fn available(variable: &dyn Fn(&str) -> bool) -> bool {
		!(variable("FLATPAK_ID")
			|| variable("SNAP")
			|| (cfg!(target_os = "macos") && variable("APP_SANDBOX_CONTAINER_ID")))
	}

	fn is_set(name: &str) -> bool {
		std::env::var_os(name).is_some()
	}

	/// Whether a path can be a vault file in a folder: a full path to a file with the ending of vault files.
	pub(super) fn usable(path: &Path) -> bool {
		let text = path.to_string_lossy();
		path.is_absolute()
			&& text.len() <= MAX_PATH
			&& !text.contains('\0')
			&& path.extension().and_then(|ending| ending.to_str()) == Some(ENDING)
			&& path.file_stem().is_some_and(|stem| !stem.is_empty())
			&& !path
				.components()
				.any(|part| matches!(part, std::path::Component::ParentDir))
	}

	pub(super) fn known(vaults: &Path) -> Vec<String> {
		fs::read(vaults.join(PICKED))
			.ok()
			.and_then(|content| serde_json::from_slice::<Vec<String>>(&content).ok())
			.unwrap_or_default()
	}

	/// Remembers a file that the person picked, so Passky may read and write it from now on.
	pub(super) fn remember(vaults: &Path, path: &Path) -> Result<String, Failure> {
		if !usable(path) {
			return Err(Failure::Other("this is no place for a vault file".into()));
		}
		// Passky's own folder is where the vaults themselves are. A vault can not sync with itself.
		if path.starts_with(vaults) {
			return Err(Failure::Other(
				"choose a folder outside of the one Passky keeps its vaults in".into(),
			));
		}
		let text = path.to_string_lossy().into_owned();

		let _turn = take_turn(vaults, TURN_WAIT)?;
		let mut paths = known(vaults);
		paths.retain(|other| *other != text);
		paths.push(text.clone());
		if paths.len() > MAX_PICKED {
			paths.drain(..paths.len() - MAX_PICKED);
		}

		let list = vaults.join(PICKED);
		let temporary = vaults.join(format!(".{PICKED}.{}-{}.tmp", std::process::id(), now()));
		let _ = fs::remove_file(&temporary);
		let content = serde_json::to_vec(&paths).map_err(|error| Failure::Other(error.to_string()))?;
		if let Err(error) = write_new(&temporary, &content).and_then(|()| replace(&temporary, &list)) {
			let _ = fs::remove_file(&temporary);
			return Err(error.into());
		}
		settle(vaults);
		Ok(text)
	}

	/// The path as the page gets it, when the person picked it and this copy of Passky can sync through folders.
	pub(crate) fn picked(vaults: &Path, path: &Path) -> Option<String> {
		if !available(&is_set) {
			return None;
		}
		remember(vaults, path).ok()
	}

	/// The path the page named, when it is one the person picked.
	pub(super) fn allowed(vaults: &Path, path: &str) -> Result<PathBuf, Failure> {
		let wanted = PathBuf::from(path);
		if usable(&wanted) && known(vaults).iter().any(|other| other == path) {
			Ok(wanted)
		} else {
			Err(Failure::Other("forbidden".into()))
		}
	}

	pub(super) fn read(path: &Path, known: Option<&str>) -> Result<Found, Failure> {
		let Some(content) = read_optional(path)? else {
			return Ok(Found::Missing);
		};
		let tag = version(&content);
		if known == Some(tag.as_str()) {
			return Ok(Found::Unchanged);
		}
		Ok(Found::Copy {
			text: text_of(content)?,
			tag,
		})
	}

	/// Writes the copy and gives its tag. `replaces` is the tag of the copy it takes the place of, or nothing when
	/// there must be none yet.
	pub(super) fn write(
		vaults: &Path,
		path: &Path,
		text: &str,
		replaces: Option<&str>,
		now: u64,
	) -> Result<String, Failure> {
		if text.len() as u64 > MAX_FILE {
			return Err(Failure::TooLarge);
		}
		// One copy of Passky at a time. The program that carries the folder takes no part in this, so a file it
		// brings in the same instant can still be written over. That device keeps its own vault and writes again.
		let _turn = take_turn(vaults, TURN_WAIT)?;

		let current = read_optional(path)?;
		match (&current, replaces) {
			(Some(_), None) | (None, Some(_)) => return Err(Failure::Changed),
			(Some(content), Some(expected)) if version(content) != expected => {
				return Err(Failure::Changed);
			}
			_ => {}
		}

		let directory = path
			.parent()
			.ok_or_else(|| Failure::Other("the file has no folder".into()))?;
		if current.is_none() {
			if let Err(error) = write_new(path, text.as_bytes()) {
				if error.kind() == io::ErrorKind::AlreadyExists {
					return Err(Failure::Changed);
				}
				let _ = fs::remove_file(path);
				return Err(error.into());
			}
		} else {
			let name = path
				.file_name()
				.map(|name| name.to_string_lossy().into_owned())
				.unwrap_or_default();
			let temporary = directory.join(format!(".{name}.{}-{now}.tmp", std::process::id()));
			let _ = fs::remove_file(&temporary);
			let written = write_new(&temporary, text.as_bytes()).and_then(|()| replace(&temporary, path));
			if let Err(error) = written {
				let _ = fs::remove_file(&temporary);
				return Err(error.into());
			}
		}
		settle(directory);
		Ok(version(text.as_bytes()))
	}

	pub(super) fn remove(vaults: &Path, path: &Path) -> Result<(), Failure> {
		let _turn = take_turn(vaults, TURN_WAIT)?;
		match fs::remove_file(path) {
			Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error.into()),
			_ => Ok(()),
		}
	}

	#[tauri::command]
	pub async fn vault_folder_available() -> bool {
		available(&is_set)
	}

	/// Lets the person choose where the copy of a vault goes, and gives the path of the file. `name` is the name
	/// of the vault, which the file is offered under.
	#[tauri::command]
	pub async fn vault_folder_choose(
		app: tauri::AppHandle,
		window: tauri::WebviewWindow,
		name: String,
	) -> Result<Option<String>, String> {
		if !available(&is_set) {
			return Err("unavailable".into());
		}
		let offered = if valid_name(&name) {
			name.as_str()
		} else {
			"Vault"
		};
		let Some(mut path) = crate::save_file::choose(&window, &format!("{offered}.{ENDING}")).await
		else {
			return Ok(None);
		};
		// A name typed without the ending still becomes a vault file.
		if path.extension().and_then(|ending| ending.to_str()) != Some(ENDING) {
			let mut with_ending = path.into_os_string();
			with_ending.push(format!(".{ENDING}"));
			path = PathBuf::from(with_ending);
		}
		remember(&folder(&app)?, &path)
			.map(Some)
			.map_err(Failure::code)
	}

	#[tauri::command]
	pub async fn vault_folder_read(
		app: tauri::AppHandle,
		path: String,
		known: Option<String>,
	) -> Result<Found, String> {
		let path = allowed(&folder(&app)?, &path).map_err(Failure::code)?;
		read(&path, known.as_deref()).map_err(Failure::code)
	}

	#[tauri::command]
	pub async fn vault_folder_write(
		app: tauri::AppHandle,
		path: String,
		text: String,
		replaces: Option<String>,
	) -> Result<String, String> {
		let vaults = folder(&app)?;
		let path = allowed(&vaults, &path).map_err(Failure::code)?;
		write(&vaults, &path, &text, replaces.as_deref(), now()).map_err(Failure::code)
	}

	#[tauri::command]
	pub async fn vault_folder_remove(app: tauri::AppHandle, path: String) -> Result<(), String> {
		let vaults = folder(&app)?;
		let path = allowed(&vaults, &path).map_err(Failure::code)?;
		remove(&vaults, &path).map_err(Failure::code)
	}
}

#[cfg(mobile)]
mod unavailable {
	#[tauri::command]
	pub async fn vault_folder_available() -> bool {
		false
	}

	#[tauri::command]
	pub async fn vault_folder_choose(_name: String) -> Result<Option<String>, String> {
		Err("unavailable".into())
	}

	#[tauri::command]
	pub async fn vault_folder_read(_path: String, _known: Option<String>) -> Result<(), String> {
		Err("unavailable".into())
	}

	#[tauri::command]
	pub async fn vault_folder_write(
		_path: String,
		_text: String,
		_replaces: Option<String>,
	) -> Result<String, String> {
		Err("unavailable".into())
	}

	#[tauri::command]
	pub async fn vault_folder_remove(_path: String) -> Result<(), String> {
		Err("unavailable".into())
	}
}

#[cfg(mobile)]
pub use unavailable::*;

#[cfg(all(test, desktop))]
mod tests {
	use std::fs;
	use std::path::PathBuf;

	use super::folders::*;
	use crate::vault_files::{Failure, version};

	/// Passky's own folder, and a folder that some other program carries to the other devices.
	fn scratch(test: &str) -> (PathBuf, PathBuf) {
		let root = std::env::temp_dir().join(format!("passky-folders-{test}-{}", std::process::id()));
		let _ = fs::remove_dir_all(&root);
		let carried = root.join("Carried");
		fs::create_dir_all(&carried).unwrap();
		(root.join("vaults"), carried)
	}

	#[test]
	fn only_a_full_path_to_a_vault_file_is_a_place() {
		let (_, carried) = scratch("usable");
		assert!(usable(&carried.join("Personal.passky")));
		assert!(usable(&carried.join("My vault 2.passky")));
		for path in [
			PathBuf::from("Personal.passky"),
			PathBuf::from("relative/Personal.passky"),
			carried.join("Personal.txt"),
			carried.join("Personal"),
			carried.join(".passky"),
			carried.join("..").join("Personal.passky"),
			carried.join(format!("{}.passky", "x".repeat(5000))),
		] {
			assert!(!usable(&path), "{path:?}");
		}
	}

	#[test]
	fn only_a_file_the_person_picked_is_read_or_written() {
		let (vaults, carried) = scratch("picked");
		let file = carried.join("Personal.passky");
		let text = file.to_string_lossy().into_owned();
		assert_eq!(
			allowed(&vaults, &text),
			Err(Failure::Other("forbidden".into()))
		);

		assert_eq!(remember(&vaults, &file).unwrap(), text);
		assert_eq!(allowed(&vaults, &text).unwrap(), file);
		// Picking it again changes nothing, and nothing near it is allowed with it.
		remember(&vaults, &file).unwrap();
		assert_eq!(known(&vaults), [text.clone()]);
		for other in [
			carried.join("Other.passky"),
			carried.join("Personal.passky.bak"),
			carried.join("sub").join("Personal.passky"),
		] {
			assert!(
				allowed(&vaults, &other.to_string_lossy()).is_err(),
				"{other:?}"
			);
		}

		// A vault does not sync with a file in Passky's own folder, and nothing but a vault file is picked.
		assert!(remember(&vaults, &vaults.join("Personal.passky")).is_err());
		assert!(remember(&vaults, &carried.join("notes.txt")).is_err());
		assert_eq!(known(&vaults), [text]);
		let _ = fs::remove_dir_all(vaults.parent().unwrap());
	}

	#[test]
	fn the_oldest_picked_files_are_forgotten() {
		let (vaults, carried) = scratch("many");
		for number in 0..70 {
			remember(&vaults, &carried.join(format!("Vault {number}.passky"))).unwrap();
		}
		let paths = known(&vaults);
		assert_eq!(paths.len(), 64);
		assert!(paths[0].ends_with("Vault 6.passky"));
		assert!(paths[63].ends_with("Vault 69.passky"));
		let _ = fs::remove_dir_all(vaults.parent().unwrap());
	}

	#[test]
	fn a_copy_is_written_read_and_removed() {
		let (vaults, carried) = scratch("copy");
		let file = carried.join("Personal.passky");
		assert_eq!(read(&file, None).unwrap(), Found::Missing);

		let first = write(&vaults, &file, "one", None, 1).unwrap();
		assert_eq!(first, version(b"one"));
		assert_eq!(
			read(&file, None).unwrap(),
			Found::Copy {
				text: "one".into(),
				tag: first.clone()
			}
		);
		assert_eq!(read(&file, Some(&first)).unwrap(), Found::Unchanged);
		assert!(matches!(
			read(&file, Some("other")).unwrap(),
			Found::Copy { .. }
		));

		let second = write(&vaults, &file, "two", Some(&first), 2).unwrap();
		assert_eq!(fs::read_to_string(&file).unwrap(), "two");
		assert_eq!(second, version(b"two"));
		// Nothing is left beside it that the other program would carry along.
		let beside: Vec<String> = fs::read_dir(&carried)
			.unwrap()
			.flatten()
			.map(|entry| entry.file_name().to_string_lossy().into_owned())
			.collect();
		assert_eq!(beside, ["Personal.passky"]);

		remove(&vaults, &file).unwrap();
		remove(&vaults, &file).unwrap();
		assert_eq!(read(&file, None).unwrap(), Found::Missing);
		let _ = fs::remove_dir_all(vaults.parent().unwrap());
	}

	#[test]
	fn a_write_is_refused_when_the_file_is_not_the_expected_one() {
		let (vaults, carried) = scratch("refused");
		let file = carried.join("Personal.passky");
		assert_eq!(
			write(&vaults, &file, "x", Some("tag"), 1),
			Err(Failure::Changed)
		);
		assert!(!file.exists());

		let first = write(&vaults, &file, "one", None, 1).unwrap();
		assert_eq!(
			write(&vaults, &file, "again", None, 2),
			Err(Failure::Changed)
		);
		// The other program brought another copy meanwhile.
		fs::write(&file, "from another device").unwrap();
		assert_eq!(
			write(&vaults, &file, "two", Some(&first), 3),
			Err(Failure::Changed)
		);
		assert_eq!(fs::read_to_string(&file).unwrap(), "from another device");

		// A folder that is gone, such as a drive that was unplugged, is an error and not an empty place.
		let gone = carried.join("gone").join("Personal.passky");
		assert!(matches!(
			write(&vaults, &gone, "x", None, 4),
			Err(Failure::Other(_))
		));
		let _ = fs::remove_dir_all(vaults.parent().unwrap());
	}

	#[test]
	fn the_page_is_told_what_the_file_holds_in_one_word() {
		let found = |value: Found| serde_json::to_value(value).unwrap();
		assert_eq!(found(Found::Missing)["state"], "missing");
		assert_eq!(found(Found::Unchanged)["state"], "unchanged");
		let copy = found(Found::Copy {
			text: "one".into(),
			tag: "t".into(),
		});
		assert_eq!(copy["state"], "copy");
		assert_eq!(copy["text"], "one");
		assert_eq!(copy["tag"], "t");
	}

	#[test]
	fn sandboxed_copies_of_passky_do_not_sync_through_folders() {
		let with = |set: &'static [&'static str]| move |name: &str| set.contains(&name);
		assert!(available(&with(&[])));
		assert!(available(&with(&["APPIMAGE"])));
		assert!(!available(&with(&["FLATPAK_ID"])));
		assert!(!available(&with(&["SNAP"])));
		assert_eq!(
			available(&with(&["APP_SANDBOX_CONTAINER_ID"])),
			!cfg!(target_os = "macos")
		);
	}
}
