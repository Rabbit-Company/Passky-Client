use base64::{Engine, engine::general_purpose::STANDARD};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use x_wing::{
	CIPHERTEXT_SIZE, Ciphertext, DecapsulationKeyRejectNonContrib, Decapsulator,
	ENCAPSULATION_KEY_SIZE, ENCAPSULATION_RANDOMNESS_SIZE, EncapsulationKey, KeyExport,
	TryDecapsulate,
};
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::Zeroizing;

const KEY_LENGTH: usize = 32;
const NONCE_LENGTH: usize = 24;
const WRAP_CONTEXT: &[u8] = b"passky windows hello private key";
const SEAL_CONTEXT: &[u8] = b"passky windows hello vault keys";
const X_WING_SEAL_CONTEXT: &[u8] = b"passky windows hello vault keys x-wing";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LockError {
	Invalidated,
	Damaged,
	Random,
}

impl LockError {
	pub fn code(self) -> &'static str {
		match self {
			Self::Invalidated => "invalidated",
			Self::Damaged | Self::Random => "failed",
		}
	}
}

/// The public half of the lock. Locks made before Passky 10.1 used X25519 alone;
/// new locks use X-Wing (X25519 + ML-KEM-768), so breaking X25519 is not enough
/// to open them. Old locks are still opened and replaced on the next unlock.
enum Recipient {
	Legacy(PublicKey),
	XWing(Box<EncapsulationKey>),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HelloLock {
	challenge: String,
	public_key: String,
	private_key: String,
}

fn random<const N: usize>() -> Result<[u8; N], LockError> {
	let mut bytes = [0u8; N];
	getrandom::fill(&mut bytes).map_err(|_| LockError::Random)?;
	Ok(bytes)
}

fn derive(secret: &[u8], salt: &[u8], context: &[u8]) -> Zeroizing<[u8; KEY_LENGTH]> {
	let mut key = Zeroizing::new([0u8; KEY_LENGTH]);
	Hkdf::<Sha256>::new(Some(salt), secret)
		.expand(context, key.as_mut())
		.expect("32 bytes is a valid HKDF length");
	key
}

fn encrypt(
	key: &[u8; KEY_LENGTH],
	plaintext: &[u8],
	associated: &[u8],
) -> Result<Vec<u8>, LockError> {
	let nonce = random::<NONCE_LENGTH>()?;
	let ciphertext = XChaCha20Poly1305::new(key.into())
		.encrypt(
			&XNonce::from(nonce),
			Payload {
				msg: plaintext,
				aad: associated,
			},
		)
		.map_err(|_| LockError::Damaged)?;
	Ok([nonce.as_slice(), &ciphertext].concat())
}

fn decrypt(key: &[u8; KEY_LENGTH], sealed: &[u8], associated: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
	if sealed.len() < NONCE_LENGTH {
		return None;
	}
	let (nonce, ciphertext) = sealed.split_at(NONCE_LENGTH);
	XChaCha20Poly1305::new(key.into())
		.decrypt(
			&XNonce::try_from(nonce).ok()?,
			Payload {
				msg: ciphertext,
				aad: associated,
			},
		)
		.ok()
		.map(Zeroizing::new)
}

fn decode<const N: usize>(text: &str) -> Result<[u8; N], LockError> {
	STANDARD
		.decode(text)
		.ok()
		.and_then(|bytes| bytes.try_into().ok())
		.ok_or(LockError::Damaged)
}

fn decode_vec(text: &str) -> Result<Vec<u8>, LockError> {
	STANDARD.decode(text).map_err(|_| LockError::Damaged)
}

impl HelloLock {
	pub fn new_challenge() -> Result<[u8; KEY_LENGTH], LockError> {
		random()
	}

	pub fn create(challenge: [u8; KEY_LENGTH], signature: &[u8]) -> Result<Self, LockError> {
		let seed = Zeroizing::new(random::<KEY_LENGTH>()?);
		let public = DecapsulationKeyRejectNonContrib::from(*seed)
			.encapsulation_key()
			.to_bytes();
		let wrap = derive(signature, &challenge, WRAP_CONTEXT);
		let private = encrypt(&wrap, seed.as_slice(), &public)?;

		Ok(Self {
			challenge: STANDARD.encode(challenge),
			public_key: STANDARD.encode(public),
			private_key: STANDARD.encode(private),
		})
	}

