use std::fs::File;
use std::io::Write;
use std::os::windows::io::{FromRawHandle, RawHandle};
use std::sync::Arc;
use std::thread;

use windows::Win32::Foundation::{
    ERROR_ACCESS_DENIED, ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED, HANDLE,
};
use windows::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
use windows::Win32::Storage::FileSystem::{
    FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAGS_AND_ATTRIBUTES, PIPE_ACCESS_DUPLEX,
};
use windows::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, GetNamedPipeClientProcessId, PIPE_READMODE_BYTE,
    PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
};
use windows::Win32::System::Services::{
    CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceStatus, SC_MANAGER_CONNECT,
    SERVICE_QUERY_STATUS, SERVICE_RUNNING, SERVICE_STATUS,
};
use windows::core::{HSTRING, w};

use super::agent::Agent;
use super::protocol;
use super::windows_user::{self, User};

pub const PIPE_NAME: &str = r"\\.\pipe\openssh-ssh-agent";
const BUFFER: u32 = 64 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub enum StartError {
    WindowsService,
    InUse,
    Failed(String),
}

pub struct Listener {
    first: usize,
    descriptor: usize,
}

fn create(descriptor: usize, first: bool) -> windows::core::Result<HANDLE> {
    let attributes = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor as *mut _,
        bInheritHandle: false.into(),
    };
    let flags = if first {
        PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE
    } else {
        PIPE_ACCESS_DUPLEX | FILE_FLAGS_AND_ATTRIBUTES(0)
    };
    let pipe = unsafe {
        CreateNamedPipeW(
            &HSTRING::from(PIPE_NAME),
            flags,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            PIPE_UNLIMITED_INSTANCES,
            BUFFER,
            BUFFER,
            0,
            Some(&attributes),
        )
    };
    if pipe.is_invalid() {
        Err(windows::core::Error::from_thread())
    } else {
        Ok(pipe)
    }
}

pub fn windows_service_running() -> bool {
    unsafe {
        let Ok(manager) = OpenSCManagerW(None, None, SC_MANAGER_CONNECT) else {
            return false;
        };
        let running = match OpenServiceW(manager, w!("ssh-agent"), SERVICE_QUERY_STATUS) {
            Ok(service) => {
                let mut status = SERVICE_STATUS::default();
                let running = QueryServiceStatus(service, &mut status).is_ok()
                    && status.dwCurrentState == SERVICE_RUNNING;
                let _ = CloseServiceHandle(service);
                running
            }
            Err(_) => false,
        };
        let _ = CloseServiceHandle(manager);
        running
    }
}

pub fn bind(user: &User) -> Result<Listener, StartError> {
    let mut descriptor = PSECURITY_DESCRIPTOR::default();
    let rules = HSTRING::from(format!("D:P(A;;GA;;;{})", user.sid_text));
    unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            &rules,
            SDDL_REVISION_1,
            &mut descriptor,
            None,
        )
    }
    .map_err(|error| StartError::Failed(error.message()))?;
    let descriptor = descriptor.0 as usize;

    match create(descriptor, true) {
        Ok(first) => Ok(Listener {
            first: first.0 as usize,
            descriptor,
        }),
        Err(error)
            if error.code() == ERROR_ACCESS_DENIED.to_hresult()
                || error.code() == ERROR_PIPE_BUSY.to_hresult() =>
        {
            Err(if windows_service_running() {
                StartError::WindowsService
            } else {
                StartError::InUse
            })
        }
        Err(error) => Err(StartError::Failed(error.message())),
    }
}

pub fn serve(agent: Arc<Agent>, listener: Listener, user: Arc<User>) {
    thread::spawn(move || {
        let mut pipe = HANDLE(listener.first as *mut _);
        loop {
            let connected = unsafe { ConnectNamedPipe(pipe, None) };
            if connected.is_ok()
                || connected
                    .as_ref()
                    .is_err_and(|error| error.code() == ERROR_PIPE_CONNECTED.to_hresult())
            {
                let agent = agent.clone();
                let user = user.clone();
                let raw = pipe.0 as usize;
                thread::spawn(move || connection(&agent, HANDLE(raw as *mut _), &user));
            } else {
                drop(unsafe { File::from_raw_handle(pipe.0 as RawHandle) });
            }

            match create(listener.descriptor, false) {
                Ok(next) => pipe = next,
                Err(_) => return,
            }
        }
    });
}

fn connection(agent: &Agent, pipe: HANDLE, user: &User) {
    let mut pid = 0;
    let pid = unsafe { GetNamedPipeClientProcessId(pipe, &mut pid) }
        .ok()
        .map(|_| pid);
    let mut stream = unsafe { File::from_raw_handle(pipe.0 as RawHandle) };

    if pid
        .and_then(windows_user::process_user)
        .is_some_and(|caller| caller != user.sid)
    {
        return;
    }

    while let Ok(Some(message)) = protocol::read_frame(&mut stream) {
        let answer = agent.handle(&message, || pid.and_then(windows_user::program));
        if stream.write_all(&protocol::frame(&answer)).is_err() {
            break;
        }
    }
}
