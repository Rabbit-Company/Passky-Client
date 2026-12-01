#[cfg(desktop)]
mod agent;
#[cfg(all(desktop, unix))]
mod config;
#[cfg(desktop)]
mod keys;
#[cfg(all(desktop, windows))]
mod pageant;
#[cfg(any(all(desktop, windows), test))]
mod pageant_message;
#[cfg(all(desktop, unix))]
mod peer;
#[cfg(desktop)]
mod protocol;
#[cfg(all(desktop, unix))]
mod server;
#[cfg(all(desktop, windows))]
mod windows_pipe;
#[cfg(all(desktop, windows))]
mod windows_user;

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub available: bool,
    pub running: bool,
    pub socket: Option<String>,
    pub configured: bool,
    pub needs_config: bool,
    pub pageant: Option<&'static str>,
    pub sandboxed: bool,
    pub keys: usize,
    pub error: Option<String>,
    pub config_line: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptEvent {
    pub id: u64,
    pub key: String,
    pub fingerprint: String,
    pub program: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(desktop), allow(dead_code))]
pub struct AgentKeyInput {
    pub id: i64,
    pub name: String,
    pub private_key: String,
    pub passphrase: String,
}

#[cfg(all(desktop, unix))]
mod running {
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex};

    use tauri::{AppHandle, Manager, ipc::Channel};

    use super::agent::{Agent, Decision};
    use super::keys::KeyInput;
    use super::server::{self, StartError};
    use super::{AgentKeyInput, PromptEvent, Status, config};

    pub struct SshAgent {
        agent: Arc<Agent>,
        socket: Option<PathBuf>,
        running: bool,
        error: Option<String>,
        prompts: Arc<Mutex<Option<Channel<PromptEvent>>>>,
    }

    fn home() -> Option<PathBuf> {
        std::env::var_os("HOME").map(PathBuf::from)
    }

    impl SshAgent {
        pub fn start(app: &AppHandle) -> Self {
            let agent = Arc::new(Agent::new());
            let prompts: Arc<Mutex<Option<Channel<PromptEvent>>>> = Arc::new(Mutex::new(None));

            let target = prompts.clone();
            let handle = app.clone();
            agent.set_asker(Box::new(move |prompt| {
                let Some(channel) = target.lock().ok().and_then(|channel| channel.clone()) else {
                    return false;
                };
                if let Some(window) = handle.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
                channel
                    .send(PromptEvent {
                        id: prompt.id,
                        key: prompt.key,
                        fingerprint: prompt.fingerprint,
                        program: prompt.program,
                    })
                    .is_ok()
            }));

            let socket = server::socket_path();
            let (running, error) = match socket.as_deref().map(server::bind) {
                Some(Ok(listener)) => {
                    server::serve(agent.clone(), listener);
                    (true, None)
                }
                Some(Err(StartError::InUse)) => (false, Some("in-use".to_string())),
                Some(Err(StartError::Failed(message))) => (false, Some(message)),
                None => (false, Some("no-socket-folder".to_string())),
            };

            Self {
                agent,
                socket,
                running,
                error,
                prompts,
            }
        }

        pub fn status(&self) -> Status {
            let socket = self
                .socket
                .as_ref()
                .and_then(|path| path.to_str())
                .map(str::to_string);
            Status {
                available: true,
                running: self.running,
                configured: home().is_some_and(|home| config::installed(&home)),
                needs_config: true,
                pageant: None,
                sandboxed: std::env::var_os("FLATPAK_ID").is_some()
                    || std::path::Path::new("/.flatpak-info").exists(),
                keys: self.agent.key_count(),
                error: self.error.clone(),
                config_line: self.socket.as_deref().and_then(config::block),
                socket,
            }
        }

        pub fn set_keys(&self, keys: Vec<AgentKeyInput>) -> Vec<i64> {
            let inputs: Vec<KeyInput> = keys
                .into_iter()
                .map(|key| KeyInput {
                    id: key.id,
                    name: key.name,
                    private_key: key.private_key,
                    passphrase: key.passphrase,
                })
                .collect();
            self.agent.set_keys(&inputs)
        }

        pub fn attach(&self, channel: Channel<PromptEvent>) {
            if let Ok(mut current) = self.prompts.lock() {
                *current = Some(channel);
            }
        }

        pub fn answer(&self, id: u64, allow: bool, remember: bool) -> bool {
            self.agent.answer(id, Decision { allow, remember })
        }

        pub fn setup(&self, enable: bool) -> Result<Status, String> {
            let home = home().ok_or("no home folder")?;
            if enable {
                let socket = self.socket.as_ref().ok_or("no socket")?;
                config::install(&home, socket).map_err(|error| error.to_string())?;
            } else {
                config::uninstall(&home).map_err(|error| error.to_string())?;
            }
            Ok(self.status())
        }
    }
}

#[cfg(all(desktop, unix))]
pub use running::SshAgent;

#[cfg(all(desktop, windows))]
mod running_windows {
    use std::sync::{Arc, Mutex};

    use tauri::{AppHandle, Manager, ipc::Channel};