	pub fn challenge(&self) -> Result<[u8; KEY_LENGTH], LockError> {
		decode(&self.challenge)
	}

	/// Whether this lock still uses X25519 alone and should be replaced.
	pub fn is_legacy(&self) -> bool {
		matches!(self.recipient(), Ok(Recipient::Legacy(_)))
	}

	fn recipient(&self) -> Result<Recipient, LockError> {
		let public = decode_vec(&self.public_key)?;
		match public.len() {
			KEY_LENGTH => Ok(Recipient::Legacy(PublicKey::from(
				<[u8; KEY_LENGTH]>::try_from(public.as_slice()).map_err(|_| LockError::Damaged)?,
			))),
			ENCAPSULATION_KEY_SIZE => EncapsulationKey::try_from(public.as_slice())
				.map(|key| Recipient::XWing(Box::new(key)))
				.map_err(|_| LockError::Damaged),
			_ => Err(LockError::Damaged),
		}
	}

	pub fn seal(&self, plaintext: &str) -> Result<String, LockError> {
		match self.recipient()? {
			Recipient::Legacy(recipient) => seal_legacy(&recipient, plaintext),
			Recipient::XWing(recipient) => seal_x_wing(&recipient, plaintext),
		}
	}

	pub fn open(&self, signature: &[u8], sealed: &str) -> Result<String, LockError> {
		let challenge = self.challenge()?;
		let public = decode_vec(&self.public_key)?;
		let recipient = self.recipient()?;
		let wrap = derive(signature, &challenge, WRAP_CONTEXT);
		let private =
			decrypt(&wrap, &decode_vec(&self.private_key)?, &public).ok_or(LockError::Invalidated)?;
		let secret = Zeroizing::new(
			<[u8; KEY_LENGTH]>::try_from(private.as_slice()).map_err(|_| LockError::Damaged)?,
		);

		let sealed = decode_vec(sealed)?;
		let plaintext = match recipient {
			Recipient::Legacy(recipient) => open_legacy(&secret, &recipient, &sealed)?,
			Recipient::XWing(recipient) => open_x_wing(&secret, &recipient, &sealed)?,
		};
		String::from_utf8(plaintext.to_vec()).map_err(|_| LockError::Damaged)
	}
}

fn seal_x_wing(recipient: &EncapsulationKey, plaintext: &str) -> Result<String, LockError> {
	let randomness = Zeroizing::new(random::<ENCAPSULATION_RANDOMNESS_SIZE>()?);
	let (ciphertext, shared) = recipient.encapsulate_deterministic(&(*randomness).into());
	let shared = Zeroizing::new(<[u8; KEY_LENGTH]>::from(shared));

	let key = derive(
		shared.as_slice(),
		&[ciphertext.as_slice(), &recipient.to_bytes()].concat(),
		X_WING_SEAL_CONTEXT,
	);
	let sealed = encrypt(&key, plaintext.as_bytes(), &ciphertext)?;
	Ok(STANDARD.encode([ciphertext.as_slice(), &sealed].concat()))
}

fn open_x_wing(
	seed: &[u8; KEY_LENGTH],
	recipient: &EncapsulationKey,
	sealed: &[u8],
) -> Result<Zeroizing<Vec<u8>>, LockError> {
	let secret = DecapsulationKeyRejectNonContrib::from(*seed);
	if secret.encapsulation_key() != recipient {
		return Err(LockError::Damaged);
	}
	if sealed.len() < CIPHERTEXT_SIZE {
		return Err(LockError::Damaged);
	}
	let (ciphertext, rest) = sealed.split_at(CIPHERTEXT_SIZE);
	let encapsulated = Ciphertext::try_from(ciphertext).map_err(|_| LockError::Damaged)?;
	let shared = secret
		.try_decapsulate(&encapsulated)
		.map_err(|_| LockError::Damaged)?;
	let shared = Zeroizing::new(<[u8; KEY_LENGTH]>::from(shared));

	let key = derive(
		shared.as_slice(),
		&[ciphertext, &recipient.to_bytes()].concat(),
		X_WING_SEAL_CONTEXT,
	);
	decrypt(&key, rest, ciphertext).ok_or(LockError::Damaged)
}

fn seal_legacy(recipient: &PublicKey, plaintext: &str) -> Result<String, LockError> {
	let ephemeral = StaticSecret::from(random::<KEY_LENGTH>()?);
	let sender = PublicKey::from(&ephemeral);
	let shared = ephemeral.diffie_hellman(recipient);
	if !shared.was_contributory() {
		return Err(LockError::Damaged);
	}

	let key = derive(
		shared.as_bytes(),
		&[sender.as_bytes().as_slice(), recipient.as_bytes()].concat(),
		SEAL_CONTEXT,
	);
	let ciphertext = encrypt(&key, plaintext.as_bytes(), sender.as_bytes())?;
	Ok(STANDARD.encode([sender.as_bytes().as_slice(), &ciphertext].concat()))
}

fn open_legacy(
	secret: &[u8; KEY_LENGTH],
	recipient: &PublicKey,
	sealed: &[u8],
) -> Result<Zeroizing<Vec<u8>>, LockError> {
	if sealed.len() < KEY_LENGTH {
		return Err(LockError::Damaged);
	}
	let (sender, ciphertext) = sealed.split_at(KEY_LENGTH);
	let shared = StaticSecret::from(*secret).diffie_hellman(&PublicKey::from(
		<[u8; KEY_LENGTH]>::try_from(sender).map_err(|_| LockError::Damaged)?,
	));
	if !shared.was_contributory() {
		return Err(LockError::Damaged);
	}

	let key = derive(
		shared.as_bytes(),
		&[sender, recipient.as_bytes().as_slice()].concat(),
		SEAL_CONTEXT,
	);
	decrypt(&key, ciphertext, sender).ok_or(LockError::Damaged)
}

#[cfg(test)]
mod tests {
	use super::*;

