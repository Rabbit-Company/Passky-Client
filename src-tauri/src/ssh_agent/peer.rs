use std::os::unix::io::AsRawFd;
use std::os::unix::net::UnixStream;

pub struct Peer {
    pub uid: u32,
    pub pid: Option<i32>,
}

#[cfg(target_os = "linux")]
pub fn peer(stream: &UnixStream) -> Option<Peer> {
    let mut credentials = libc::ucred {
        pid: 0,
        uid: 0,
        gid: 0,
    };
    let mut length = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    let result = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            (&mut credentials as *mut libc::ucred).cast(),
            &mut length,
        )
    };
    if result != 0 {
        return None;
    }
    Some(Peer {
        uid: credentials.uid,
        pid: (credentials.pid > 0).then_some(credentials.pid),
    })
}

#[cfg(target_os = "macos")]
pub fn peer(stream: &UnixStream) -> Option<Peer> {
    let mut uid: libc::uid_t = 0;
    let mut gid: libc::gid_t = 0;
    if unsafe { libc::getpeereid(stream.as_raw_fd(), &mut uid, &mut gid) } != 0 {
        return None;
    }

    let mut pid: libc::pid_t = 0;
    let mut length = std::mem::size_of::<libc::pid_t>() as libc::socklen_t;
    let found = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            0,
            libc::LOCAL_PEERPID,
            (&mut pid as *mut libc::pid_t).cast(),
            &mut length,
        )
    } == 0;
    Some(Peer {
        uid,
        pid: (found && pid > 0).then_some(pid),
    })
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub fn peer(_stream: &UnixStream) -> Option<Peer> {
    None
}

pub fn current_uid() -> u32 {
    unsafe { libc::geteuid() }
}

#[cfg(target_os = "linux")]
fn command(pid: i32) -> Option<String> {
    let raw = std::fs::read(format!("/proc/{pid}/cmdline")).ok()?;
    let parts: Vec<String> = raw
        .split(|byte| *byte == 0)
        .filter(|part| !part.is_empty())
        .map(|part| String::from_utf8_lossy(part).into_owned())
        .collect();
    let program = parts.first()?.rsplit('/').next()?.to_string();
    Some(
        std::iter::once(program)
            .chain(parts.into_iter().skip(1))
            .collect::<Vec<_>>()
            .join(" "),
    )
}

#[cfg(target_os = "linux")]
fn parent(pid: i32) -> Option<i32> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    stat.rsplit_once(')')?
        .1
        .split_whitespace()
        .nth(1)?
        .parse()
        .ok()
}

fn shorten(text: String) -> String {
    if text.chars().count() <= 80 {
        return text;
    }
    format!("{}…", text.chars().take(79).collect::<String>())
}

#[cfg(target_os = "linux")]
pub fn describe(pid: i32) -> Option<String> {
    let own = command(pid)?;
    let caller = parent(pid)
        .filter(|parent| *parent > 1)
        .and_then(command)
        .filter(|text| {
            !text.starts_with("bash")
                && !text.starts_with("zsh")
                && !text.starts_with("fish")
                && !text.starts_with("sh ")
        });

    Some(match caller {
        Some(caller) => format!("{} (from {})", shorten(own), shorten(caller)),
        None => shorten(own),
    })
}

#[cfg(target_os = "macos")]
pub fn describe(pid: i32) -> Option<String> {
    let mut buffer = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    let length =
        unsafe { libc::proc_pidpath(pid, buffer.as_mut_ptr().cast(), buffer.len() as u32) };
    if length <= 0 {
        return None;
    }
    let path = String::from_utf8_lossy(&buffer[..length as usize]).into_owned();
    Some(path.rsplit('/').next()?.to_string())
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub fn describe(_pid: i32) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_who_is_on_the_other_end() {
        let (left, _right) = UnixStream::pair().unwrap();
        let found = peer(&left).unwrap();

        assert_eq!(found.uid, current_uid());
        assert_eq!(found.pid, Some(std::process::id() as i32));
        assert!(describe(std::process::id() as i32).is_some());
    }

    #[test]
    fn shortens_long_commands() {
        assert_eq!(shorten("ssh git@github.com".into()), "ssh git@github.com");
        assert_eq!(shorten("x".repeat(200)).chars().count(), 80);
    }
}
