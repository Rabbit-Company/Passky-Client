use rsa::sha2::Digest;
use rsa::signature::SignatureEncoding;
use rsa::signature::hazmat::PrehashSigner;
use serde::Deserialize;
use ssh_encoding::{Decode, Decoder, Encode};
use ssh_key::private::{KeypairData, RsaKeypair};
use ssh_key::{Algorithm, HashAlg, Mpint, PrivateKey, Signature};

use super::composite::{self, CompositeKey};
use super::composite_p384::{self, CompositeP384Key};
use super::openssh;
use super::protocol::{RSA_SHA2_256, RSA_SHA2_512};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyInput {
	pub id: i64,
	pub name: String,
	pub private_key: String,
	pub passphrase: String,
}

pub struct AgentKey {
	pub name: String,
	pub blob: Vec<u8>,
	pub fingerprint: String,
	private: Private,
}

enum Private {
	Standard(Box<PrivateKey>),
	Composite(Box<CompositeKey>),
	CompositeP384(Box<CompositeP384Key>),
}

#[derive(Debug, PartialEq, Eq)]
pub enum SignError {
	Sha1Rsa,
	Failed,
}

pub fn load(input: &KeyInput) -> Option<AgentKey> {
	let opened = openssh::open(&input.private_key, &input.passphrase)?;
	let algorithm = opened.algorithm()?;

	if algorithm == composite::ALGORITHM {
		let key = composite::from_opened(&opened)?;
		return Some(AgentKey {
			name: input.name.clone(),
			fingerprint: composite::fingerprint(&key.blob),
			blob: key.blob.clone(),
			private: Private::Composite(Box::new(key)),
		});
	}
	if algorithm == composite_p384::ALGORITHM {
		let key = composite_p384::from_opened(&opened)?;
		return Some(AgentKey {
			name: input.name.clone(),
			fingerprint: composite::fingerprint(&key.blob),
			blob: key.blob.clone(),
			private: Private::CompositeP384(key),
		});
	}

	let section = if algorithm.starts_with("ecdsa-sha2-") {
		openssh::padded_ecdsa(&opened.section)?
	} else {
		opened.section.clone()
	};
	let mut reader = Decoder::new(section.as_slice()).ok()?;
	let data = KeypairData::decode(&mut reader).ok()?;
	let comment = String::decode(&mut reader).ok()?;
	let private = PrivateKey::new(data, comment).ok()?;

	let blob = private.public_key().to_bytes().ok()?;
	if blob != opened.blob {
		return None;
	}
	let fingerprint = private.fingerprint(HashAlg::Sha256).to_string();

	Some(AgentKey {
		name: input.name.clone(),
		blob,
		fingerprint,
		private: Private::Standard(Box::new(private)),
	})
}

fn rsa_private(keypair: &RsaKeypair) -> Result<rsa::PrivateKey, SignError> {
	// An mpint is never negative since ssh-encoding 0.4, and zero is refused by the rsa crate.
	let int = |value: &Mpint| -> Result<rsa::BoxedUint, SignError> {
		match value.as_bytes() {
			[] => Err(SignError::Failed),
			bytes => Ok(rsa::BoxedUint::from_be_slice_vartime(bytes)),
		}
	};
	let (public, private) = (keypair.public(), keypair.private());
	let primes = vec![int(private.p())?, int(private.q())?];
	rsa::PrivateKey::from_components(
		int(public.n())?,
		int(public.e())?,
		int(private.d())?,
		primes,
	)
	.map_err(|_| SignError::Failed)
}

/// RSA PKCS#1 v1.5 with the `rsa` crate 0.10, which signs in constant time with blinding (RUSTSEC-2023-0071 is
/// fixed there).
fn sign_rsa<D>(keypair: &RsaKeypair, data: &[u8], hash: HashAlg) -> Result<Signature, SignError>
where
	D: Digest + rsa::pkcs8::AssociatedOid,
{
	let signer = rsa::pkcs1v15::SigningKey::<D>::new(rsa_private(keypair)?);
	let signature = signer
		.sign_prehash(&D::digest(data))
		.map_err(|_| SignError::Failed)?;
	Signature::new(Algorithm::Rsa { hash: Some(hash) }, signature.to_vec())
		.map_err(|_| SignError::Failed)
}

