//! `ssh-mldsa44-ed25519` keys (draft-ietf-sshm-composite-sigs, OpenSSH 10.4 and later). The `ssh-key` crate only
//! accepts unknown key types whose name contains `@`, so these keys are read here.

use base64::Engine;
use base64::engine::general_purpose::STANDARD_NO_PAD;
use ed25519_dalek::Signer;
use ml_dsa::{B32, ExpandedSigningKey, MlDsa44};
use sha2::{Digest, Sha256, Sha512};
use ssh_encoding::{Decode, Decoder, Encode};
use zeroize::Zeroizing;

use super::openssh::Opened;

pub const ALGORITHM: &str = "ssh-mldsa44-ed25519";
const MLDSA_PUBLIC_LENGTH: usize = 1312;
const ED25519_PUBLIC_LENGTH: usize = 32;
const PUBLIC_LENGTH: usize = MLDSA_PUBLIC_LENGTH + ED25519_PUBLIC_LENGTH;
const SECRET_LENGTH: usize = 64;
const PREFIX: &[u8] = b"CompositeAlgorithmSignatures2025";
const LABEL: &[u8] = b"COMPSIG-MLDSA44-Ed25519-SHA512";

pub struct CompositeKey {
	mldsa: ExpandedSigningKey<MlDsa44>,
	ed25519: ed25519_dalek::SigningKey,
	pub blob: Vec<u8>,
}

fn string(bytes: &[u8]) -> Vec<u8> {
	let mut out = Vec::with_capacity(bytes.len() + 4);
	bytes
		.encode(&mut out)
		.expect("writing to a vector cannot fail");
	out
}

pub fn fingerprint(blob: &[u8]) -> String {
	format!("SHA256:{}", STANDARD_NO_PAD.encode(Sha256::digest(blob)))
}

/// Reads an `ssh-mldsa44-ed25519` private key, decrypting it with the passphrase when it is protected. Returns `None`
/// for other key types, a wrong passphrase or a damaged key.
#[cfg(test)]
pub fn load(text: &str, passphrase: &str) -> Option<CompositeKey> {
	from_opened(&super::openssh::open(text, passphrase)?)
}

/// The composite key in an opened container, checked against its public key: the private part holds the 32 byte
/// ML-DSA-44 seed and the 32 byte Ed25519 seed.
pub fn from_opened(opened: &Opened) -> Option<CompositeKey> {
	let mut blob_reader = Decoder::new(opened.blob.as_slice()).ok()?;
	if String::decode(&mut blob_reader).ok()? != ALGORITHM {
		return None;
	}
	let public = Vec::<u8>::decode(&mut blob_reader).ok()?;
	if public.len() != PUBLIC_LENGTH || !blob_reader.is_finished() {
		return None;
	}

	let mut private = Decoder::new(opened.section.as_slice()).ok()?;
	if String::decode(&mut private).ok()? != ALGORITHM
		|| Vec::<u8>::decode(&mut private).ok()? != public
	{
		return None;
	}
	let secret = Zeroizing::new(Vec::<u8>::decode(&mut private).ok()?);
	if secret.len() != SECRET_LENGTH {
		return None;
	}

	let mldsa_seed = Zeroizing::new(B32::try_from(&secret[..32]).ok()?);
	let ed25519_seed = Zeroizing::new(<[u8; 32]>::try_from(&secret[32..]).ok()?);
	let mldsa = ExpandedSigningKey::<MlDsa44>::from_seed(&mldsa_seed);
	let ed25519 = ed25519_dalek::SigningKey::from_bytes(&ed25519_seed);

	let mut derived = mldsa.verifying_key().encode().to_vec();
	derived.extend_from_slice(ed25519.verifying_key().as_bytes());
	if derived != public {
		return None;
	}

	Some(CompositeKey {
		mldsa,
		ed25519,
		blob: opened.blob.clone(),
	})
}

impl CompositeKey {
	/// Signs as the draft defines it: both parts sign M' = Prefix || Label || len(ctx) || ctx || SHA-512(data) with an
	/// empty ctx, ML-DSA-44 with the label as its context, and the signature is the ML-DSA signature followed by the
	/// Ed25519 one. ML-DSA signing is hedged with fresh randomness.
	pub fn sign(&self, data: &[u8]) -> Option<Vec<u8>> {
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
		let ed25519 = self.ed25519.sign(&message);

		let mut signature = mldsa.encode().to_vec();
		signature.extend_from_slice(&ed25519.to_bytes());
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

	fn mldsa_keygen_available() -> bool {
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
		if !mldsa_keygen_available() {
			return;
		}
		let folder = temp_folder("composite");

		let (plain, plain_public) = generated(&folder, "plain", &["-t", "mldsa44-ed25519"], "");
		let key = load(&plain, "").unwrap();
		let encoded = plain_public.split_whitespace().nth(1).unwrap();
		assert_eq!(
			base64::engine::general_purpose::STANDARD.encode(&key.blob),
			encoded
		);

		let (protected, protected_public) = generated(
			&folder,
			"protected",
			&["-t", "mldsa44-ed25519"],
			"correct horse",
		);
		assert!(load(&protected, "").is_none());
		assert!(load(&protected, "wrong").is_none());
		let key = load(&protected, "correct horse").unwrap();
		assert_eq!(
			base64::engine::general_purpose::STANDARD.encode(&key.blob),
			protected_public.split_whitespace().nth(1).unwrap()
		);

		let _ = std::fs::remove_dir_all(folder);
	}

	#[test]
	fn signatures_have_the_draft_layout_and_are_hedged() {
		if !mldsa_keygen_available() {
			return;
		}
		let folder = temp_folder("composite-sign");
		let (private_key, _) = generated(&folder, "key", &["-t", "mldsa44-ed25519"], "");
		let key = load(&private_key, "").unwrap();

		let first = key.sign(b"challenge").unwrap();
		let second = key.sign(b"challenge").unwrap();
		let mut reader = Decoder::new(first.as_slice()).unwrap();
		assert_eq!(String::decode(&mut reader).unwrap(), ALGORITHM);
		assert_eq!(Vec::<u8>::decode(&mut reader).unwrap().len(), 2420 + 64);
		assert!(reader.is_finished());
		assert_ne!(first, second);

		let _ = std::fs::remove_dir_all(folder);
	}

	#[test]
	fn ignores_other_keys_and_damaged_text() {
		assert!(load("", "").is_none());
		assert!(
			load(
				"-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----",
				""
			)
			.is_none()
		);
		if !keygen_available() {
			return;
		}
		let folder = temp_folder("composite-other");
		let (ed25519, _) = generated(&folder, "ed25519", &["-t", "ed25519"], "");
		assert!(load(&ed25519, "").is_none());
		let _ = std::fs::remove_dir_all(folder);
	}
}
