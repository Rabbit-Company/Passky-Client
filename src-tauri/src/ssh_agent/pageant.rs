use std::sync::mpsc::channel;
use std::sync::{Arc, OnceLock};
use std::thread;

use windows::Win32::Foundation::{CloseHandle, HLOCAL, HWND, LPARAM, LRESULT, LocalFree, WPARAM};
use windows::Win32::Security::Authorization::{GetSecurityInfo, SE_KERNEL_OBJECT};
use windows::Win32::Security::{OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID};
use windows::Win32::System::DataExchange::COPYDATASTRUCT;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Memory::{
    FILE_MAP_ALL_ACCESS, FILE_MAP_READ, FILE_MAP_WRITE, MEMORY_BASIC_INFORMATION, MapViewOfFile,
    OpenFileMappingA, UnmapViewOfFile, VirtualQuery,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, FindWindowW, GetMessageW, MSG,
    RegisterClassW, WINDOW_EX_STYLE, WM_COPYDATA, WNDCLASSW, WS_OVERLAPPED,
};
use windows::core::{PCSTR, w};

use super::agent::Agent;
use super::windows_user::{self, User};
use super::{pageant_message, protocol};

const COPYDATA_ID: usize = 0x804e_50ba;

#[derive(Debug, PartialEq, Eq)]
pub enum StartError {
    InUse,
    Failed(String),
}

static SERVED: OnceLock<(Arc<Agent>, Arc<User>)> = OnceLock::new();

pub fn start(agent: Arc<Agent>, user: Arc<User>) -> Result<(), StartError> {
    if unsafe { FindWindowW(w!("Pageant"), w!("Pageant")) }.is_ok_and(|window| !window.is_invalid())
    {
        return Err(StartError::InUse);
    }
    SERVED.set((agent, user)).map_err(|_| StartError::InUse)?;

    let (ready, started) = channel();
    thread::spawn(move || unsafe {
        let instance = match GetModuleHandleW(None) {
            Ok(instance) => instance,
            Err(error) => return void(ready.send(Err(error.message()))),
        };
        let class = WNDCLASSW {
            lpfnWndProc: Some(window_procedure),
            hInstance: instance.into(),
            lpszClassName: w!("Pageant"),
            ..Default::default()
        };
        if RegisterClassW(&class) == 0 {
            return void(ready.send(Err("the Pageant window class is taken".into())));
        }
        if let Err(error) = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            w!("Pageant"),
            w!("Pageant"),
            WS_OVERLAPPED,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(instance.into()),
            None,
        ) {
            return void(ready.send(Err(error.message())));
        }
        let _ = ready.send(Ok(()));

        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).as_bool() {
            DispatchMessageW(&message);
        }
    });

    started
        .recv()
        .map_err(|_| StartError::Failed("the Pageant window did not start".into()))?
        .map_err(StartError::Failed)
}

fn void<T>(_: T) {}

unsafe extern "system" fn window_procedure(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if message == WM_COPYDATA {
        return LRESULT(answer(lparam) as isize);
    }
    unsafe { DefWindowProcW(window, message, wparam, lparam) }
}

fn mapping_name(data: &COPYDATASTRUCT) -> Option<Vec<u8>> {
    if data.dwData != COPYDATA_ID || data.lpData.is_null() || data.cbData == 0 || data.cbData > 256
    {
        return None;
    }
    let bytes =
        unsafe { std::slice::from_raw_parts(data.lpData as *const u8, data.cbData as usize) };
    pageant_message::mapping_name(bytes).map(<[u8]>::to_vec)
}

fn owned_by(mapping: windows::Win32::Foundation::HANDLE, user: &User) -> bool {
    let mut owner = PSID::default();
    let mut descriptor = PSECURITY_DESCRIPTOR::default();
    let found = unsafe {
        GetSecurityInfo(
            mapping,
            SE_KERNEL_OBJECT,
            OWNER_SECURITY_INFORMATION,
            Some(&mut owner),
            None,
            None,
            None,
            Some(&mut descriptor),
        )
    };
    let matches = found.is_ok()
        && windows_user::sid_bytes(owner)
            .is_some_and(|owner| owner == user.sid || owner == user.default_owner);
    if !descriptor.is_invalid() {
        unsafe { LocalFree(Some(HLOCAL(descriptor.0))) };
    }
    matches
}

fn answer(lparam: LPARAM) -> bool {
    let Some((agent, user)) = SERVED.get() else {
        return false;
    };
    let Some(name) = mapping_name(unsafe { &*(lparam.0 as *const COPYDATASTRUCT) }) else {
        return false;
    };

    let Ok(mapping) =
        (unsafe { OpenFileMappingA(FILE_MAP_ALL_ACCESS.0, false, PCSTR(name.as_ptr())) })
    else {
        return false;
    };
    let answered = owned_by(mapping, user) && exchange(agent, mapping);
    let _ = unsafe { CloseHandle(mapping) };
    answered
}

fn exchange(agent: &Agent, mapping: windows::Win32::Foundation::HANDLE) -> bool {
    let view = unsafe { MapViewOfFile(mapping, FILE_MAP_READ | FILE_MAP_WRITE, 0, 0, 0) };
    if view.Value.is_null() {
        return false;
    }

    let mut region = MEMORY_BASIC_INFORMATION::default();
    let size = unsafe {
        VirtualQuery(
            Some(view.Value),
            &mut region,
            std::mem::size_of::<MEMORY_BASIC_INFORMATION>(),
        )
    };
    let limit = if size == 0 {
        0
    } else {
        region.RegionSize.min(protocol::MAX_MESSAGE + 4)
    };
    let shared = unsafe { std::slice::from_raw_parts_mut(view.Value as *mut u8, limit) };

    let answered =
        pageant_message::answer_in_place(shared, |request| agent.handle(request, || None));

    let _ = unsafe { UnmapViewOfFile(view) };
    answered
}
