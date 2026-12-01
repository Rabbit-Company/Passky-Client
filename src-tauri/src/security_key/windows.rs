use std::sync::{Arc, Mutex};

use windows::Win32::Networking::WindowsWebServices::{
    WEBAUTHN_ATTESTATION_CONVEYANCE_PREFERENCE_NONE, WEBAUTHN_AUTHENTICATOR_ATTACHMENT_ANY,
    WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS,
    WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS_VERSION_3,
    WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS,
    WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS_VERSION_3, WEBAUTHN_CLIENT_DATA,
    WEBAUTHN_CLIENT_DATA_CURRENT_VERSION, WEBAUTHN_COSE_CREDENTIAL_PARAMETER,
    WEBAUTHN_COSE_CREDENTIAL_PARAMETER_CURRENT_VERSION, WEBAUTHN_COSE_CREDENTIAL_PARAMETERS,
    WEBAUTHN_CREDENTIAL, WEBAUTHN_CREDENTIAL_CURRENT_VERSION, WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY,
    WEBAUTHN_CREDENTIALS, WEBAUTHN_HASH_ALGORITHM_SHA_256, WEBAUTHN_RP_ENTITY_INFORMATION,
    WEBAUTHN_RP_ENTITY_INFORMATION_CURRENT_VERSION, WEBAUTHN_USER_ENTITY_INFORMATION,
    WEBAUTHN_USER_ENTITY_INFORMATION_CURRENT_VERSION,
    WEBAUTHN_USER_VERIFICATION_REQUIREMENT_DISCOURAGED,
    WEBAUTHN_USER_VERIFICATION_REQUIREMENT_PREFERRED,
    WEBAUTHN_USER_VERIFICATION_REQUIREMENT_REQUIRED, WebAuthNAuthenticatorGetAssertion,
    WebAuthNAuthenticatorMakeCredential, WebAuthNCancelCurrentOperation, WebAuthNFreeAssertion,
    WebAuthNFreeCredentialAttestation, WebAuthNGetCancellationId,
};
use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
use windows::core::{BOOL, GUID, HSTRING, PCWSTR};

use super::protocol::{
    self, AuthenticationData, CreationOptions, Credential, Descriptor, KeyError, RegistrationData,
    RequestOptions,
};
use super::status::KeyStatus;

const NTE_EXISTS: u32 = 0x8009_000F;
const NTE_INVALID_PARAMETER: u32 = 0x8009_0027;
const NTE_USER_CANCELLED: u32 = 0x8009_0036;

#[derive(Default, Clone)]
pub struct WindowsKeys {
    operation: Arc<Mutex<Option<GUID>>>,
}

fn key_error(error: windows::core::Error) -> KeyError {
    match error.code().0 as u32 {
        NTE_USER_CANCELLED => KeyError::Cancelled,
        NTE_EXISTS => KeyError::AlreadyRegistered,
        NTE_INVALID_PARAMETER => KeyError::InvalidOptions,
        _ => KeyError::Device,
    }
}

fn user_verification(value: Option<&str>) -> u32 {
    match value {
        Some("required") => WEBAUTHN_USER_VERIFICATION_REQUIREMENT_REQUIRED,
        Some("discouraged") => WEBAUTHN_USER_VERIFICATION_REQUIREMENT_DISCOURAGED,
        _ => WEBAUTHN_USER_VERIFICATION_REQUIREMENT_PREFERRED,
    }
}

fn decoded(list: &[Descriptor]) -> Result<Vec<Vec<u8>>, KeyError> {
    list.iter()
        .map(|descriptor| protocol::decode(&descriptor.id))
        .collect()
}

fn credential_list(ids: &[Vec<u8>]) -> Vec<WEBAUTHN_CREDENTIAL> {
    ids.iter()
        .map(|id| WEBAUTHN_CREDENTIAL {
            dwVersion: WEBAUTHN_CREDENTIAL_CURRENT_VERSION,
            cbId: id.len() as u32,
            pbId: id.as_ptr() as *mut u8,
            pwszCredentialType: WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY,
        })
        .collect()
}

