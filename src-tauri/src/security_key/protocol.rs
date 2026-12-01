use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const APP_ORIGIN: &str = "passky-app://desktop";
pub const MIN_TIMEOUT_MS: u64 = 10_000;
pub const MAX_TIMEOUT_MS: u64 = 120_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
#[cfg_attr(target_os = "windows", allow(dead_code))]
pub enum KeyError {
    Cancelled,
    InvalidOptions,
    WrongServer,
    AlreadyRegistered,
    PinBlocked,
    PinAuthBlocked,
    PinRequired,
    Busy,
    Unavailable,
    Device,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Descriptor {
    pub id: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RelyingParty {
    pub id: String,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub id: String,
    pub name: String,
    pub display_name: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CredentialParameter {
    pub alg: i32,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub user_verification: Option<String>,
    pub resident_key: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreationOptions {
    pub rp: RelyingParty,
    pub user: User,
    pub challenge: String,
    pub pub_key_cred_params: Vec<CredentialParameter>,
    pub timeout: Option<u64>,
    #[serde(default)]
    pub exclude_credentials: Vec<Descriptor>,
    #[serde(default)]
    pub authenticator_selection: Selection,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestOptions {
    pub rp_id: String,
    pub challenge: String,
    pub timeout: Option<u64>,
    #[serde(default)]
    pub allow_credentials: Vec<Descriptor>,
    pub user_verification: Option<String>,
}

#[derive(Serialize)]
struct ClientData<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    challenge: &'a str,
    origin: &'a str,
    #[serde(rename = "crossOrigin")]
    cross_origin: bool,
}

#[cfg_attr(target_os = "windows", allow(dead_code))]
pub struct PreparedClientData {
    pub json: String,
    pub hash: [u8; 32],
}

pub fn decode(value: &str) -> Result<Vec<u8>, KeyError> {
    URL_SAFE_NO_PAD
        .decode(value)
        .map_err(|_| KeyError::InvalidOptions)
}

pub fn encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn client_data(kind: &str, challenge: &str) -> Result<PreparedClientData, KeyError> {
    if decode(challenge)?.len() < 16 {
        return Err(KeyError::InvalidOptions);
    }

    let json = serde_json::to_string(&ClientData {
        kind,
        challenge,
        origin: APP_ORIGIN,
        cross_origin: false,
    })
    .map_err(|_| KeyError::InvalidOptions)?;
    let hash = Sha256::digest(json.as_bytes()).into();

    Ok(PreparedClientData { json, hash })
}

pub fn timeout(requested: Option<u64>) -> u64 {
    requested
        .unwrap_or(MAX_TIMEOUT_MS)
        .clamp(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS)
}

pub fn rp_allowed(rp_id: &str, server: &str) -> bool {
    let Ok(url) = url::Url::parse(server) else {
        return false;
    };
    let Some(host) = url.host_str() else {
        return false;
    };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    let rp_id = rp_id.to_ascii_lowercase();

    if rp_id.is_empty() || rp_id.contains(['/', ':', ' ']) {
        return false;
    }
    if host == rp_id {
        return true;
    }

    let ip = host.parse::<std::net::IpAddr>().is_ok() || host.starts_with('[');
    !ip && rp_id.contains('.') && host.ends_with(&format!(".{rp_id}"))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistrationData {
    #[serde(rename = "clientDataJSON")]
    pub client_data_json: String,
    pub attestation_object: String,
    pub transports: Vec<&'static str>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthenticationData {
    #[serde(rename = "clientDataJSON")]
    pub client_data_json: String,
    pub authenticator_data: String,
    pub signature: String,
    pub user_handle: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Credential<T> {
    pub id: String,
    pub raw_id: String,
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub response: T,
    pub authenticator_attachment: &'static str,
    pub client_extension_results: serde_json::Map<String, serde_json::Value>,
}

pub fn registration(
    credential_id: &[u8],
    client_data: &PreparedClientData,
    attestation_object: &[u8],
) -> Credential<RegistrationData> {
    let id = encode(credential_id);

    Credential {
        raw_id: id.clone(),
        id,
        kind: "public-key",
        response: RegistrationData {
            client_data_json: encode(client_data.json.as_bytes()),
            attestation_object: encode(attestation_object),
            transports: vec!["usb"],
        },
        authenticator_attachment: "cross-platform",
        client_extension_results: serde_json::Map::new(),
    }
}

pub fn authentication(
    credential_id: &[u8],
    client_data: &PreparedClientData,
    authenticator_data: &[u8],
    signature: &[u8],
    user_handle: Option<&[u8]>,
) -> Credential<AuthenticationData> {
    let id = encode(credential_id);

    Credential {
        raw_id: id.clone(),
        id,
        kind: "public-key",
        response: AuthenticationData {
            client_data_json: encode(client_data.json.as_bytes()),
            authenticator_data: encode(authenticator_data),
            signature: encode(signature),
            user_handle: user_handle.map(encode),
        },
        authenticator_attachment: "cross-platform",
        client_extension_results: serde_json::Map::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CHALLENGE: &str = "q5H5JhBmn0Zk3SWS0vKpE-aRWQJbWaGUoS7eKkt5L9s";

    #[test]
    fn client_data_matches_what_browsers_send() {
        let prepared = client_data("webauthn.get", CHALLENGE).unwrap();

        assert_eq!(
            prepared.json,
            format!(
                r#"{{"type":"webauthn.get","challenge":"{CHALLENGE}","origin":"passky-app://desktop","crossOrigin":false}}"#
            )
        );
        assert_eq!(
            prepared.hash.to_vec(),
            Sha256::digest(prepared.json.as_bytes()).to_vec()
        );
    }

    #[test]
    fn client_data_refuses_weak_or_malformed_challenges() {
        for challenge in [
            "",
            "AAAA",
            "not base64!",
            "q5H5JhBmn0Zk3SWS0vKpE+aRWQJbWaGUoS7eKkt5L9s",
            "\"},\"origin\":\"https://evil.example",
        ] {
            assert!(
                client_data("webauthn.get", challenge).is_err(),
                "{challenge}"
            );
        }
    }

    #[test]
    fn relying_party_must_belong_to_the_server() {
        for (rp_id, server) in [
            ("passky.org", "https://eu.passky.org"),
            ("eu.passky.org", "https://eu.passky.org/"),
            ("vault.passky.org", "https://vault.passky.org:8443"),
            ("127.0.0.1", "http://127.0.0.1:19081"),
            ("passky.org", "https://EU.Passky.org"),
            ("localhost", "http://localhost:3000"),
        ] {
            assert!(rp_allowed(rp_id, server), "{rp_id} {server}");
        }

        for (rp_id, server) in [
            ("google.com", "https://eu.passky.org"),
            ("evilpassky.org", "https://passky.org"),
            ("org", "https://passky.org"),
            ("passky.org.evil.example", "https://passky.org"),
            ("0.0.1", "http://127.0.0.1"),
            ("", "https://passky.org"),
            ("passky.org:443", "https://passky.org"),
            ("passky.org", "not a url"),
        ] {
            assert!(!rp_allowed(rp_id, server), "{rp_id} {server}");
        }
    }

    #[test]
    fn timeouts_stay_within_limits() {
        assert_eq!(timeout(None), MAX_TIMEOUT_MS);
        assert_eq!(timeout(Some(1)), MIN_TIMEOUT_MS);
        assert_eq!(timeout(Some(60_000)), 60_000);
        assert_eq!(timeout(Some(u64::MAX)), MAX_TIMEOUT_MS);
    }

    #[test]
    fn options_from_the_server_are_read() {
        let creation: CreationOptions = serde_json::from_str(&format!(
			r#"{{"rp":{{"id":"passky.org","name":"Passky"}},"user":{{"id":"AAEC","name":"alice","displayName":"alice"}},"challenge":"{CHALLENGE}","pubKeyCredParams":[{{"type":"public-key","alg":-7}},{{"type":"public-key","alg":-8}}],"timeout":120000,"excludeCredentials":[{{"type":"public-key","id":"AQID","transports":["usb"]}}],"authenticatorSelection":{{"userVerification":"discouraged","residentKey":"discouraged"}},"attestation":"none"}}"#
		))
		.unwrap();
        assert_eq!(creation.rp.id, "passky.org");
        assert_eq!(
            creation
                .pub_key_cred_params
                .iter()
                .map(|parameter| parameter.alg)
                .collect::<Vec<_>>(),
            vec![-7, -8]
        );
        assert_eq!(
            decode(&creation.exclude_credentials[0].id).unwrap(),
            vec![1, 2, 3]
        );

        let request: RequestOptions = serde_json::from_str(&format!(r#"{{"rpId":"passky.org","challenge":"{CHALLENGE}","allowCredentials":[],"userVerification":"discouraged"}}"#)).unwrap();
        assert_eq!(request.rp_id, "passky.org");
        assert!(request.timeout.is_none());
    }

    #[test]
    fn responses_have_the_browser_shape() {
        let prepared = client_data("webauthn.get", CHALLENGE).unwrap();
        let value = serde_json::to_value(authentication(
            &[1, 2, 3],
            &prepared,
            &[4, 5],
            &[6],
            Some(&[7]),
        ))
        .unwrap();

        assert_eq!(value["id"], "AQID");
        assert_eq!(value["rawId"], "AQID");
        assert_eq!(value["type"], "public-key");
        assert_eq!(value["authenticatorAttachment"], "cross-platform");
        assert_eq!(value["response"]["authenticatorData"], "BAU");
        assert_eq!(value["response"]["signature"], "Bg");
        assert_eq!(value["response"]["userHandle"], "Bw");
        assert_eq!(
            decode(value["response"]["clientDataJSON"].as_str().unwrap()).unwrap(),
            prepared.json.as_bytes()
        );

        let registered = serde_json::to_value(registration(&[9], &prepared, &[0xa0])).unwrap();
        assert_eq!(registered["response"]["attestationObject"], "oA");
        assert_eq!(
            registered["response"]["transports"],
            serde_json::json!(["usb"])
        );
    }

    #[test]
    fn errors_have_stable_codes() {
        assert_eq!(
            serde_json::to_value(KeyError::AlreadyRegistered).unwrap(),
            "already-registered"
        );
        assert_eq!(
            serde_json::to_value(KeyError::WrongServer).unwrap(),
            "wrong-server"
        );
    }
}
