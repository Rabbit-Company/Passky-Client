use rsa::signature::{SignatureEncoding, Signer};
use serde::Deserialize;
use ssh_encoding::Encode;
use ssh_key::private::{KeypairData, RsaKeypair};
use ssh_key::{Algorithm, HashAlg, Mpint, PrivateKey, Signature};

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
    private: PrivateKey,
}

#[derive(Debug, PartialEq, Eq)]
pub enum SignError {
    Sha1Rsa,
    Failed,
}

pub fn load(input: &KeyInput) -> Option<AgentKey> {
    let mut private = PrivateKey::from_openssh(input.private_key.trim()).ok()?;
    if private.is_encrypted() {
        private = private.decrypt(input.passphrase.as_bytes()).ok()?;
    }

    let blob = private.public_key().to_bytes().ok()?;
    let fingerprint = private.fingerprint(HashAlg::Sha256).to_string();

    Some(AgentKey {
        name: input.name.clone(),
        blob,
        fingerprint,
        private,
    })
}

fn rsa_private(keypair: &RsaKeypair) -> Result<rsa::RsaPrivateKey, SignError> {
    let int = |value: &Mpint| {
        value
            .as_positive_bytes()
            .map(rsa::BigUint::from_bytes_be)
            .ok_or(SignError::Failed)
    };
    let primes = vec![int(&keypair.private.p)?, int(&keypair.private.q)?];
    rsa::RsaPrivateKey::from_components(
        int(&keypair.public.n)?,
        int(&keypair.public.e)?,
        int(&keypair.private.d)?,
        primes,
    )
    .map_err(|_| SignError::Failed)
}

fn sign_rsa<D>(keypair: &RsaKeypair, data: &[u8], hash: HashAlg) -> Result<Signature, SignError>
where
    D: rsa::sha2::Digest + rsa::pkcs8::AssociatedOid,
{
    let signer = rsa::pkcs1v15::SigningKey::<D>::new(rsa_private(keypair)?);
    let signature = signer.try_sign(data).map_err(|_| SignError::Failed)?;
    Signature::new(Algorithm::Rsa { hash: Some(hash) }, signature.to_vec())
        .map_err(|_| SignError::Failed)
}

pub fn sign(key: &AgentKey, data: &[u8], flags: u32) -> Result<Signature, SignError> {
    match key.private.key_data() {
        KeypairData::Rsa(keypair) if flags & RSA_SHA2_512 != 0 => {
            sign_rsa::<rsa::sha2::Sha512>(keypair, data, HashAlg::Sha512)
        }
        KeypairData::Rsa(keypair) if flags & RSA_SHA2_256 != 0 => {
            sign_rsa::<rsa::sha2::Sha256>(keypair, data, HashAlg::Sha256)
        }
        KeypairData::Rsa(_) => Err(SignError::Sha1Rsa),
        _ => key.private.try_sign(data).map_err(|_| SignError::Failed),
    }
}

pub fn encode(signature: &Signature) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    signature.encode(&mut out).ok()?;
    Some(out)
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use rsa::signature::Verifier;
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
            ("rsa", vec!["-t", "rsa", "-b", "2048"]),
        ] {
            let (private_key, public_key) = generated(&folder, name, &args, "");
            let key = load(&input(private_key, "")).unwrap();
            let public = ssh_key::PublicKey::from_openssh(&public_key).unwrap();

            assert_eq!(key.blob, public.to_bytes().unwrap(), "{name}");
            assert_eq!(
                key.fingerprint,
                public.fingerprint(HashAlg::Sha256).to_string(),
                "{name}"
            );

            let flags = if name == "rsa" { RSA_SHA2_512 } else { 0 };
            let signature = sign(&key, b"challenge", flags).unwrap();
            Verifier::verify(public.key_data(), b"challenge", &signature).unwrap();
            assert!(Verifier::verify(public.key_data(), b"other", &signature).is_err());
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

        let sha256 = sign(&key, b"data", RSA_SHA2_256).unwrap();
        assert_eq!(
            sha256.algorithm(),
            Algorithm::Rsa {
                hash: Some(HashAlg::Sha256)
            }
        );
        Verifier::verify(public.key_data(), b"data", &sha256).unwrap();

        let sha512 = sign(&key, b"data", RSA_SHA2_512).unwrap();
        assert_eq!(
            sha512.algorithm(),
            Algorithm::Rsa {
                hash: Some(HashAlg::Sha512)
            }
        );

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
        let encoded = encode(&sign(&key, b"x", 0).unwrap()).unwrap();

        assert_eq!(&encoded[..4], &11u32.to_be_bytes());
        assert_eq!(&encoded[4..15], b"ssh-ed25519");
        assert_eq!(
            Signature::try_from(encoded.as_slice()).unwrap().algorithm(),
            Algorithm::Ed25519
        );
        let _ = std::fs::remove_dir_all(folder);
    }
}
