use oo7::Keyring;
use tokio::sync::OnceCell;

use super::store::Secrets;

const LABEL: &str = "Passky fingerprint unlock";
fn attributes() -> Vec<(&'static str, String)> {
    let mut attributes = vec![("application", "com.rabbitcompany.passky".to_string())];
    match crate::profile::directory() {
        Some(directory) => {
            attributes.push(("purpose", "fingerprint-unlock-profile".into()));
            attributes.push(("profile", directory.to_string_lossy().into_owned()));
        }
        None => attributes.push(("purpose", "fingerprint-unlock".into())),
    }
    attributes
}

#[derive(Default)]
pub struct SystemKeyring {
    keyring: OnceCell<Keyring>,
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

impl SystemKeyring {
    async fn open(&self) -> Result<&Keyring, String> {
        self.keyring
            .get_or_try_init(|| async { Keyring::new().await.map_err(text) })
            .await
    }
}

impl Secrets for SystemKeyring {
    async fn read(&self) -> Result<Option<Vec<u8>>, String> {
        let keyring = self.open().await?;
        let items = keyring.search_items(&attributes()).await.map_err(text)?;
        let Some(item) = items.first() else {
            return Ok(None);
        };

        item.unlock().await.map_err(text)?;
        Ok(Some(item.secret().await.map_err(text)?.as_bytes().to_vec()))
    }

    async fn write(&self, data: Vec<u8>) -> Result<(), String> {
        let keyring = self.open().await?;
        keyring.unlock().await.map_err(text)?;
        keyring
            .create_item(LABEL, &attributes(), data, true)
            .await
            .map_err(text)
    }

    async fn remove(&self) -> Result<(), String> {
        self.open().await?.delete(&attributes()).await.map_err(text)
    }
}
