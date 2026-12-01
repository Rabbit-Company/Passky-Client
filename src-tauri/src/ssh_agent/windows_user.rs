use windows::Win32::Foundation::{CloseHandle, HANDLE, HLOCAL, LocalFree};
use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows::Win32::Security::{
    GetLengthSid, GetTokenInformation, PSID, TOKEN_OWNER, TOKEN_QUERY, TOKEN_USER, TokenOwner,
    TokenUser,
};
use windows::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_NAME_WIN32,
    PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows::core::PWSTR;

pub struct User {
    pub sid: Vec<u8>,
    pub default_owner: Vec<u8>,
    pub sid_text: String,
}

pub fn sid_bytes(sid: PSID) -> Option<Vec<u8>> {
    if sid.is_invalid() {
        return None;
    }
    let length = unsafe { GetLengthSid(sid) } as usize;
    Some(unsafe { std::slice::from_raw_parts(sid.0 as *const u8, length) }.to_vec())
}

fn token_information(
    token: HANDLE,
    class: windows::Win32::Security::TOKEN_INFORMATION_CLASS,
) -> Option<Vec<u64>> {
    let mut length = 0;
    let _ = unsafe { GetTokenInformation(token, class, None, 0, &mut length) };
    if length == 0 {
        return None;
    }
    let mut buffer = vec![0u64; (length as usize).div_ceil(8)];
    unsafe {
        GetTokenInformation(
            token,
            class,
            Some(buffer.as_mut_ptr().cast()),
            length,
            &mut length,
        )
    }
    .ok()?;
    Some(buffer)
}

pub fn token_user(token: HANDLE) -> Option<Vec<u8>> {
    let buffer = token_information(token, TokenUser)?;
    sid_bytes(unsafe { &*(buffer.as_ptr() as *const TOKEN_USER) }.User.Sid)
}

fn token_owner(token: HANDLE) -> Option<Vec<u8>> {
    let buffer = token_information(token, TokenOwner)?;
    sid_bytes(unsafe { &*(buffer.as_ptr() as *const TOKEN_OWNER) }.Owner)
}

fn sid_text(sid: &[u8]) -> Option<String> {
    let mut text = PWSTR::null();
    unsafe { ConvertSidToStringSidW(PSID(sid.as_ptr() as *mut _), &mut text) }.ok()?;
    let value = unsafe { text.to_string() }.ok();
    unsafe { LocalFree(Some(HLOCAL(text.0.cast()))) };
    value
}

pub fn current() -> Option<User> {
    let mut token = HANDLE::default();
    unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) }.ok()?;
    let sid = token_user(token);
    let default_owner = token_owner(token);
    let _ = unsafe { CloseHandle(token) };

    let sid = sid?;
    let sid_text = sid_text(&sid)?;
    Some(User {
        default_owner: default_owner.unwrap_or_else(|| sid.clone()),
        sid,
        sid_text,
    })
}

pub fn process_user(pid: u32) -> Option<Vec<u8>> {
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let mut token = HANDLE::default();
    let opened = unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) };
    let _ = unsafe { CloseHandle(process) };
    opened.ok()?;
    let sid = token_user(token);
    let _ = unsafe { CloseHandle(token) };
    sid
}

pub fn program(pid: u32) -> Option<String> {
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let mut buffer = vec![0u16; 1024];
    let mut length = buffer.len() as u32;
    let found = unsafe {
        QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(buffer.as_mut_ptr()),
            &mut length,
        )
    };
    let _ = unsafe { CloseHandle(process) };
    found.ok()?;
    let path = String::from_utf16_lossy(&buffer[..length as usize]);
    path.rsplit('\\').next().map(str::to_string)
}
