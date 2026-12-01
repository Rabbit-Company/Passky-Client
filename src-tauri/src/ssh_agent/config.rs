use std::fs;
use std::io;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

pub const BEGIN: &str = "# >>> Passky SSH agent >>>";
pub const END: &str = "# <<< Passky SSH agent <<<";
pub const BACKUP: &str = "config.passky-backup";

pub fn block(socket: &Path) -> Option<String> {
    let path = socket.to_str()?;
    if path.contains(['"', '\n', '\r']) {
        return None;
    }
    Some(format!(
        "{BEGIN}\nHost *\n\tIdentityAgent \"{path}\"\n{END}\n"
    ))
}

pub fn has_block(config: &str) -> bool {
    config.lines().any(|line| line.trim() == BEGIN)
}

pub fn without_block(config: &str) -> String {
    let mut out = Vec::new();
    let mut inside = false;
    let mut skip_blank = false;

    for line in config.split_inclusive('\n') {
        let trimmed = line.trim();
        if trimmed == BEGIN {
            inside = true;
            continue;
        }
        if inside {
            if trimmed == END {
                inside = false;
                skip_blank = true;
            }
            continue;
        }
        if skip_blank && trimmed.is_empty() {
            skip_blank = false;
            continue;
        }
        skip_blank = false;
        out.push(line);
    }

    out.concat()
}

pub fn with_block(config: &str, socket: &Path) -> Option<String> {
    let rest = without_block(config);
    let block = block(socket)?;
    Some(if rest.trim().is_empty() {
        block
    } else {
        format!("{block}\n{rest}")
    })
}

fn ssh_folder(home: &Path) -> PathBuf {
    home.join(".ssh")
}

fn write_private(path: &Path, content: &str) -> io::Result<()> {
    let temporary = path.with_extension("passky-tmp");
    {
        use std::io::Write;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&temporary)?;
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
    }
    fs::rename(&temporary, path)
}

pub fn installed(home: &Path) -> bool {
    fs::read_to_string(ssh_folder(home).join("config"))
        .map(|config| has_block(&config))
        .unwrap_or(false)
}

pub fn install(home: &Path, socket: &Path) -> io::Result<()> {
    let folder = ssh_folder(home);
    if !folder.exists() {
        fs::create_dir_all(&folder)?;
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o700))?;
    }

    let path = folder.join("config");
    let current = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(error),
    };

    let backup = folder.join(BACKUP);
    if !current.is_empty() && !has_block(&current) && !backup.exists() {
        write_private(&backup, &current)?;
    }

    let updated = with_block(&current, socket).ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "socket path can not be used in ssh_config",
        )
    })?;
    write_private(&path, &updated)
}

pub fn uninstall(home: &Path) -> io::Result<()> {
    let path = ssh_folder(home).join("config");
    let current = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };

    if has_block(&current) {
        write_private(&path, &without_block(&current))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOCKET: &str = "/run/user/1000/app/com.rabbitcompany.passky/ssh-agent.sock";

    #[test]
    fn adds_a_block_in_front_and_keeps_the_rest() {
        let original = "Host github.com\n\tUser git\n";
        let updated = with_block(original, Path::new(SOCKET)).unwrap();

        assert!(updated.starts_with(&format!(
            "{BEGIN}\nHost *\n\tIdentityAgent \"{SOCKET}\"\n{END}\n\n"
        )));
        assert!(updated.ends_with(original));
        assert_eq!(without_block(&updated), original);
    }

    #[test]
    fn adding_twice_keeps_one_block() {
        let once = with_block("Host x\n", Path::new(SOCKET)).unwrap();
        let twice = with_block(&once, Path::new("/other/agent.sock")).unwrap();

        assert_eq!(twice.matches(BEGIN).count(), 1);
        assert!(twice.contains("/other/agent.sock"));
        assert!(!twice.contains(SOCKET));
    }

    #[test]
    fn works_with_an_empty_file_and_removes_cleanly() {
        let updated = with_block("", Path::new(SOCKET)).unwrap();
        assert_eq!(updated, block(Path::new(SOCKET)).unwrap());
        assert_eq!(without_block(&updated), "");
        assert_eq!(without_block("Host a\n"), "Host a\n");
    }

    #[test]
    fn refuses_paths_that_would_break_the_file() {
        assert!(block(Path::new("/tmp/a\"b")).is_none());
        assert!(block(Path::new("/tmp/a\nHost evil")).is_none());
        assert!(block(Path::new("/home/me/Library/Application Support/x.sock")).is_some());
    }

    #[test]
    fn installs_with_a_backup_and_private_permissions() {
        let home = std::env::temp_dir().join(format!("passky-config-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        fs::create_dir_all(home.join(".ssh")).unwrap();
        fs::write(home.join(".ssh/config"), "Host github.com\n\tUser git\n").unwrap();

        install(&home, Path::new(SOCKET)).unwrap();
        install(&home, Path::new(SOCKET)).unwrap();
        assert!(installed(&home));

        let config = fs::read_to_string(home.join(".ssh/config")).unwrap();
        assert_eq!(config.matches(BEGIN).count(), 1);
        assert_eq!(
            fs::read_to_string(home.join(".ssh").join(BACKUP)).unwrap(),
            "Host github.com\n\tUser git\n"
        );
        assert_eq!(
            fs::metadata(home.join(".ssh/config"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );

        uninstall(&home).unwrap();
        assert!(!installed(&home));
        assert_eq!(
            fs::read_to_string(home.join(".ssh/config")).unwrap(),
            "Host github.com\n\tUser git\n"
        );
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn creates_the_ssh_folder_when_missing() {
        let home = std::env::temp_dir().join(format!("passky-config-new-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        fs::create_dir_all(&home).unwrap();

        install(&home, Path::new(SOCKET)).unwrap();
        assert_eq!(
            fs::metadata(home.join(".ssh"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o700
        );
        assert!(!home.join(".ssh").join(BACKUP).exists());
        let _ = fs::remove_dir_all(home);
    }
}
