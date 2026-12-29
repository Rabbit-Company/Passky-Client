//! `ssh-mldsa87-p384` keys from the OpenSSH development branch.

use ml_dsa::{B32, ExpandedSigningKey, MlDsa87};
use p384::ecdsa::signature::hazmat::PrehashSigner;
use p384::ecdsa::{Signature, SigningKey};
use sha2::{Digest, Sha384, Sha512};
use ssh_encoding::{Decode, Decoder, Encode};
use zeroize::Zeroizing;

use super::openssh::Opened;

pub const ALGORITHM: &str = "ssh-mldsa87-p384";
const MLDSA_PUBLIC_LENGTH: usize = 2592;
const P384_PUBLIC_LENGTH: usize = 97;
const PREFIX: &[u8] = b"CompositeAlgorithmSignatures2025";
const LABEL: &[u8] = b"COMPSIG-MLDSA87-ECDSA-P384-SHA512";

pub struct CompositeP384Key {
	mldsa: ExpandedSigningKey<MlDsa87>,
	ecdsa: SigningKey,
	pub blob: Vec<u8>,
}

fn string(bytes: &[u8]) -> Vec<u8> {
	let mut out = Vec::with_capacity(bytes.len() + 4);
	bytes
		.encode(&mut out)
		.expect("writing to a vector cannot fail");
	out
}

fn mpint(bytes: &[u8]) -> Vec<u8> {
	let digits = bytes
		.iter()
		.position(|&byte| byte != 0)
		.map_or(&[][..], |index| &bytes[index..]);
	let mut value = Vec::with_capacity(digits.len() + 1);
	if digits.first().is_some_and(|byte| byte & 0x80 != 0) {
		value.push(0);
	}
	value.extend_from_slice(digits);
	string(&value)
}

/// Reads the composite key from a decrypted OpenSSH container and verifies both public components.
pub fn from_opened(opened: &Opened) -> Option<Box<CompositeP384Key>> {
	std::thread::scope(|scope| {
		std::thread::Builder::new()
			.stack_size(8 * 1024 * 1024)
			.spawn_scoped(scope, || from_opened_inner(opened))
			.ok()?
			.join()
			.ok()?
	})
}

fn from_opened_inner(opened: &Opened) -> Option<Box<CompositeP384Key>> {
	let mut blob_reader = Decoder::new(opened.blob.as_slice()).ok()?;
	if String::decode(&mut blob_reader).ok()? != ALGORITHM {
		return None;
	}
	let public = Vec::<u8>::decode(&mut blob_reader).ok()?;
	if !blob_reader.is_finished() || public.len() != MLDSA_PUBLIC_LENGTH + 4 + P384_PUBLIC_LENGTH {
		return None;
	}
	let mut point_reader = Decoder::new(&public[MLDSA_PUBLIC_LENGTH..]).ok()?;
	let point = Vec::<u8>::decode(&mut point_reader).ok()?;
	if point.len() != P384_PUBLIC_LENGTH || point[0] != 4 || !point_reader.is_finished() {
		return None;
	}

	let mut private = Decoder::new(opened.section.as_slice()).ok()?;
	if String::decode(&mut private).ok()? != ALGORITHM
		|| Vec::<u8>::decode(&mut private).ok()? != public
	{
		return None;
	}
	let secret = Zeroizing::new(Vec::<u8>::decode(&mut private).ok()?);
	if secret.len() < 36 || secret.len() > 85 {
		return None;
	}
	let mldsa_seed = Zeroizing::new(B32::try_from(&secret[..32]).ok()?);
	let mut scalar_reader = Decoder::new(&secret[32..]).ok()?;
	let scalar = Zeroizing::new(Vec::<u8>::decode(&mut scalar_reader).ok()?);
	if !scalar_reader.is_finished() || scalar.is_empty() || scalar.len() > 49 || scalar[0] & 0x80 != 0
	{
		return None;
	}
	let digits = if scalar[0] == 0 {
		&scalar[1..]
	} else {
		&scalar[..]
	};
	if digits.is_empty() || digits.len() > 48 || digits.iter().all(|&byte| byte == 0) {
		return None;
	}
	let ecdsa = SigningKey::from_slice(digits).ok()?;
	let mldsa = ExpandedSigningKey::<MlDsa87>::from_seed(&mldsa_seed);
	let mut derived = mldsa.verifying_key().encode().to_vec();
	derived.extend_from_slice(&string(
		ecdsa.verifying_key().to_sec1_point(false).as_bytes(),
	));
	if derived != public {
		return None;
	}

	Some(Box::new(CompositeP384Key {
		mldsa,
		ecdsa,
		blob: opened.blob.clone(),
	}))
}

impl CompositeP384Key {
	/// Signs the draft's message representative with ML-DSA-87 and ECDSA P-384 using SHA-384.
	pub fn sign(&self, data: &[u8]) -> Option<Vec<u8>> {
		// ML-DSA-87 signing needs more stack than the default size of an agent worker thread.
		std::thread::scope(|scope| {
			std::thread::Builder::new()
				.stack_size(8 * 1024 * 1024)
				.spawn_scoped(scope, || self.sign_inner(data))
				.ok()?
				.join()
				.ok()?
		})
	}

	fn sign_inner(&self, data: &[u8]) -> Option<Vec<u8>> {
		let mut message = Vec::with_capacity(PREFIX.len() + LABEL.len() + 1 + 64);
		message.extend_from_slice(PREFIX);
		message.extend_from_slice(LABEL);
		message.push(0);
		message.extend_from_slice(&Sha512::digest(data));

		let mut randomness = Zeroizing::new(B32::default());
		getrandom::fill(&mut randomness).ok()?;
		let mldsa = self
			.mldsa
			.sign_internal(&[&[0, LABEL.len() as u8], LABEL, &message], &randomness);
		let ecdsa: Signature = self.ecdsa.sign_prehash(&Sha384::digest(&message)).ok()?;
		let (r, s) = ecdsa.split_bytes();

		let mut signature = mldsa.encode().to_vec();
		signature.extend_from_slice(&mpint(&r));
		signature.extend_from_slice(&mpint(&s));
		let mut out = string(ALGORITHM.as_bytes());
		out.extend_from_slice(&string(&signature));
		Some(out)
	}
}

#[cfg(test)]
mod tests {
	use super::super::keys::tests::{generated, keygen_available, temp_folder};
	use super::*;
	use std::process::Command;

	fn openssh_knows_key() -> bool {
		keygen_available()
			&& Command::new("ssh")
				.args(["-Q", "key"])
				.output()
				.is_ok_and(|output| {
					String::from_utf8_lossy(&output.stdout)
						.lines()
						.any(|line| line == ALGORITHM)
				})
	}

	#[test]
	fn reads_openssh_keys_with_and_without_a_passphrase() {
		if !openssh_knows_key() {
			return;
		}
		let folder = temp_folder("composite-p384");
		for passphrase in ["", "correct horse"] {
			let name = if passphrase.is_empty() {
				"plain"
			} else {
				"protected"
			};
			let (text, public) = generated(&folder, name, &["-t", "mldsa87-p384"], passphrase);
			let opened = super::super::openssh::open(&text, passphrase).unwrap();
			let key = from_opened(&opened).unwrap();
			assert_eq!(
				base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &key.blob),
				public.split_whitespace().nth(1).unwrap()
			);
			assert!(key.sign(b"challenge").is_some());
		}
		let _ = std::fs::remove_dir_all(folder);
	}
}
