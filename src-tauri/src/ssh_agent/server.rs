use std::fs;
use std::io::Write;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread;

use super::agent::Agent;
use super::peer;
use super::protocol;

pub const APP_ID: &str = "com.rabbitcompany.passky";

pub fn socket_path() -> Option<PathBuf> {
    if let Some(directory) = crate::profile::directory() {
        return Some(directory.join("ssh-agent.sock"));
    }

    let id = std::env::var("FLATPAK_ID")
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| APP_ID.to_string());

    if cfg!(target_os = "macos") {
        return std::env::var_os("HOME").map(|home| {
            PathBuf::from(home)
                .join("Library/Application Support")
                .join(&id)
                .join("ssh-agent.sock")
        });
    }

    match std::env::var_os("XDG_RUNTIME_DIR").filter(|value| !value.is_empty()) {
        Some(runtime) => Some(
            PathBuf::from(runtime)
                .join("app")
                .join(&id)
                .join("ssh-agent.sock"),
        ),
        None => Some(
            std::env::temp_dir()
                .join(format!("passky-{}", peer::current_uid()))
                .join("ssh-agent.sock"),
        ),
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum StartError {
    InUse,
    Failed(String),
}

pub fn bind(path: &Path) -> Result<UnixListener, StartError> {
    let folder = path
        .parent()
        .ok_or_else(|| StartError::Failed("socket has no folder".into()))?;
    fs::create_dir_all(folder).map_err(|error| StartError::Failed(error.to_string()))?;
    let details =
        fs::symlink_metadata(folder).map_err(|error| StartError::Failed(error.to_string()))?;
    if details.file_type().is_symlink() || !details.is_dir() || details.uid() != peer::current_uid()
    {
        return Err(StartError::Failed(
            "the socket folder belongs to someone else".into(),
        ));
    }
    fs::set_permissions(folder, fs::Permissions::from_mode(0o700))
        .map_err(|error| StartError::Failed(error.to_string()))?;

    if path.exists() {
        if UnixStream::connect(path).is_ok() {
            return Err(StartError::InUse);
        }
        fs::remove_file(path).map_err(|error| StartError::Failed(error.to_string()))?;
    }

    let listener =
        UnixListener::bind(path).map_err(|error| StartError::Failed(error.to_string()))?;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
        .map_err(|error| StartError::Failed(error.to_string()))?;
    Ok(listener)
}

pub fn serve(agent: Arc<Agent>, listener: UnixListener) {
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let agent = agent.clone();
            thread::spawn(move || connection(&agent, stream));
        }
    });
}

