use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Serialize;

use super::keys::{self, AgentKey, KeyInput};
use super::protocol::{self, Request};

pub const REMEMBER_FOR: Duration = Duration::from_secs(10 * 60);
pub const ANSWER_WITHIN: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Prompt {
    pub id: u64,
    pub key: String,
    pub fingerprint: String,
    pub program: Option<String>,
}

#[derive(Debug, Clone, Copy)]
pub struct Decision {
    pub allow: bool,
    pub remember: bool,
}

type Asker = Box<dyn Fn(Prompt) -> bool + Send>;

pub struct Agent {
    keys: Mutex<Vec<AgentKey>>,
    remembered: Mutex<HashMap<String, Instant>>,
    pending: Mutex<HashMap<u64, Sender<Decision>>>,
    asker: Mutex<Option<Asker>>,
    next: AtomicU64,
    answer_within: Duration,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Agent {
    pub fn new() -> Self {
        Self::with_timeout(ANSWER_WITHIN)
    }

    pub fn with_timeout(answer_within: Duration) -> Self {
        Self {
            keys: Mutex::new(Vec::new()),
            remembered: Mutex::new(HashMap::new()),
            pending: Mutex::new(HashMap::new()),
            asker: Mutex::new(None),
            next: AtomicU64::new(1),
            answer_within,
        }
    }

    pub fn set_asker(&self, asker: Asker) {
        *lock(&self.asker) = Some(asker);
    }

    pub fn set_keys(&self, inputs: &[KeyInput]) -> Vec<i64> {
        let mut loaded = Vec::new();
        let mut failed = Vec::new();
        for input in inputs {
            match keys::load(input) {
                Some(key) => loaded.push(key),
                None => failed.push(input.id),
            }
        }

        let fingerprints: Vec<String> = loaded.iter().map(|key| key.fingerprint.clone()).collect();
        lock(&self.remembered).retain(|fingerprint, _| fingerprints.contains(fingerprint));
        *lock(&self.keys) = loaded;

        failed
    }

    pub fn key_count(&self) -> usize {
        lock(&self.keys).len()
    }

    pub fn answer(&self, id: u64, decision: Decision) -> bool {
        match lock(&self.pending).remove(&id) {
            Some(sender) => sender.send(decision).is_ok(),
            None => false,
        }
    }

    fn approved(&self, key: &str, fingerprint: &str, program: Option<String>) -> bool {
        if lock(&self.remembered)
            .get(fingerprint)
            .is_some_and(|until| *until > Instant::now())
        {
            return true;
        }

        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = channel();
        lock(&self.pending).insert(id, sender);

        let prompt = Prompt {
            id,
            key: key.to_string(),
            fingerprint: fingerprint.to_string(),
            program,
        };
        let asked = lock(&self.asker).as_ref().is_some_and(|ask| ask(prompt));
        let decision = if asked {
            receiver.recv_timeout(self.answer_within).ok()
        } else {
            None
        };
        lock(&self.pending).remove(&id);

        match decision {
            Some(Decision {
                allow: true,
                remember,
            }) => {
                if remember {
                    lock(&self.remembered)
                        .insert(fingerprint.to_string(), Instant::now() + REMEMBER_FOR);
                }
                true
            }
            _ => false,
        }
    }

    pub fn handle(&self, message: &[u8], program: impl FnOnce() -> Option<String>) -> Vec<u8> {
        match protocol::parse(message) {
            Some(Request::Identities) => {
                let keys = lock(&self.keys);
                protocol::identities(
                    &keys
                        .iter()
                        .map(|key| (key.blob.clone(), key.name.clone()))
                        .collect::<Vec<_>>(),
                )
            }
            Some(Request::Sign { key, data, flags }) => {
                let found = lock(&self.keys)
                    .iter()
                    .find(|candidate| candidate.blob == key)
                    .map(|candidate| (candidate.name.clone(), candidate.fingerprint.clone()));
                let Some((name, fingerprint)) = found else {
                    return protocol::failure();
                };
                if !self.approved(&name, &fingerprint, program()) {
                    return protocol::failure();
                }

                let keys = lock(&self.keys);
                let Some(signer) = keys.iter().find(|candidate| candidate.blob == key) else {
                    return protocol::failure();
                };
                keys::sign(signer, &data, flags)
                    .ok()
                    .and_then(|signature| keys::encode(&signature))
                    .map(|blob| protocol::signature(&blob))
                    .unwrap_or_else(protocol::failure)
            }
            _ => protocol::failure(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::keys::tests::{generated, keygen_available, temp_folder};
    use super::super::protocol::{
        IDENTITIES_ANSWER, REQUEST_IDENTITIES, SIGN_REQUEST, SIGN_RESPONSE,
    };
    use super::*;
    use std::sync::Arc;

    fn sign_request(blob: &[u8], data: &[u8]) -> Vec<u8> {
        let mut message = vec![SIGN_REQUEST];
        message.extend_from_slice(&(blob.len() as u32).to_be_bytes());
        message.extend_from_slice(blob);
        message.extend_from_slice(&(data.len() as u32).to_be_bytes());
        message.extend_from_slice(data);
        message.extend_from_slice(&0u32.to_be_bytes());
        message
    }

    type Seen = Arc<Mutex<Vec<Prompt>>>;

    fn agent_with_key(answer: Option<Decision>) -> Option<(Arc<Agent>, Vec<u8>, Seen)> {
        if !keygen_available() {
            return None;
        }
        let folder = temp_folder(&format!(
            "agent-{:?}",
            answer.map(|decision| (decision.allow, decision.remember))
        ));
        let (private_key, _) = generated(&folder, "key", &["-t", "ed25519"], "");
        let _ = std::fs::remove_dir_all(folder);

        let agent = Arc::new(Agent::with_timeout(Duration::from_millis(300)));
        agent.set_keys(&[KeyInput {
            id: 7,
            name: "Laptop".into(),
            private_key,
            passphrase: String::new(),
        }]);
        let blob = lock(&agent.keys)[0].blob.clone();

        let prompts = Arc::new(Mutex::new(Vec::new()));
        let seen = prompts.clone();
        let responder = Arc::downgrade(&agent);
        agent.set_asker(Box::new(move |prompt: Prompt| {
            seen.lock().unwrap().push(prompt.clone());
            if let Some(decision) = answer {
                let agent = responder.clone();
                std::thread::spawn(move || {
                    if let Some(agent) = agent.upgrade() {
                        agent.answer(prompt.id, decision);
                    }
                });
            }
            true
        }));

        Some((agent, blob, prompts))
    }

    #[test]
    fn lists_the_vault_keys() {
        let Some((agent, blob, _)) = agent_with_key(None) else {
            return;
        };
        let answer = agent.handle(&[REQUEST_IDENTITIES], || None);

        assert_eq!(answer[0], IDENTITIES_ANSWER);
        assert_eq!(&answer[1..5], &1u32.to_be_bytes());
        assert!(answer.windows(blob.len()).any(|window| window == blob));
        assert!(answer.ends_with(b"Laptop"));
    }

    #[test]
    fn signs_only_after_approval_and_names_the_program() {
        let Some((agent, blob, prompts)) = agent_with_key(Some(Decision {
            allow: true,
            remember: false,
        })) else {
            return;
        };

        let answer = agent.handle(&sign_request(&blob, b"session"), || {
            Some("ssh git@github.com".into())
        });
        assert_eq!(answer[0], SIGN_RESPONSE);

        let seen = prompts.lock().unwrap();
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].key, "Laptop");
        assert_eq!(seen[0].program.as_deref(), Some("ssh git@github.com"));
        assert!(seen[0].fingerprint.starts_with("SHA256:"));
    }

    #[test]
    fn refuses_when_denied_or_unanswered() {
        let Some((denied, blob, _)) = agent_with_key(Some(Decision {
            allow: false,
            remember: true,
        })) else {
            return;
        };
        assert_eq!(
            denied.handle(&sign_request(&blob, b"x"), || None),
            protocol::failure()
        );

        let Some((silent, blob, _)) = agent_with_key(None) else {
            return;
        };
        let started = Instant::now();
        assert_eq!(
            silent.handle(&sign_request(&blob, b"x"), || None),
            protocol::failure()
        );
        assert!(started.elapsed() >= Duration::from_millis(300));
        assert!(lock(&silent.pending).is_empty());
    }

    #[test]
    fn remembers_approval_for_a_while_and_forgets_on_lock() {
        let Some((agent, blob, prompts)) = agent_with_key(Some(Decision {
            allow: true,
            remember: true,
        })) else {
            return;
        };

        assert_eq!(
            agent.handle(&sign_request(&blob, b"one"), || None)[0],
            SIGN_RESPONSE
        );
        assert_eq!(
            agent.handle(&sign_request(&blob, b"two"), || None)[0],
            SIGN_RESPONSE
        );
        assert_eq!(prompts.lock().unwrap().len(), 1);

        agent.set_keys(&[]);
        assert!(lock(&agent.remembered).is_empty());
        assert_eq!(
            agent.handle(&sign_request(&blob, b"three"), || None),
            protocol::failure()
        );
        assert_eq!(
            agent.handle(&[REQUEST_IDENTITIES], || None),
            protocol::identities(&[])
        );
    }

    #[test]
    fn refuses_without_anyone_to_ask() {
        let Some((agent, blob, _)) = agent_with_key(None) else {
            return;
        };
        agent.set_asker(Box::new(|_| false));

        let started = Instant::now();
        assert_eq!(
            agent.handle(&sign_request(&blob, b"x"), || None),
            protocol::failure()
        );
        assert!(started.elapsed() < Duration::from_millis(250));
    }

    #[test]
    fn refuses_unknown_keys_and_other_requests() {
        let Some((agent, _, prompts)) = agent_with_key(Some(Decision {
            allow: true,
            remember: false,
        })) else {
            return;
        };

        assert_eq!(
            agent.handle(&sign_request(b"unknown", b"x"), || None),
            protocol::failure()
        );
        assert_eq!(
            agent.handle(&[17, 0, 0, 0, 0], || None),
            protocol::failure()
        );
        assert_eq!(agent.handle(&[], || None), protocol::failure());
        assert!(prompts.lock().unwrap().is_empty());
    }

    #[test]
    fn reports_keys_that_can_not_be_used() {
        let agent = Agent::new();
        let failed = agent.set_keys(&[KeyInput {
            id: 3,
            name: "broken".into(),
            private_key: "nope".into(),
            passphrase: String::new(),
        }]);

        assert_eq!(failed, vec![3]);
        assert_eq!(agent.key_count(), 0);
    }
}
