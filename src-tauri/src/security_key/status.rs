use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum KeyStatus {
    Waiting,
    Touch,
    Select,
    Pin { attempts: Option<u8>, retry: bool },
    PinLength,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn statuses_have_stable_names() {
        assert_eq!(
            serde_json::to_value(KeyStatus::Touch).unwrap(),
            serde_json::json!({ "kind": "touch" })
        );
        assert_eq!(
            serde_json::to_value(KeyStatus::Pin {
                attempts: Some(3),
                retry: true
            })
            .unwrap(),
            serde_json::json!({ "kind": "pin", "attempts": 3, "retry": true })
        );
        assert_eq!(
            serde_json::to_value(KeyStatus::PinLength).unwrap(),
            serde_json::json!({ "kind": "pin-length" })
        );
    }
}
