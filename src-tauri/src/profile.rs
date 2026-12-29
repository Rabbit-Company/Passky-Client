//! Where Passky keeps its data when that is not the usual place of the system.
//!
//! A test profile: PASSKY_PROFILE_DIR names a folder. The screenshots and the end to end tests use it, so they never
//! touch the profile of the person running them. Such a copy only talks to this computer and never updates itself.
//!
//! The portable Windows app: a file named portable.txt beside Passky.exe makes Passky keep everything in a `data`
//! folder beside itself, so it runs from a USB drive and leaves its data on that drive, not on the computer.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// The file beside Passky.exe that makes it portable. The portable download has it.
pub const PORTABLE_MARKER: &str = "portable.txt";
/// The folder beside Passky.exe that a portable copy keeps its data in.
pub const PORTABLE_FOLDER: &str = "data";

#[derive(Debug, PartialEq)]
enum Profile {
	Usual,
	Test(PathBuf),
	Portable(PathBuf),
}

fn test_folder(value: Option<OsString>) -> Option<PathBuf> {
	value
		.filter(|value| !value.is_empty())
		.map(PathBuf::from)
		.filter(|path| path.is_absolute())
}

fn portable_folder(executable: &Path, is_file: &dyn Fn(&Path) -> bool) -> Option<PathBuf> {
	let folder = executable.parent()?;
	is_file(&folder.join(PORTABLE_MARKER)).then(|| folder.join(PORTABLE_FOLDER))
}

fn find(
	test: Option<OsString>,
	executable: Option<PathBuf>,
	is_file: &dyn Fn(&Path) -> bool,
) -> Profile {
	if let Some(folder) = test_folder(test) {
		return Profile::Test(folder);
	}
	match executable.and_then(|executable| portable_folder(&executable, is_file)) {
		Some(folder) => Profile::Portable(folder),
		None => Profile::Usual,
	}
}

fn current() -> &'static Profile {
	static CURRENT: OnceLock<Profile> = OnceLock::new();
	CURRENT.get_or_init(|| {
		// Only the Windows app is portable: a Mac app is a bundle and a Linux AppImage runs from a temporary mount, so
		// neither has a folder of its own to keep data beside.
		//
		// The path is taken as Windows gives it, like E:\Passky\Passky.exe. Tauri's own current_exe resolves it to the
		// \\?\E:\ form, which parts of Windows refuse and which would be shown to people in the message below.
		let executable = cfg!(windows)
			.then(std::env::current_exe)
			.and_then(Result::ok);
		find(
			std::env::var_os("PASSKY_PROFILE_DIR"),
			executable,
			&|path| path.is_file(),
		)
	})
}

/// The folder that holds everything Passky stores, when it is not the usual place of the system.
pub fn directory() -> Option<PathBuf> {
	match current() {
		Profile::Usual => None,
		Profile::Test(folder) | Profile::Portable(folder) => Some(folder.clone()),
	}
}

pub fn test() -> bool {
	matches!(current(), Profile::Test(_))
}

pub fn portable() -> bool {
	matches!(current(), Profile::Portable(_))
}

fn writable(folder: &Path) -> std::io::Result<()> {
	std::fs::create_dir_all(folder)?;
	let probe = folder.join("write-test");
	std::fs::write(&probe, b"")?;
	std::fs::remove_file(probe)
}

/// Makes the folder of a portable copy. The error holds the folder when Passky can not write there, as on a drive
/// that is read-only: starting anyway would either fail without a word or leave the data on the computer.
pub fn prepare() -> Result<(), PathBuf> {
	match current() {
		Profile::Portable(folder) => writable(folder).map_err(|_| folder.clone()),
		_ => Ok(()),
	}
}

pub fn unwritable_message(folder: &Path) -> String {
	format!(
		"This is the portable Passky, which keeps its data in this folder:\n\n{}\n\nPassky can not write there. Move Passky to a drive or folder you can write to, or delete {PORTABLE_MARKER} beside Passky.exe to keep its data on this computer.",
		folder.display()
	)
}

/// Tells the person why Passky does not start. The page is not loaded yet, so this is a plain system message.
pub fn explain_unwritable(folder: &Path) {
	let message = unwritable_message(folder);
	#[cfg(windows)]
	{
		use windows::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW};
		use windows::core::{HSTRING, w};
		unsafe {
			MessageBoxW(
				None,
				&HSTRING::from(message.as_str()),
				w!("Passky"),
				MB_OK | MB_ICONERROR,
			);
		}
	}
	#[cfg(not(windows))]
	eprintln!("{message}");
}

#[cfg(test)]
mod tests {
	use super::*;

	fn beside(names: &'static [&'static str]) -> impl Fn(&Path) -> bool {
		move |path| names.iter().any(|name| path == Path::new(name))
	}

	#[test]
	fn the_marker_beside_the_app_makes_it_portable() {
		let executable = Some(PathBuf::from("/drive/Passky/Passky.exe"));
		assert_eq!(
			find(
				None,
				executable.clone(),
				&beside(&["/drive/Passky/portable.txt"])
			),
			Profile::Portable(PathBuf::from("/drive/Passky/data"))
		);
		assert_eq!(find(None, executable.clone(), &beside(&[])), Profile::Usual);
		// A data folder alone, or a marker somewhere else, changes nothing.
		assert_eq!(
			find(
				None,
				executable,
				&beside(&["/drive/Passky/data", "/drive/portable.txt"])
			),
			Profile::Usual
		);
		assert_eq!(
			find(None, None, &beside(&["/drive/Passky/portable.txt"])),
			Profile::Usual
		);
	}

	#[test]
	fn a_test_profile_wins_over_the_marker() {
		let executable = Some(PathBuf::from("/drive/Passky/Passky.exe"));
		let marker = beside(&["/drive/Passky/portable.txt"]);
		assert_eq!(
			find(Some("/tmp/profile".into()), executable.clone(), &marker),
			Profile::Test(PathBuf::from("/tmp/profile"))
		);
		// An empty or relative folder is no test profile.
		for ignored in ["", "relative/profile"] {
			assert_eq!(
				find(Some(ignored.into()), executable.clone(), &marker),
				Profile::Portable(PathBuf::from("/drive/Passky/data"))
			);
		}
	}

	#[test]
	fn a_folder_that_can_not_be_written_is_reported() {
		let base = std::env::temp_dir().join(format!("passky-portable-{}", std::process::id()));
		let _ = std::fs::remove_dir_all(&base);
		std::fs::create_dir_all(&base).unwrap();

		let folder = base.join("data");
		writable(&folder).unwrap();
		assert!(folder.is_dir());
		assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 0);

		// A file where the folder should be stands in for a drive that refuses writes.
		let blocked = base.join("blocked");
		std::fs::write(&blocked, b"").unwrap();
		assert!(writable(&blocked).is_err());
		assert!(unwritable_message(&blocked).contains(&blocked.display().to_string()));

		std::fs::remove_dir_all(&base).unwrap();
	}
}