/// Signs `data` and returns the signature encoded for the agent reply.
pub fn sign(key: &AgentKey, data: &[u8], flags: u32) -> Result<Vec<u8>, SignError> {
	let private = match &key.private {
		Private::Composite(key) => return key.sign(data).ok_or(SignError::Failed),
		Private::CompositeP384(key) => return key.sign(data).ok_or(SignError::Failed),
		Private::Standard(private) => &**private,
	};
	let signature = match private.key_data() {
		KeypairData::Rsa(keypair) if flags & RSA_SHA2_512 != 0 => {
			sign_rsa::<rsa::sha2::Sha512>(keypair, data, HashAlg::Sha512)
		}
		KeypairData::Rsa(keypair) if flags & RSA_SHA2_256 != 0 => {
			sign_rsa::<rsa::sha2::Sha256>(keypair, data, HashAlg::Sha256)
		}
		KeypairData::Rsa(_) => Err(SignError::Sha1Rsa),
		_ => signature::Signer::try_sign(private, data).map_err(|_| SignError::Failed),
	}?;
	encode(&signature).ok_or(SignError::Failed)
}

fn encode(signature: &Signature) -> Option<Vec<u8>> {
	let mut out = Vec::new();
	signature.encode(&mut out).ok()?;
	Some(out)
}

#[cfg(test)]
pub mod tests {
	use super::*;
	use rsa::signature::hazmat::PrehashVerifier;
	use ssh_key::public::KeyData;
	use std::path::PathBuf;
	use std::process::Command;

	pub fn keygen_available() -> bool {
		Command::new("ssh-keygen").arg("-?").output().is_ok()
	}

	pub fn generated(
		folder: &std::path::Path,
		name: &str,
		args: &[&str],
		passphrase: &str,
	) -> (String, String) {
		let path: PathBuf = folder.join(name);
		let status = Command::new("ssh-keygen")
			.args(["-q", "-f"])
			.arg(&path)
			.args(args)
			.args(["-N", passphrase, "-C", name])
			.stdin(std::process::Stdio::null())
			.status()
			.unwrap();
		assert!(status.success());
		(
			std::fs::read_to_string(&path).unwrap(),
			std::fs::read_to_string(path.with_extension("pub")).unwrap(),
		)
	}

	pub fn temp_folder(label: &str) -> PathBuf {
		static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
		let unique = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
		let label: String = label.chars().filter(char::is_ascii_alphanumeric).collect();
		let folder = std::env::temp_dir().join(format!(
			"passky-agent-{label}-{}-{unique}",
			std::process::id()
		));
		let _ = std::fs::remove_dir_all(&folder);
		std::fs::create_dir_all(&folder).unwrap();
		folder
	}

	/// Checks a signature: RSA with the `rsa` crate (the agent no longer turns on `ssh-key`'s RSA support), the
	/// other types with `ssh-key`.
	fn verifies(public: &ssh_key::PublicKey, data: &[u8], signature: &Signature) -> bool {
		let KeyData::Rsa(key) = public.key_data() else {
			return signature::Verifier::verify(public.key_data(), data, signature).is_ok();
		};
		let int = |value: &Mpint| rsa::BoxedUint::from_be_slice_vartime(value.as_bytes());
		let key = rsa::PublicKey::new(int(key.n()), int(key.e())).unwrap();
		let Ok(parsed) = rsa::pkcs1v15::Signature::try_from(signature.as_bytes()) else {
			return false;
		};
		match signature.algorithm() {
			Algorithm::Rsa {
				hash: Some(HashAlg::Sha512),
			} => rsa::pkcs1v15::VerifyingKey::<rsa::sha2::Sha512>::new(key)
				.verify_prehash(&rsa::sha2::Sha512::digest(data), &parsed)
				.is_ok(),
			Algorithm::Rsa {
				hash: Some(HashAlg::Sha256),
			} => rsa::pkcs1v15::VerifyingKey::<rsa::sha2::Sha256>::new(key)
				.verify_prehash(&rsa::sha2::Sha256::digest(data), &parsed)
				.is_ok(),
			_ => false,
		}
	}

	fn decoded(encoded: Vec<u8>) -> Signature {
		Signature::try_from(encoded.as_slice()).unwrap()
	}

	fn input(private_key: String, passphrase: &str) -> KeyInput {
		KeyInput {
			id: 1,
			name: "test".into(),
			private_key,
			passphrase: passphrase.into(),
		}
	}

