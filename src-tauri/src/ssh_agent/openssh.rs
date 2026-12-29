//! The openssh-key-v1 private key container. Opening it here, instead of in the `ssh-key` crate, lets the agent read
//! key types that crate does not know (`ssh-mldsa44-ed25519` and `ssh-mldsa87-p384`) and ECDSA scalars it decodes too strictly.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use ssh_encoding::{Decode, Decoder, Encode};
use ssh_key::{Cipher, Kdf};
use zeroize::Zeroizing;

const MAGIC: &[u8] = b"openssh-key-v1\0";
const BEGIN: &str = "-----BEGIN OPENSSH PRIVATE KEY-----";
const END: &str = "-----END OPENSSH PRIVATE KEY-----";

/// One opened private key: the public key blob and the decrypted private section after its two check numbers, which
/// starts with the key type name.
pub struct Opened {
	pub blob: Vec<u8>,
	pub section: Zeroizing<Vec<u8>>,
}

impl Opened {
	pub fn algorithm(&self) -> Option<String> {
		String::decode(&mut Decoder::new(self.section.as_slice()).ok()?).ok()
	}
}

/// Opens a private key, decrypting it with the passphrase when it is protected. Returns `None` for text that is not a
/// single openssh-key-v1 key, a wrong passphrase or a damaged key.
pub fn open(text: &str, passphrase: &str) -> Option<Opened> {
	let body = text.trim().strip_prefix(BEGIN)?.strip_suffix(END)?;
	let clean: String = body
		.chars()
		.filter(|character| !character.is_whitespace())
		.collect();
	let bytes = Zeroizing::new(STANDARD.decode(clean).ok()?);

	let mut reader = Decoder::new(bytes.strip_prefix(MAGIC)?).ok()?;
	let cipher = Cipher::new(&String::decode(&mut reader).ok()?).ok()?;
	let kdf = Kdf::decode(&mut reader).ok()?;
	if u32::decode(&mut reader).ok()? != 1 {
		return None;
	}
	let blob = Vec::<u8>::decode(&mut reader).ok()?;
	let mut section = Zeroizing::new(Vec::<u8>::decode(&mut reader).ok()?);

	if cipher.is_some() {
		let tag = if cipher.has_tag() {
			let rest = reader.read_slice(reader.remaining_len()).ok()?;
			Some(ssh_cipher::Tag::try_from(rest).ok()?)
		} else {
			None
		};
		let (key, iv) = kdf.derive_key_and_iv(cipher, passphrase).ok()?;
		cipher.decrypt(&key, &iv, &mut section, tag).ok()?;
	} else if !kdf.is_none() || !reader.is_finished() {
		return None;
	}

	let mut private = Decoder::new(section.as_slice()).ok()?;
	let first = u32::decode(&mut private).ok()?;
	if first != u32::decode(&mut private).ok()? {
		return None;
	}
	let rest = private.read_slice(private.remaining_len()).ok()?;
	Some(Opened {
		blob,
		section: Zeroizing::new(rest.to_vec()),
	})
}

/// Field size in bytes of the ECDSA curves.
fn scalar_length(curve: &str) -> Option<usize> {
	match curve {
		"nistp256" => Some(32),
		"nistp384" => Some(48),
		"nistp521" => Some(66),
		_ => None,
	}
}

/// OpenSSH writes the ECDSA private scalar as a minimal mpint, so it is shorter than the field when it starts with zero
/// bytes (about a quarter of P-521 keys), and `ssh-key` 0.6 refuses that. This writes it at full length.
pub fn padded_ecdsa(section: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
	let mut reader = Decoder::new(section).ok()?;
	let algorithm = String::decode(&mut reader).ok()?;
	let curve = String::decode(&mut reader).ok()?;
	let point = Vec::<u8>::decode(&mut reader).ok()?;
	let scalar = Zeroizing::new(Vec::<u8>::decode(&mut reader).ok()?);
	let length = scalar_length(&curve)?;

	let digits = scalar
		.iter()
		.position(|&byte| byte != 0)
		.map_or(&[][..], |start| &scalar[start..]);
	if digits.len() > length
		|| digits
			.first()
			.is_some_and(|&byte| byte >= 0x80 && scalar.first() != Some(&0))
	{
		return None;
	}
	let mut full = Zeroizing::new(vec![0u8; length + 1]);
	full[length + 1 - digits.len()..].copy_from_slice(digits);
	let scalar = if full[1] >= 0x80 {
		&full[..]
	} else {
		&full[1..]
	};

	let mut out = Zeroizing::new(Vec::with_capacity(section.len() + 2));
	algorithm.encode(&mut *out).ok()?;
	curve.encode(&mut *out).ok()?;
	point.encode(&mut *out).ok()?;
	scalar.encode(&mut *out).ok()?;
	out.extend_from_slice(reader.read_slice(reader.remaining_len()).ok()?);
	Some(out)
}

#[cfg(test)]
mod tests {
	use super::*;

	fn section(scalar: &[u8]) -> Vec<u8> {
		let mut out = Vec::new();
		"ecdsa-sha2-nistp521".encode(&mut out).unwrap();
		"nistp521".encode(&mut out).unwrap();
		[4u8; 133].as_slice().encode(&mut out).unwrap();
		scalar.encode(&mut out).unwrap();
		"comment".encode(&mut out).unwrap();
		out
	}

	fn scalar_of(section: &[u8]) -> Vec<u8> {
		let mut reader = Decoder::new(section).unwrap();
		for _ in 0..3 {
			Vec::<u8>::decode(&mut reader).unwrap();
		}
		let scalar = Vec::<u8>::decode(&mut reader).unwrap();
		assert_eq!(String::decode(&mut reader).unwrap(), "comment");
		scalar
	}

	#[test]
	fn pads_short_scalars_to_the_field_size() {
		let mut short = vec![0x7f; 64];
		short[0] = 0x12;
		let padded = scalar_of(&padded_ecdsa(&section(&short)).unwrap());
		assert_eq!(padded.len(), 66);
		assert_eq!(&padded[..2], &[0, 0]);
		assert_eq!(&padded[2..], short.as_slice());

		let full = [0x01; 66];
		assert_eq!(scalar_of(&padded_ecdsa(&section(&full)).unwrap()), full);
	}

	#[test]
	fn refuses_scalars_longer_than_the_field() {
		assert!(padded_ecdsa(&section(&[0x01; 67])).is_none());
	}
}