unsafe fn bytes(pointer: *const u8, length: u32) -> Vec<u8> {
    if pointer.is_null() || length == 0 {
        return Vec::new();
    }
    unsafe { std::slice::from_raw_parts(pointer, length as usize) }.to_vec()
}

fn client_data(prepared: &protocol::PreparedClientData) -> WEBAUTHN_CLIENT_DATA {
    WEBAUTHN_CLIENT_DATA {
        dwVersion: WEBAUTHN_CLIENT_DATA_CURRENT_VERSION,
        cbClientDataJSON: prepared.json.len() as u32,
        pbClientDataJSON: prepared.json.as_ptr() as *mut u8,
        pwszHashAlgId: WEBAUTHN_HASH_ALGORITHM_SHA_256,
    }
}

impl WindowsKeys {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn provide_pin(&self, _pin: &str) -> Result<(), KeyError> {
        Err(KeyError::Unavailable)
    }

    pub fn cancel(&self) {
        if let Some(id) = *self
            .operation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
        {
            let _ = unsafe { WebAuthNCancelCurrentOperation(&id) };
        }
    }

    fn run<T>(&self, work: impl FnOnce(&mut GUID) -> Result<T, KeyError>) -> Result<T, KeyError> {
        let mut id = {
            let mut current = self
                .operation
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if current.is_some() {
                return Err(KeyError::Busy);
            }
            let id = unsafe { WebAuthNGetCancellationId() }.map_err(|_| KeyError::Device)?;
            *current = Some(id);
            id
        };

        let outcome = work(&mut id);
        *self
            .operation
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
        outcome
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
        if options.pub_key_cred_params.is_empty() {
            return Err(KeyError::InvalidOptions);
        }

        let prepared = protocol::client_data("webauthn.create", &options.challenge)?;
        let user_id = protocol::decode(&options.user.id)?;
        let excluded = decoded(&options.exclude_credentials)?;
        let rp_id = HSTRING::from(options.rp.id.as_str());
        let rp_name = HSTRING::from(options.rp.name.as_deref().unwrap_or(&options.rp.id));
        let user_name = HSTRING::from(options.user.name.as_str());
        let display_name = HSTRING::from(
            options
                .user
                .display_name
                .as_deref()
                .unwrap_or(&options.user.name),
        );

        let rp = WEBAUTHN_RP_ENTITY_INFORMATION {
            dwVersion: WEBAUTHN_RP_ENTITY_INFORMATION_CURRENT_VERSION,
            pwszId: PCWSTR(rp_id.as_ptr()),
            pwszName: PCWSTR(rp_name.as_ptr()),
            pwszIcon: PCWSTR::null(),
        };
        let user = WEBAUTHN_USER_ENTITY_INFORMATION {
            dwVersion: WEBAUTHN_USER_ENTITY_INFORMATION_CURRENT_VERSION,
            cbId: user_id.len() as u32,
            pbId: user_id.as_ptr() as *mut u8,
            pwszName: PCWSTR(user_name.as_ptr()),
            pwszIcon: PCWSTR::null(),
            pwszDisplayName: PCWSTR(display_name.as_ptr()),
        };
        let mut algorithms: Vec<WEBAUTHN_COSE_CREDENTIAL_PARAMETER> = options
            .pub_key_cred_params
            .iter()
            .map(|parameter| WEBAUTHN_COSE_CREDENTIAL_PARAMETER {
                dwVersion: WEBAUTHN_COSE_CREDENTIAL_PARAMETER_CURRENT_VERSION,
                pwszCredentialType: WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY,
                lAlg: parameter.alg,
            })
            .collect();
        let parameters = WEBAUTHN_COSE_CREDENTIAL_PARAMETERS {
            cCredentialParameters: algorithms.len() as u32,
            pCredentialParameters: algorithms.as_mut_ptr(),
        };
        let client = client_data(&prepared);
        let mut exclude = credential_list(&excluded);

        report(KeyStatus::Waiting);
        self.run(|cancellation| {
            let settings = WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS {
                dwVersion: WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS_VERSION_3,
                dwTimeoutMilliseconds: protocol::timeout(options.timeout) as u32,
                CredentialList: WEBAUTHN_CREDENTIALS {
                    cCredentials: exclude.len() as u32,
                    pCredentials: exclude.as_mut_ptr(),
                },
                dwAuthenticatorAttachment: WEBAUTHN_AUTHENTICATOR_ATTACHMENT_ANY,
                bRequireResidentKey: BOOL::from(
                    options.authenticator_selection.resident_key.as_deref() == Some("required"),
                ),
                dwUserVerificationRequirement: user_verification(
                    options.authenticator_selection.user_verification.as_deref(),
                ),
                dwAttestationConveyancePreference: WEBAUTHN_ATTESTATION_CONVEYANCE_PREFERENCE_NONE,
                pCancellationId: cancellation,
                ..Default::default()
            };

            unsafe {
                let attestation = WebAuthNAuthenticatorMakeCredential(
                    GetForegroundWindow(),
                    &rp,
                    &user,
                    &parameters,
                    &client,
                    Some(&settings),
                )
                .map_err(key_error)?;
                let created = &*attestation;
                let credential_id = bytes(created.pbCredentialId, created.cbCredentialId);
                let attestation_object =
                    bytes(created.pbAttestationObject, created.cbAttestationObject);
                WebAuthNFreeCredentialAttestation(Some(attestation));

                if credential_id.is_empty() || attestation_object.is_empty() {
                    return Err(KeyError::Device);
                }
                Ok(protocol::registration(
                    &credential_id,
                    &prepared,
                    &attestation_object,
                ))
            }
        })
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

        let prepared = protocol::client_data("webauthn.get", &options.challenge)?;
        let allowed = decoded(&options.allow_credentials)?;
        if allowed.is_empty() {
            return Err(KeyError::InvalidOptions);
        }
        let rp_id = HSTRING::from(options.rp_id.as_str());
        let client = client_data(&prepared);
        let mut allow = credential_list(&allowed);

        report(KeyStatus::Waiting);
        self.run(|cancellation| {
            let settings = WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS {
                dwVersion: WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS_VERSION_3,
                dwTimeoutMilliseconds: protocol::timeout(options.timeout) as u32,
                CredentialList: WEBAUTHN_CREDENTIALS {
                    cCredentials: allow.len() as u32,
                    pCredentials: allow.as_mut_ptr(),
                },
                dwAuthenticatorAttachment: WEBAUTHN_AUTHENTICATOR_ATTACHMENT_ANY,
                dwUserVerificationRequirement: user_verification(
                    options.user_verification.as_deref(),
                ),
                pCancellationId: cancellation,
                ..Default::default()
            };

            unsafe {
                let assertion = WebAuthNAuthenticatorGetAssertion(
                    GetForegroundWindow(),
                    PCWSTR(rp_id.as_ptr()),
                    &client,
                    Some(&settings),
                )
                .map_err(key_error)?;
                let signed = &*assertion;
                let credential_id = bytes(signed.Credential.pbId, signed.Credential.cbId);
                let authenticator_data =
                    bytes(signed.pbAuthenticatorData, signed.cbAuthenticatorData);
                let signature = bytes(signed.pbSignature, signed.cbSignature);
                let user_handle = bytes(signed.pbUserId, signed.cbUserId);
                WebAuthNFreeAssertion(assertion);

                if credential_id.is_empty() || authenticator_data.is_empty() || signature.is_empty()
                {
                    return Err(KeyError::Device);
                }
                Ok(protocol::authentication(
                    &credential_id,
                    &prepared,
                    &authenticator_data,
                    &signature,
                    (!user_handle.is_empty()).then_some(user_handle.as_slice()),
                ))
            }
        })
    }
}