    use super::agent::{Agent, Decision};
    use super::keys::KeyInput;
    use super::windows_pipe::{self, StartError};
    use super::{AgentKeyInput, PromptEvent, Status, pageant, windows_user};

    pub struct SshAgent {
        agent: Arc<Agent>,
        openssh: bool,
        pageant: &'static str,
        error: Option<String>,
        prompts: Arc<Mutex<Option<Channel<PromptEvent>>>>,
    }

    impl SshAgent {
        pub fn start(app: &AppHandle) -> Self {
            let agent = Arc::new(Agent::new());
            let prompts: Arc<Mutex<Option<Channel<PromptEvent>>>> = Arc::new(Mutex::new(None));

            let target = prompts.clone();
            let handle = app.clone();
            agent.set_asker(Box::new(move |prompt| {
                let Some(channel) = target.lock().ok().and_then(|channel| channel.clone()) else {
                    return false;
                };
                if let Some(window) = handle.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
                channel
                    .send(PromptEvent {
                        id: prompt.id,
                        key: prompt.key,
                        fingerprint: prompt.fingerprint,
                        program: prompt.program,
                    })
                    .is_ok()
            }));

            let Some(user) = windows_user::current().map(Arc::new) else {
                return Self {
                    agent,
                    openssh: false,
                    pageant: "failed",
                    error: Some("no-user".into()),
                    prompts,
                };
            };

            let (openssh, error) = match windows_pipe::bind(&user) {
                Ok(listener) => {
                    windows_pipe::serve(agent.clone(), listener, user.clone());
                    (true, None)
                }
                Err(StartError::WindowsService) => (false, Some("windows-service".to_string())),
                Err(StartError::InUse) => (false, Some("in-use".to_string())),
                Err(StartError::Failed(message)) => (false, Some(message)),
            };
            let pageant = match pageant::start(agent.clone(), user) {
                Ok(()) => "running",
                Err(pageant::StartError::InUse) => "in-use",
                Err(pageant::StartError::Failed(_)) => "failed",
            };

            Self {
                agent,
                openssh,
                pageant,
                error,
                prompts,
            }
        }

        pub fn status(&self) -> Status {
            Status {
                available: true,
                running: self.openssh || self.pageant == "running",
                socket: self.openssh.then(|| windows_pipe::PIPE_NAME.to_string()),
                configured: true,
                needs_config: false,
                pageant: Some(self.pageant),
                sandboxed: false,
                keys: self.agent.key_count(),
                error: self.error.clone(),
                config_line: None,
            }
        }

        pub fn set_keys(&self, keys: Vec<AgentKeyInput>) -> Vec<i64> {
            let inputs: Vec<KeyInput> = keys
                .into_iter()
                .map(|key| KeyInput {
                    id: key.id,
                    name: key.name,
                    private_key: key.private_key,
                    passphrase: key.passphrase,
                })
                .collect();
            self.agent.set_keys(&inputs)
        }

        pub fn attach(&self, channel: Channel<PromptEvent>) {
            if let Ok(mut current) = self.prompts.lock() {
                *current = Some(channel);
            }
        }

        pub fn answer(&self, id: u64, allow: bool, remember: bool) -> bool {
            self.agent.answer(id, Decision { allow, remember })
        }

        pub fn setup(&self, _enable: bool) -> Result<Status, String> {
            Ok(self.status())
        }
    }
}

#[cfg(all(desktop, windows))]
pub use running_windows::SshAgent;

#[cfg(not(all(desktop, any(unix, windows))))]
pub struct SshAgent;

#[cfg(not(all(desktop, any(unix, windows))))]
impl SshAgent {
    pub fn start<R: tauri::Runtime>(_app: &tauri::AppHandle<R>) -> Self {
        Self
    }

    fn status(&self) -> Status {
        Status::default()
    }

    fn set_keys(&self, _keys: Vec<AgentKeyInput>) -> Vec<i64> {
        Vec::new()
    }

    fn attach(&self, _channel: Channel<PromptEvent>) {}

    fn answer(&self, _id: u64, _allow: bool, _remember: bool) -> bool {
        false
    }

    fn setup(&self, _enable: bool) -> Result<Status, String> {
        Err("unavailable".into())
    }
}

#[tauri::command]
pub fn ssh_agent_status(agent: tauri::State<'_, SshAgent>) -> Status {
    agent.status()
}

#[tauri::command]
pub fn ssh_agent_set_keys(agent: tauri::State<'_, SshAgent>, keys: Vec<AgentKeyInput>) -> Vec<i64> {
    agent.set_keys(keys)
}

#[tauri::command]
pub fn ssh_agent_attach(agent: tauri::State<'_, SshAgent>, prompts: Channel<PromptEvent>) {
    agent.attach(prompts);
}

#[tauri::command]
pub fn ssh_agent_answer(
    agent: tauri::State<'_, SshAgent>,
    id: u64,
    allow: bool,
    remember: bool,
) -> bool {
    agent.answer(id, allow, remember)
}

#[tauri::command]
pub fn ssh_agent_setup(agent: tauri::State<'_, SshAgent>, enable: bool) -> Result<Status, String> {
    agent.setup(enable)
}