	const SIGNATURE: &[u8] = b"9c4e1a7f3b2d8e6c0a5f9b1d7e3c2a4f6b8d0e1c3a5f7b9d2e4c6a8f0b1d3e5c";

	fn lock() -> HelloLock {
		HelloLock::create(HelloLock::new_challenge().unwrap(), SIGNATURE).unwrap()
	}

	/// A lock as Passky made it before X-Wing: an X25519 key wrapped the same way.
	fn legacy_lock(challenge: [u8; KEY_LENGTH]) -> HelloLock {
		let secret = StaticSecret::from([3; KEY_LENGTH]);
		let public = PublicKey::from(&secret);
		let wrap = derive(SIGNATURE, &challenge, WRAP_CONTEXT);
		HelloLock {
			challenge: STANDARD.encode(challenge),
			public_key: STANDARD.encode(public.as_bytes()),
			private_key: STANDARD.encode(encrypt(&wrap, secret.as_bytes(), public.as_bytes()).unwrap()),
		}
	}

	/// Locks and vault keys sealed by Passky 10.6.0, before its crypto libraries were updated. People who turned on
	/// Windows Hello then must still be able to open their vault with it.
	#[test]
	fn opens_locks_sealed_by_earlier_versions() {
		let fixture: serde_json::Value =
			serde_json::from_str(include_str!("hello_lock_fixture.json")).unwrap();
		let signature = fixture["signature"].as_str().unwrap().as_bytes();
		for kind in ["xWing", "legacy"] {
			let lock: HelloLock = serde_json::from_value(fixture[kind]["lock"].clone()).unwrap();
			let sealed = fixture[kind]["sealed"].as_str().unwrap();
			assert_eq!(lock.is_legacy(), kind == "legacy");
			assert_eq!(
				lock.open(signature, sealed).unwrap(),
				fixture["plaintext"].as_str().unwrap()
			);
			assert_eq!(
				lock.open(b"another signature", sealed),
				Err(LockError::Invalidated)
			);
		}
	}

	#[test]
	fn new_locks_use_x_wing() {
		let lock = lock();
		let sealed = STANDARD.decode(lock.seal("4d7f2a9c1e8b").unwrap()).unwrap();

		assert!(!lock.is_legacy());
		assert_eq!(
			decode_vec(&lock.public_key).unwrap().len(),
			ENCAPSULATION_KEY_SIZE
		);
		assert_eq!(sealed.len(), CIPHERTEXT_SIZE + NONCE_LENGTH + 12 + 16);
	}