	#[test]
	fn signs_with_every_common_key_type() {
		if !keygen_available() {
			return;
		}
		let folder = temp_folder("types");

		for (name, args) in [
			("ed25519", vec!["-t", "ed25519"]),
			("ecdsa", vec!["-t", "ecdsa", "-b", "256"]),
			("ecdsa384", vec!["-t", "ecdsa", "-b", "384"]),
			("ecdsa521", vec!["-t", "ecdsa", "-b", "521"]),
			("rsa", vec!["-t", "rsa", "-b", "2048"]),
			("rsa4096", vec!["-t", "rsa", "-b", "4096"]),
		] {
			let (private_key, public_key) = generated(&folder, name, &args, "");
			let key = load(&input(private_key.clone(), "")).unwrap_or_else(|| {
				panic!(
					"{name}: {:?}",
					PrivateKey::from_openssh(private_key.trim()).err()
				)
			});
			let public = ssh_key::PublicKey::from_openssh(&public_key).unwrap();

			assert_eq!(key.blob, public.to_bytes().unwrap(), "{name}");
			assert_eq!(
				key.fingerprint,
				public.fingerprint(HashAlg::Sha256).to_string(),
				"{name}"
			);

			let flags = if name.starts_with("rsa") {
				RSA_SHA2_512
			} else {
				0
			};
			let signature = decoded(sign(&key, b"challenge", flags).unwrap());
			assert!(verifies(&public, b"challenge", &signature), "{name}");
			assert!(!verifies(&public, b"other", &signature), "{name}");
		}

		let _ = std::fs::remove_dir_all(folder);
	}

	#[test]
	fn rsa_uses_the_requested_hash_and_never_sha1() {
		if !keygen_available() {
			return;
		}
		let folder = temp_folder("rsa");
		let (private_key, public_key) = generated(&folder, "rsa", &["-t", "rsa", "-b", "2048"], "");
		let key = load(&input(private_key, "")).unwrap();
		let public = ssh_key::PublicKey::from_openssh(&public_key).unwrap();

		let sha256 = decoded(sign(&key, b"data", RSA_SHA2_256).unwrap());
		assert_eq!(
			sha256.algorithm(),
			Algorithm::Rsa {
				hash: Some(HashAlg::Sha256)
			}
		);
		assert!(verifies(&public, b"data", &sha256));

		let sha512 = decoded(sign(&key, b"data", RSA_SHA2_512).unwrap());
		assert_eq!(
			sha512.algorithm(),
			Algorithm::Rsa {
				hash: Some(HashAlg::Sha512)
			}
		);
		assert!(verifies(&public, b"data", &sha512));
		assert!(!verifies(&public, b"date", &sha512));

		assert_eq!(sign(&key, b"data", 0).unwrap_err(), SignError::Sha1Rsa);
		let _ = std::fs::remove_dir_all(folder);
	}

	#[test]
	fn opens_keys_protected_by_their_passphrase() {
		if !keygen_available() {
			return;
		}
		let folder = temp_folder("protected");
		let (private_key, _) = generated(&folder, "protected", &["-t", "ed25519"], "correct horse");

		assert!(load(&input(private_key.clone(), "wrong")).is_none());
		assert!(load(&input(private_key.clone(), "")).is_none());
		assert!(load(&input(private_key, "correct horse")).is_some());
		let _ = std::fs::remove_dir_all(folder);
	}

	#[test]
	fn ignores_text_that_is_not_an_openssh_key() {
		for text in [
			"",
			"hello",
			"-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----",
			"-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----",
		] {
			assert!(load(&input(text.into(), "")).is_none(), "{text}");
		}
	}

	#[test]
	fn encodes_signatures_for_the_agent_reply() {
		if !keygen_available() {
			return;
		}
		let folder = temp_folder("encode");
		let (private_key, _) = generated(&folder, "ed25519", &["-t", "ed25519"], "");
		let key = load(&input(private_key, "")).unwrap();
		let encoded = sign(&key, b"x", 0).unwrap();

		assert_eq!(&encoded[..4], &11u32.to_be_bytes());
		assert_eq!(&encoded[4..15], b"ssh-ed25519");
		assert_eq!(
			Signature::try_from(encoded.as_slice()).unwrap().algorithm(),
			Algorithm::Ed25519
		);
		let _ = std::fs::remove_dir_all(folder);
	}
}
