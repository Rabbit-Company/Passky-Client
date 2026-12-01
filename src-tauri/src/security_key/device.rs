use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread;

use authenticator::authenticatorservice::{AuthenticatorService, RegisterArgs, SignArgs};
use authenticator::ctap2::server::{
    AuthenticationExtensionsClientInputs, PublicKeyCredentialDescriptor,
    PublicKeyCredentialParameters, PublicKeyCredentialUserEntity, RelyingParty,
    ResidentKeyRequirement, UserVerificationRequirement,
};
use authenticator::errors::AuthenticatorError;
use authenticator::statecallback::StateCallback;
use authenticator::{Pin, PinError, StatusPinUv, StatusUpdate};

use super::protocol::{
    self, APP_ORIGIN, AuthenticationData, CreationOptions, Credential, KeyError, RegistrationData,
    RequestOptions,
};
use super::status::KeyStatus;

#[derive(Default)]
struct Operation {
    manager: Option<AuthenticatorService>,
    pin: Option<Sender<Pin>>,
}

#[derive(Default, Clone)]
pub struct Device {
    operation: Arc<Mutex<Option<Operation>>>,
}

fn verification(value: Option<&str>) -> UserVerificationRequirement {
    match value {
        Some("required") => UserVerificationRequirement::Required,
        Some("preferred") => UserVerificationRequirement::Preferred,
        _ => UserVerificationRequirement::Discouraged,
    }
}

fn resident_key(value: Option<&str>) -> ResidentKeyRequirement {
    match value {
        Some("required") => ResidentKeyRequirement::Required,
        Some("preferred") => ResidentKeyRequirement::Preferred,
        _ => ResidentKeyRequirement::Discouraged,
    }
}

fn descriptors(
    list: &[protocol::Descriptor],
) -> Result<Vec<PublicKeyCredentialDescriptor>, KeyError> {
    list.iter()
        .map(|descriptor| {
            Ok(PublicKeyCredentialDescriptor {
                id: protocol::decode(&descriptor.id)?,
                transports: vec![],
            })
        })
        .collect()
}

fn failure(error: AuthenticatorError) -> KeyError {
    match error {
        AuthenticatorError::CancelledByUser => KeyError::Cancelled,
        AuthenticatorError::CredentialExcluded => KeyError::AlreadyRegistered,
        AuthenticatorError::PinError(PinError::PinBlocked) => KeyError::PinBlocked,
        AuthenticatorError::PinError(PinError::PinAuthBlocked) => KeyError::PinAuthBlocked,
        AuthenticatorError::PinError(PinError::PinRequired) => KeyError::PinRequired,
        _ => KeyError::Device,
    }
}

impl Device {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn provide_pin(&self, pin: &str) -> Result<(), KeyError> {
        let sender = self
            .operation
            .lock()
            .map_err(|_| KeyError::Device)?
            .as_mut()
            .and_then(|operation| operation.pin.take())
            .ok_or(KeyError::InvalidOptions)?;
        sender.send(Pin::new(pin)).map_err(|_| KeyError::Cancelled)
    }

    pub fn cancel(&self) {
        if let Ok(mut guard) = self.operation.lock() {
            if let Some(operation) = guard.as_mut() {
                operation.pin = None;
                if let Some(manager) = operation.manager.as_mut() {
                    let _ = manager.cancel();
                }
            }
        }
    }

    fn begin(&self) -> Result<(), KeyError> {
        let mut guard = self.operation.lock().map_err(|_| KeyError::Device)?;
        if guard.is_some() {
            return Err(KeyError::Busy);
        }

        let mut manager = AuthenticatorService::new().map_err(|_| KeyError::Unavailable)?;
        manager.add_u2f_usb_hid_platform_transports();
        *guard = Some(Operation {
            manager: Some(manager),
            pin: None,
        });

        Ok(())
    }

    fn finish(&self) {
        if let Ok(mut guard) = self.operation.lock() {
            *guard = None;
        }
    }

    fn watch(&self, report: impl Fn(KeyStatus) + Send + 'static) -> Sender<StatusUpdate> {
        let (sender, receiver) = channel::<StatusUpdate>();
        let operation = self.operation.clone();
        report(KeyStatus::Waiting);

        thread::spawn(move || {
            let remember = |pin: Sender<Pin>| {
                if let Ok(mut guard) = operation.lock() {
                    if let Some(current) = guard.as_mut() {
                        current.pin = Some(pin);
                    }
                }
            };

            while let Ok(update) = receiver.recv() {
                match update {
                    StatusUpdate::PresenceRequired => report(KeyStatus::Touch),
                    StatusUpdate::SelectDeviceNotice => report(KeyStatus::Select),
                    StatusUpdate::PinUvError(StatusPinUv::PinRequired(pin)) => {
                        remember(pin);
                        report(KeyStatus::Pin {
                            attempts: None,
                            retry: false,
                        });
                    }
                    StatusUpdate::PinUvError(StatusPinUv::InvalidPin(pin, attempts)) => {
                        remember(pin);
                        report(KeyStatus::Pin {
                            attempts,
                            retry: true,
                        });
                    }
                    StatusUpdate::PinUvError(
                        StatusPinUv::PinIsTooShort | StatusPinUv::PinIsTooLong(_),
                    ) => report(KeyStatus::PinLength),
                    StatusUpdate::SelectResultNotice(choice, _) => {
                        let _ = choice.send(Some(0));
                    }
                    _ => {}
                }
            }
        });

        sender
    }