fn connection(agent: &Agent, mut stream: UnixStream) {
    let caller = peer::peer(&stream);
    if caller
        .as_ref()
        .is_none_or(|caller| caller.uid != peer::current_uid())
    {
        return;
    }
    let pid = caller.and_then(|caller| caller.pid);

    while let Ok(Some(message)) = protocol::read_frame(&mut stream) {
        let answer = agent.handle(&message, || pid.and_then(peer::describe));
        if stream.write_all(&protocol::frame(&answer)).is_err() {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::agent::Decision;
    use super::super::keys::KeyInput;
    use super::super::keys::tests::{generated, keygen_available, temp_folder};
    use super::*;
    use std::process::Command;

    fn running(folder: &Path, allow: bool) -> Option<(PathBuf, String)> {
        if !keygen_available() || Command::new("ssh-add").arg("-h").output().is_err() {
            return None;
        }

        let (private_key, public_key) = generated(folder, "id_ed25519", &["-t", "ed25519"], "");
        fs::remove_file(folder.join("id_ed25519")).unwrap();

        let agent = Arc::new(Agent::new());
        agent.set_keys(&[KeyInput {
            id: 1,
            name: "Passky test key".into(),
            private_key,
            passphrase: String::new(),
        }]);
        let responder = Arc::downgrade(&agent);
        agent.set_asker(Box::new(move |prompt| {
            let agent = responder.clone();
            thread::spawn(move || {
                if let Some(agent) = agent.upgrade() {
                    agent.answer(
                        prompt.id,
                        Decision {
                            allow,
                            remember: false,
                        },
                    );
                }
            });
            true
        }));

        let path = folder.join("agent.sock");
        serve(agent, bind(&path).unwrap());
        Some((path, public_key))
    }

    #[test]
    fn refuses_a_socket_folder_that_is_a_link() {
        let folder = temp_folder("server-link");
        let real = folder.join("real");
        fs::create_dir_all(&real).unwrap();
        let linked = folder.join("linked");
        std::os::unix::fs::symlink(&real, &linked).unwrap();

        assert!(matches!(
            bind(&linked.join("agent.sock")),
            Err(StartError::Failed(_))
        ));
        assert!(!real.join("agent.sock").exists());
        assert!(bind(&real.join("agent.sock")).is_ok());
    }

    #[test]
    fn openssh_lists_and_uses_the_keys() {
        let folder = temp_folder("server");
        let Some((socket, public_key)) = running(&folder, true) else {
            return;
        };

        let listed = Command::new("ssh-add")
            .arg("-L")
            .env("SSH_AUTH_SOCK", &socket)
            .output()
            .unwrap();
        assert!(listed.status.success());
        let listed = String::from_utf8(listed.stdout).unwrap();
        assert_eq!(
            listed.split_whitespace().take(2).collect::<Vec<_>>(),
            public_key.split_whitespace().take(2).collect::<Vec<_>>()
        );
        assert!(listed.trim_end().ends_with("Passky test key"));

        let message = folder.join("message");
        fs::write(&message, "hello from passky").unwrap();
        let signed = Command::new("ssh-keygen")
            .args(["-Y", "sign", "-n", "file", "-f"])
            .arg(folder.join("id_ed25519.pub"))
            .arg(&message)
            .env("SSH_AUTH_SOCK", &socket)
            .output()
            .unwrap();
        assert!(
            signed.status.success(),
            "{}",
            String::from_utf8_lossy(&signed.stderr)
        );

        fs::write(
            folder.join("allowed"),
            format!("tester {}", public_key.trim()),
        )
        .unwrap();
        let verified = Command::new("ssh-keygen")
            .args(["-Y", "verify", "-n", "file", "-I", "tester", "-f"])
            .arg(folder.join("allowed"))
            .arg("-s")
            .arg(folder.join("message.sig"))
            .stdin(fs::File::open(&message).unwrap())
            .output()
            .unwrap();
        assert!(
            verified.status.success(),
            "{}",
            String::from_utf8_lossy(&verified.stderr)
        );

        let _ = fs::remove_dir_all(folder);
    }

    #[test]
    fn openssh_gets_nothing_when_the_request_is_denied() {
        let folder = temp_folder("server-denied");
        let Some((socket, _)) = running(&folder, false) else {
            return;
        };

        let message = folder.join("message");
        fs::write(&message, "hello").unwrap();
        let signed = Command::new("ssh-keygen")
            .args(["-Y", "sign", "-n", "file", "-f"])
            .arg(folder.join("id_ed25519.pub"))
            .arg(&message)
            .env("SSH_AUTH_SOCK", &socket)
            .output()
            .unwrap();
        assert!(!signed.status.success());
        assert!(!folder.join("message.sig").exists());

        let _ = fs::remove_dir_all(folder);
    }

    fn rebound_after_children_exit(path: &Path) -> bool {
        (0..50).any(|_| {
            bind(path).is_ok() || {
                thread::sleep(std::time::Duration::from_millis(20));
                false
            }
        })
    }

    #[test]
    fn keeps_its_socket_private_and_detects_another_instance() {
        let folder = temp_folder("socket");
        let path = folder.join("nested").join("agent.sock");
        let listener = bind(&path).unwrap();

        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            fs::metadata(path.parent().unwrap())
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o700
        );
        assert_eq!(bind(&path).unwrap_err(), StartError::InUse);

        drop(listener);
        assert!(rebound_after_children_exit(&path));
        let _ = fs::remove_dir_all(folder);
    }

    #[test]
    fn uses_the_flatpak_visible_runtime_folder() {
        if cfg!(target_os = "macos") {
            return;
        }
        let path = socket_path().unwrap();
        if std::env::var_os("XDG_RUNTIME_DIR").is_some() {
            assert!(path.to_string_lossy().contains("/app/"));
        }
        assert!(path.ends_with("ssh-agent.sock"));
        assert!(path.as_os_str().len() < 104);
    }
}
