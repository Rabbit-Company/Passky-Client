use std::io::ErrorKind;
use std::path::PathBuf;

use windows::Win32::Foundation::{HLOCAL, LocalFree};
use windows::Win32::Security::Cryptography::{
    CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
};
use windows::core::w;

use super::hello_lock::HelloLock;
use super::store::Secrets;

const VAULT_FILE: &str = "fingerprint-unlock.bin";
const LOCK_FILE: &str = "windows-hello.bin";

#[derive(Default)]
pub struct SystemKeyring;

fn path(name: &str) -> Result<PathBuf, String> {
    if let Some(directory) = crate::profile::directory() {
        return Ok(directory.join(name));
    }
    std::env::var_os("LOCALAPPDATA")
        .map(|base| {
            PathBuf::from(base)
                .join("com.rabbitcompany.passky")
                .join(name)
        })
        .ok_or_else(|| "no app data folder".to_string())
}

fn transform(data: &[u8], protect: bool) -> Result<Vec<u8>, String> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();

    unsafe {
        let result = if protect {
            CryptProtectData(
                &input,
                w!("Passky"),
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                None,
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        result.map_err(|error| error.to_string())?;

        let bytes = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(Some(HLOCAL(output.pbData as _)));
        Ok(bytes)
    }
}

fn read(name: &str) -> Result<Option<Vec<u8>>, String> {
    match std::fs::read(path(name)?) {
        Ok(bytes) => transform(&bytes, false).map(Some),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

fn write(name: &str, data: &[u8]) -> Result<(), String> {
    let path = path(name)?;
    let protected = transform(data, true)?;
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    }
    let temporary = path.with_extension("tmp");
    std::fs::write(&temporary, protected).map_err(|error| error.to_string())?;
    std::fs::rename(&temporary, &path).map_err(|error| error.to_string())
}

fn remove(name: &str) -> Result<(), String> {
    match std::fs::remove_file(path(name)?) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

impl Secrets for SystemKeyring {
    async fn read(&self) -> Result<Option<Vec<u8>>, String> {
        read(VAULT_FILE)
    }

    async fn write(&self, data: Vec<u8>) -> Result<(), String> {
        write(VAULT_FILE, &data)
    }

    async fn remove(&self) -> Result<(), String> {
        remove(VAULT_FILE)
    }
}

pub fn read_lock() -> Result<Option<HelloLock>, String> {
    Ok(read(LOCK_FILE)?.and_then(|bytes| serde_json::from_slice(&bytes).ok()))
}

pub fn write_lock(lock: &HelloLock) -> Result<(), String> {
    write(
        LOCK_FILE,
        &serde_json::to_vec(lock).map_err(|error| error.to_string())?,
    )
}

pub fn remove_lock() -> Result<(), String> {
    remove(LOCK_FILE)
}
