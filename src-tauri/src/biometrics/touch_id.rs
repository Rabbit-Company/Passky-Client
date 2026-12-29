//! Rust side of macos/TouchId.swift: a Secure Enclave key that only opens
//! what was sealed to it after a Touch ID match, or a Face ID match on iOS.

use std::ptr;
use std::time::Duration;

use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use tokio::sync::Notify;
use zeroize::Zeroizing;

use super::scan::{ATTEMPTS, Progress, ScanError, TIMEOUT};

unsafe extern "C" {
	fn passky_touch_id_status() -> i32;
	fn passky_touch_id_create(
		key: *mut *mut u8,
		key_length: *mut usize,
		public_key: *mut *mut u8,
		public_key_length: *mut usize,
	) -> i32;
	fn passky_touch_id_seal(
		public_key: *const u8,
		public_key_length: usize,
		text: *const u8,
		text_length: usize,
		sealed: *mut *mut u8,
		sealed_length: *mut usize,
	) -> i32;
	fn passky_touch_id_open(
		key: *const u8,
		key_length: usize,
		sealed: *const u8,
		sealed_length: usize,
		reason: *const u8,
		reason_length: usize,
		text: *mut *mut u8,
		text_length: *mut usize,
	) -> i32;
	fn passky_touch_id_cancel();
	fn passky_touch_id_free(pointer: *mut u8, length: usize);
	#[cfg(target_os = "ios")]
	fn passky_biometry_kind() -> i32;
}

const OK: i32 = 0;
const INVALIDATED: i32 = 5;

/// A buffer the Swift side allocated. It is wiped and freed on drop.
struct Buffer {
	pointer: *mut u8,
	length: usize,
}

impl Buffer {
	fn new() -> Self {
		Self {
			pointer: ptr::null_mut(),
			length: 0,
		}
	}

	fn bytes(&self) -> &[u8] {
		if self.pointer.is_null() {
			return &[];
		}
		unsafe { std::slice::from_raw_parts(self.pointer, self.length) }
	}
}

impl Drop for Buffer {
	fn drop(&mut self) {
		if !self.pointer.is_null() {
			unsafe { passky_touch_id_free(self.pointer, self.length) };
		}
	}
}

fn scan_error(code: i32) -> ScanError {
	match code {
		1 => ScanError::Cancelled,
		2 => ScanError::NoMatch,
		3 => ScanError::NoFingerprints,
		4 => ScanError::Unavailable,
		7 => ScanError::Busy,
		_ => ScanError::Failed,
	}
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Device {
	Unavailable,
	NotEnrolled,
	Enrolled,
}

pub async fn device() -> Device {
	tokio::task::spawn_blocking(|| match unsafe { passky_touch_id_status() } {
		2 => Device::Enrolled,
		1 => Device::NotEnrolled,
		_ => Device::Unavailable,
	})
	.await
	.unwrap_or(Device::Unavailable)
}

#[cfg(target_os = "ios")]
pub enum Kind {
	TouchId,
	FaceId,
	Other,
}

#[cfg(target_os = "ios")]
pub fn kind() -> Kind {
	match unsafe { passky_biometry_kind() } {
		1 => Kind::TouchId,
		2 => Kind::FaceId,
		_ => Kind::Other,
	}
}

/// The Secure Enclave key: its blob, which only this Mac's Secure Enclave can
/// use and only after Touch ID, and its public key, which seals without asking.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TouchLock {
	key: String,
	public_key: String,
}

impl TouchLock {
	pub async fn create() -> Result<Self, ScanError> {
		tokio::task::spawn_blocking(|| {
			let mut key = Buffer::new();
			let mut public_key = Buffer::new();
			let code = unsafe {
				passky_touch_id_create(
					&mut key.pointer,
					&mut key.length,
					&mut public_key.pointer,
					&mut public_key.length,
				)
			};
			if code != OK {
				return Err(scan_error(code));
			}
			Ok(Self {
				key: STANDARD.encode(key.bytes()),
				public_key: STANDARD.encode(public_key.bytes()),
			})
		})
		.await
		.map_err(|_| ScanError::Failed)?
	}

	pub fn seal(&self, text: &str) -> Result<String, ScanError> {
		let public_key = STANDARD
			.decode(&self.public_key)
			.map_err(|_| ScanError::Failed)?;
		let mut sealed = Buffer::new();
		let code = unsafe {
			passky_touch_id_seal(
				public_key.as_ptr(),
				public_key.len(),
				text.as_ptr(),
				text.len(),
				&mut sealed.pointer,
				&mut sealed.length,
			)
		};
		if code != OK {
			return Err(scan_error(code));
		}
		Ok(STANDARD.encode(sealed.bytes()))
	}

	/// Shows the Touch ID prompt and opens `sealed`. Gives `Opened::Invalidated`
	/// when Touch ID matched but the key refused: the fingerprints changed.
	pub async fn open(
		&self,
		sealed: &str,
		reason: String,
		progress: impl Fn(Progress),
		cancel: &Notify,
	) -> Result<Opened, ScanError> {
		let key = STANDARD.decode(&self.key).map_err(|_| ScanError::Failed)?;
		let sealed = STANDARD.decode(sealed).map_err(|_| ScanError::Failed)?;
		progress(Progress {
			kind: "touch",
			attempts_left: ATTEMPTS,
		});

		let mut task = tokio::task::spawn_blocking(move || {
			let mut text = Buffer::new();
			let code = unsafe {
				passky_touch_id_open(
					key.as_ptr(),
					key.len(),
					sealed.as_ptr(),
					sealed.len(),
					reason.as_ptr(),
					reason.len(),
					&mut text.pointer,
					&mut text.length,
				)
			};
			match code {
				OK => String::from_utf8(text.bytes().to_vec())
					.map(|text| Opened::Text(Zeroizing::new(text)))
					.map_err(|_| ScanError::Failed),
				INVALIDATED => Ok(Opened::Invalidated),
				other => Err(scan_error(other)),
			}
		});

		let stopped = tokio::select! {
			outcome = &mut task => return outcome.map_err(|_| ScanError::Failed)?,
			_ = cancel.notified() => ScanError::Cancelled,
			_ = tokio::time::sleep(TIMEOUT * 2) => ScanError::TimedOut,
		};
		let outcome = loop {
			// The prompt may not be up yet, so keep closing it until the call returns.
			unsafe { passky_touch_id_cancel() };
			tokio::select! {
				outcome = &mut task => break outcome,
				_ = tokio::time::sleep(Duration::from_millis(50)) => {}
			}
		};
		match outcome {
			Ok(Ok(opened)) => Ok(opened),
			_ => Err(stopped),
		}
	}
}

pub enum Opened {
	Text(Zeroizing<String>),
	Invalidated,
}