    fn run<T: Send + 'static>(
        &self,
        start: impl FnOnce(
            &mut AuthenticatorService,
            Sender<StatusUpdate>,
            StateCallback<authenticator::Result<T>>,
        ) -> authenticator::Result<()>,
        report: impl Fn(KeyStatus) + Send + 'static,
    ) -> Result<T, KeyError> {
        self.begin()?;
        let status = self.watch(report);
        let (sender, receiver) = channel();
        let callback = StateCallback::new(Box::new(move |result| {
            let _ = sender.send(result);
        }));

        let started = {
            let mut guard = self.operation.lock().map_err(|_| KeyError::Device)?;
            let manager = guard
                .as_mut()
                .and_then(|operation| operation.manager.as_mut())
                .ok_or(KeyError::Device)?;
            start(manager, status, callback)
        };

        let result = match started {
            Ok(()) => receiver
                .recv()
                .map_err(|_| KeyError::Cancelled)
                .and_then(|result| result.map_err(failure)),
            Err(error) => Err(failure(error)),
        };
        self.finish();

        result
    }

    pub fn register(
        &self,
        server: &str,
        options: CreationOptions,
        report: impl Fn(KeyStatus) + Send + 'static,
    ) -> Result<Credential<RegistrationData>, KeyError> {
        if !protocol::rp_allowed(&options.rp.id, server) {
            return Err(KeyError::WrongServer);
        }

        let client_data = protocol::client_data("webauthn.create", &options.challenge)?;
        let user_id = protocol::decode(&options.user.id)?;
        if user_id.is_empty() || user_id.len() > 64 {
            return Err(KeyError::InvalidOptions);
        }

        let parameters: Vec<_> = options
            .pub_key_cred_params
            .iter()
            .filter_map(|parameter| PublicKeyCredentialParameters::try_from(parameter.alg).ok())
            .collect();
        if parameters.is_empty() {
            return Err(KeyError::InvalidOptions);
        }

        let args = RegisterArgs {
            client_data_hash: client_data.hash,
            relying_party: RelyingParty {
                id: options.rp.id.to_ascii_lowercase(),
                name: options.rp.name.clone(),
            },
            origin: APP_ORIGIN.to_string(),
            user: PublicKeyCredentialUserEntity {
                id: user_id,
                name: Some(options.user.name.clone()),
                display_name: options.user.display_name.clone(),
            },
            pub_cred_params: parameters,
            exclude_list: descriptors(&options.exclude_credentials)?,
            user_verification_req: verification(
                options.authenticator_selection.user_verification.as_deref(),
            ),
            resident_key_req: resident_key(options.authenticator_selection.resident_key.as_deref()),
            extensions: AuthenticationExtensionsClientInputs::default(),
            pin: None,
            use_ctap1_fallback: false,
        };

        let timeout = protocol::timeout(options.timeout);
        let mut result = self.run(
            move |manager, status, callback| manager.register(timeout, args, status, callback),
            report,
        )?;

        result.att_obj.anonymize();
        let credential_id = result
            .att_obj
            .auth_data
            .credential_data
            .as_ref()
            .map(|data| data.credential_id.clone())
            .ok_or(KeyError::Device)?;
        let attestation = serde_cbor::to_vec(&result.att_obj).map_err(|_| KeyError::Device)?;

        Ok(protocol::registration(
            &credential_id,
            &client_data,
            &attestation,
        ))
    }

    pub fn authenticate(
        &self,
        server: &str,
        options: RequestOptions,
        report: impl Fn(KeyStatus) + Send + 'static,
    ) -> Result<Credential<AuthenticationData>, KeyError> {
        if !protocol::rp_allowed(&options.rp_id, server) {
            return Err(KeyError::WrongServer);
        }

        let client_data = protocol::client_data("webauthn.get", &options.challenge)?;
        let allow = descriptors(&options.allow_credentials)?;
        if allow.is_empty() {
            return Err(KeyError::InvalidOptions);
        }
        let only = (allow.len() == 1).then(|| allow[0].id.clone());

        let args = SignArgs {
            client_data_hash: client_data.hash,
            origin: APP_ORIGIN.to_string(),
            relying_party_id: options.rp_id.to_ascii_lowercase(),
            allow_list: allow,
            user_verification_req: verification(options.user_verification.as_deref()),
            user_presence_req: true,
            extensions: AuthenticationExtensionsClientInputs::default(),
            pin: None,
            use_ctap1_fallback: false,
        };

        let timeout = protocol::timeout(options.timeout);
        let result = self.run(
            move |manager, status, callback| manager.sign(timeout, args, status, callback),
            report,
        )?;
        let assertion = result.assertion;
        let credential_id = assertion
            .credentials
            .map(|descriptor| descriptor.id)
            .or(only)
            .ok_or(KeyError::Device)?;
        let user_handle = assertion.user.map(|user| user.id);

        Ok(protocol::authentication(
            &credential_id,
            &client_data,
            &assertion.auth_data.to_vec(),
            &assertion.signature,
            user_handle.as_deref(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use authenticator::ctap2::attestation::AuthenticatorData;

    fn parse(bytes: &[u8]) -> AuthenticatorData {
        serde_cbor::from_slice(
            &serde_cbor::to_vec(&serde_cbor::Value::Bytes(bytes.to_vec())).unwrap(),
        )
        .unwrap()
    }

    #[test]
    fn authenticator_data_keeps_the_signed_bytes() {
        let mut plain = vec![7u8; 32];
        plain.extend([0x05, 0x00, 0x00, 0x01, 0x2c]);
        assert_eq!(parse(&plain).to_vec(), plain);

        let mut extended = vec![9u8; 32];
        extended.extend([0x85, 0x00, 0x00, 0x00, 0x02]);
        extended.extend([
            0xa1, 0x6b, b'c', b'r', b'e', b'd', b'P', b'r', b'o', b't', b'e', b'c', b't', 0x02,
        ]);
        assert_eq!(parse(&extended).to_vec(), extended);
    }

    fn hex(text: &str) -> Vec<u8> {
        (0..text.len())
            .step_by(2)
            .map(|index| u8::from_str_radix(&text[index..index + 2], 16).unwrap())
            .collect()
    }

    #[test]
    fn registration_drops_attestation_but_keeps_the_key() {
        use authenticator::AttestationObject;
        use serde_cbor::Value;
        use std::collections::BTreeMap;

        let x = hex("6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296");
        let y = hex("4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5");
        let mut key = BTreeMap::new();
        key.insert(Value::Integer(1), Value::Integer(2));
        key.insert(Value::Integer(3), Value::Integer(-7));
        key.insert(Value::Integer(-1), Value::Integer(1));
        key.insert(Value::Integer(-2), Value::Bytes(x.clone()));
        key.insert(Value::Integer(-3), Value::Bytes(y.clone()));
        let cose = serde_cbor::to_vec(&Value::Map(key)).unwrap();

        let credential_id = vec![0x42u8; 48];
        let mut auth_data = vec![3u8; 32];
        auth_data.extend([0x45, 0x00, 0x00, 0x00, 0x00]);
        auth_data.extend([0xabu8; 16]);
        auth_data.extend([0x00, credential_id.len() as u8]);
        auth_data.extend(&credential_id);
        auth_data.extend(&cose);

        let mut original = BTreeMap::new();
        original.insert(Value::Text("fmt".into()), Value::Text("none".into()));
        original.insert(Value::Text("attStmt".into()), Value::Map(BTreeMap::new()));
        original.insert(
            Value::Text("authData".into()),
            Value::Bytes(auth_data.clone()),
        );

        let mut parsed: AttestationObject =
            serde_cbor::from_slice(&serde_cbor::to_vec(&Value::Map(original)).unwrap()).unwrap();
        parsed.anonymize();
        let encoded: BTreeMap<String, Value> =
            serde_cbor::from_slice(&serde_cbor::to_vec(&parsed).unwrap()).unwrap();

        assert_eq!(encoded["fmt"], Value::Text("none".into()));
        assert_eq!(encoded["attStmt"], Value::Map(BTreeMap::new()));

        let Value::Bytes(rebuilt) = &encoded["authData"] else {
            panic!("authData is not bytes")
        };
        assert_eq!(&rebuilt[..37], &auth_data[..37]);
        assert_eq!(&rebuilt[37..53], &[0u8; 16]);
        assert_eq!(
            &rebuilt[53..55 + credential_id.len()],
            &auth_data[53..55 + credential_id.len()]
        );

        let rebuilt_key: BTreeMap<i64, Value> =
            serde_cbor::from_slice(&rebuilt[55 + credential_id.len()..]).unwrap();
        assert_eq!(rebuilt_key[&1], Value::Integer(2));
        assert_eq!(rebuilt_key[&3], Value::Integer(-7));
        assert_eq!(rebuilt_key[&-1], Value::Integer(1));
        assert_eq!(rebuilt_key[&-2], Value::Bytes(x));
        assert_eq!(rebuilt_key[&-3], Value::Bytes(y));
    }
}