	#[test]
	fn legacy_locks_still_open_and_can_be_replaced_with_the_same_signature() {
		let challenge = [9; KEY_LENGTH];
		let legacy = legacy_lock(challenge);
		let sealed = legacy.seal("4d7f2a9c1e8b").unwrap();

		assert!(legacy.is_legacy());
		assert_eq!(
			STANDARD.decode(&sealed).unwrap().len(),
			KEY_LENGTH + NONCE_LENGTH + 12 + 16
		);
		assert_eq!(legacy.open(SIGNATURE, &sealed).unwrap(), "4d7f2a9c1e8b");
		assert_eq!(
			legacy.open(b"another signature", &sealed),
			Err(LockError::Invalidated)
		);

		let upgraded = HelloLock::create(legacy.challenge().unwrap(), SIGNATURE).unwrap();
		let resealed = upgraded.seal("4d7f2a9c1e8b").unwrap();
		assert!(!upgraded.is_legacy());
		assert_eq!(upgraded.challenge().unwrap(), challenge);
		assert_eq!(upgraded.open(SIGNATURE, &resealed).unwrap(), "4d7f2a9c1e8b");
		assert!(upgraded.open(SIGNATURE, &sealed).is_err());
		assert!(legacy.open(SIGNATURE, &resealed).is_err());
	}

	#[test]
	fn opens_what_it_sealed_with_the_same_signature() {
		let lock = lock();
		let sealed = lock.seal("{\"vaultKey\":\"4d7f2a9c1e8b\"}").unwrap();
		assert_eq!(
			lock.open(SIGNATURE, &sealed).unwrap(),
			"{\"vaultKey\":\"4d7f2a9c1e8b\"}"
		);
	}

	#[test]
	fn sealing_needs_no_signature_and_never_repeats() {
		let lock = lock();
		assert_ne!(
			lock.seal("4d7f2a9c1e8b").unwrap(),
			lock.seal("4d7f2a9c1e8b").unwrap()
		);
	}

	#[test]
	fn another_signature_means_windows_hello_changed() {
		let lock = lock();
		let sealed = lock.seal("4d7f2a9c1e8b").unwrap();
		assert_eq!(
			lock.open(b"another signature", &sealed),
			Err(LockError::Invalidated)
		);
		assert_eq!(LockError::Invalidated.code(), "invalidated");
	}

	#[test]
	fn the_stored_lock_does_not_contain_the_private_key() {
		let lock = HelloLock::create([7; KEY_LENGTH], SIGNATURE).unwrap();
		let json = serde_json::to_string(&lock).unwrap();
		let private = decode_vec(&lock.private_key).unwrap();

		assert_eq!(private.len(), NONCE_LENGTH + KEY_LENGTH + 16);
		assert_eq!(lock.challenge().unwrap(), [7; KEY_LENGTH]);
		assert_eq!(serde_json::from_str::<HelloLock>(&json).unwrap(), lock);
	}

	#[test]
	fn rejects_every_changed_byte_of_the_sealed_keys() {
		let lock = lock();
		let sealed = STANDARD.decode(lock.seal("4d7f2a9c1e8b").unwrap()).unwrap();

		for index in 0..sealed.len() {
			let mut changed = sealed.clone();
			changed[index] ^= 1;
			assert!(
				lock.open(SIGNATURE, &STANDARD.encode(changed)).is_err(),
				"byte {index}"
			);
		}
	}

	#[test]
	fn rejects_a_swapped_public_key_and_damaged_input() {
		let lock = lock();
		let sealed = lock.seal("4d7f2a9c1e8b").unwrap();
		let other = HelloLock {
			public_key: self::lock().public_key,
			..lock.clone()
		};

		assert_eq!(other.open(SIGNATURE, &sealed), Err(LockError::Invalidated));
		assert_eq!(lock.open(SIGNATURE, "not base64"), Err(LockError::Damaged));
		assert_eq!(lock.open(SIGNATURE, "AAAA"), Err(LockError::Damaged));
	}
}
