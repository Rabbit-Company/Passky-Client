use futures_util::StreamExt;
use tokio::sync::Notify;
use zbus::Connection;

use super::scan::{self, Progress, Reading, ScanError, Sensor};

#[zbus::proxy(
    interface = "net.reactivated.Fprint.Manager",
    default_service = "net.reactivated.Fprint",
    default_path = "/net/reactivated/Fprint/Manager"
)]
trait Manager {
    fn get_default_device(&self) -> zbus::Result<zbus::zvariant::OwnedObjectPath>;
}

#[zbus::proxy(
    interface = "net.reactivated.Fprint.Device",
    default_service = "net.reactivated.Fprint"
)]
trait Device {
    fn list_enrolled_fingers(&self, username: &str) -> zbus::Result<Vec<String>>;
    fn claim(&self, username: &str) -> zbus::Result<()>;
    fn release(&self) -> zbus::Result<()>;
    fn verify_start(&self, finger_name: &str) -> zbus::Result<()>;
    fn verify_stop(&self) -> zbus::Result<()>;

    #[zbus(signal)]
    fn verify_status(&self, result: String, done: bool) -> zbus::Result<()>;
}

fn fprintd_error(error: &zbus::Error) -> Option<&str> {
    match error {
        zbus::Error::MethodError(name, _, _) => {
            name.as_str().strip_prefix("net.reactivated.Fprint.Error.")
        }
        _ => None,
    }
}

async fn device() -> Result<DeviceProxy<'static>, ScanError> {
    let connection = Connection::system()
        .await
        .map_err(|_| ScanError::Unavailable)?;
    let manager = ManagerProxy::new(&connection)
        .await
        .map_err(|_| ScanError::Unavailable)?;
    let path = manager
        .get_default_device()
        .await
        .map_err(|_| ScanError::Unavailable)?;
    DeviceProxy::builder(&connection)
        .path(path)
        .map_err(|_| ScanError::Unavailable)?
        .build()
        .await
        .map_err(|_| ScanError::Unavailable)
}

pub async fn enrolled() -> Result<bool, ScanError> {
    match device().await?.list_enrolled_fingers("").await {
        Ok(fingers) => Ok(!fingers.is_empty()),
        Err(error) if fprintd_error(&error) == Some("NoEnrolledPrints") => Ok(false),
        Err(_) => Err(ScanError::Unavailable),
    }
}

struct Fprintd {
    device: DeviceProxy<'static>,
    statuses: VerifyStatusStream,
    running: bool,
}

impl Sensor for Fprintd {
    async fn start(&mut self) -> Result<(), ScanError> {
        self.device
            .verify_start("any")
            .await
            .map_err(|error| match fprintd_error(&error) {
                Some("NoEnrolledPrints") => ScanError::NoFingerprints,
                _ => ScanError::Failed,
            })?;
        self.running = true;
        Ok(())
    }

    async fn next(&mut self) -> Option<Reading> {
        let signal = self.statuses.next().await?;
        let arguments = signal.args().ok()?;
        Some(scan::reading(arguments.result()))
    }

    async fn stop(&mut self) {
        if std::mem::take(&mut self.running) {
            let _ = self.device.verify_stop().await;
        }
    }
}

pub async fn verify(progress: impl Fn(Progress), cancel: &Notify) -> Result<(), ScanError> {
    let device = device().await?;
    let statuses = device
        .receive_verify_status()
        .await
        .map_err(|_| ScanError::Failed)?;
    device
        .claim("")
        .await
        .map_err(|error| match fprintd_error(&error) {
            Some("AlreadyInUse") => ScanError::Busy,
            Some("PermissionDenied") => ScanError::Unavailable,
            _ => ScanError::Failed,
        })?;

    let mut sensor = Fprintd {
        device,
        statuses,
        running: false,
    };
    let outcome = scan::verify(&mut sensor, progress, cancel, scan::TIMEOUT).await;
    let _ = sensor.device.release().await;
    outcome
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    #[ignore = "talks to the fprintd of this computer"]
    async fn reads_the_enrolled_fingers_of_this_computer() {
        println!("enrolled: {:?}", super::enrolled().await);
    }
}
