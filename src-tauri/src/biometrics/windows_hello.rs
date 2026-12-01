use std::time::Duration;

use tokio::sync::Notify;
use windows::Security::Credentials::UI::{UserConsentVerifier, UserConsentVerifierAvailability};
use windows::Security::Credentials::{
    KeyCredential, KeyCredentialCreationOption, KeyCredentialManager, KeyCredentialStatus,
};
use windows::Security::Cryptography::CryptographicBuffer;
use windows::Win32::UI::WindowsAndMessaging::{FindWindowW, SetForegroundWindow};
use windows::core::{Array, HSTRING, w};

use super::scan::{ATTEMPTS, Progress, ScanError, TIMEOUT};

const CREDENTIAL_NAME: &str = "Passky";

pub async fn enrolled() -> Result<bool, ScanError> {
    let availability =
        tokio::task::spawn_blocking(|| UserConsentVerifier::CheckAvailabilityAsync()?.join())
            .await
            .map_err(|_| ScanError::Failed)?
            .map_err(|_| ScanError::Unavailable)?;

    match availability {
        UserConsentVerifierAvailability::Available
        | UserConsentVerifierAvailability::DeviceBusy => Ok(true),
        UserConsentVerifierAvailability::NotConfiguredForUser => Ok(false),
        _ => Err(ScanError::Unavailable),
    }
}

pub enum Signed {
    Signature(Vec<u8>),
    KeyMissing,
}

fn status(status: KeyCredentialStatus) -> ScanError {
    match status {
        KeyCredentialStatus::UserCanceled | KeyCredentialStatus::UserPrefersPassword => {
            ScanError::Cancelled
        }
        KeyCredentialStatus::SecurityDeviceLocked => ScanError::NoMatch,
        _ => ScanError::Failed,
    }
}

fn credential(create: bool) -> Result<Option<KeyCredential>, ScanError> {
    let name = HSTRING::from(CREDENTIAL_NAME);
    let opened = KeyCredentialManager::OpenAsync(&name)
        .and_then(|operation| operation.join())
        .map_err(|_| ScanError::Failed)?;

    match opened.Status().map_err(|_| ScanError::Failed)? {
        KeyCredentialStatus::Success => {
            opened.Credential().map(Some).map_err(|_| ScanError::Failed)
        }
        KeyCredentialStatus::NotFound if !create => Ok(None),
        KeyCredentialStatus::NotFound => {
            focus_prompt();
            let created = KeyCredentialManager::RequestCreateAsync(
                &name,
                KeyCredentialCreationOption::FailIfExists,
            )
            .and_then(|operation| operation.join())
            .map_err(|_| ScanError::Failed)?;
            match created.Status().map_err(|_| ScanError::Failed)? {
                KeyCredentialStatus::Success => created
                    .Credential()
                    .map(Some)
                    .map_err(|_| ScanError::Failed),
                other => Err(status(other)),
            }
        }
        other => Err(status(other)),
    }
}

fn sign_with(credential: &KeyCredential, challenge: &[u8]) -> Result<Vec<u8>, ScanError> {
    let data =
        CryptographicBuffer::CreateFromByteArray(challenge).map_err(|_| ScanError::Failed)?;
    focus_prompt();
    let signed = credential
        .RequestSignAsync(&data)
        .and_then(|operation| operation.join())
        .map_err(|_| ScanError::Failed)?;

    match signed.Status().map_err(|_| ScanError::Failed)? {
        KeyCredentialStatus::Success => {
            let mut signature = Array::<u8>::new();
            CryptographicBuffer::CopyToByteArray(
                &signed.Result().map_err(|_| ScanError::Failed)?,
                &mut signature,
            )
            .map_err(|_| ScanError::Failed)?;
            let bytes = signature.to_vec();
            signature.fill(0);
            Ok(bytes)
        }
        other => Err(status(other)),
    }
}

pub async fn sign(
    challenge: [u8; 32],
    create: bool,
    progress: impl Fn(Progress),
    cancel: &Notify,
) -> Result<Signed, ScanError> {
    if !enrolled().await? {
        return Err(ScanError::NoFingerprints);
    }
    progress(Progress {
        kind: "touch",
        attempts_left: ATTEMPTS,
    });

    let request = tokio::task::spawn_blocking(move || match credential(create)? {
        Some(credential) => sign_with(&credential, &challenge).map(Signed::Signature),
        None => Ok(Signed::KeyMissing),
    });

    tokio::select! {
        result = request => result.map_err(|_| ScanError::Failed)?,
        _ = cancel.notified() => Err(ScanError::Cancelled),
        _ = tokio::time::sleep(TIMEOUT * 2) => Err(ScanError::TimedOut),
    }
}

fn focus_prompt() {
    std::thread::spawn(|| {
        for _ in 0..50 {
            std::thread::sleep(Duration::from_millis(100));
            if let Ok(window) = unsafe { FindWindowW(w!("Credential Dialog Xaml Host"), None) } {
                let _ = unsafe { SetForegroundWindow(window) };
                return;
            }
        }
    });
}
