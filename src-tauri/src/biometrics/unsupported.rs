use tokio::sync::Notify;

use super::scan::{Progress, ScanError};
use super::store::Secrets;

pub async fn enrolled() -> Result<bool, ScanError> {
    Err(ScanError::Unavailable)
}

pub async fn verify(_progress: impl Fn(Progress), _cancel: &Notify) -> Result<(), ScanError> {
    Err(ScanError::Unavailable)
}

#[derive(Default)]
pub struct SystemKeyring;

impl Secrets for SystemKeyring {
    async fn read(&self) -> Result<Option<Vec<u8>>, String> {
        Ok(None)
    }

    async fn write(&self, _data: Vec<u8>) -> Result<(), String> {
        Err("unavailable".into())
    }

    async fn remove(&self) -> Result<(), String> {
        Ok(())
    }
}
