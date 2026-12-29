// The logins and passkeys iOS lists for Passky, so it can suggest them above
// the keyboard and when a website asks for a passkey. The app (ios/Passky.swift)
// and AutoFill (gen/apple/passky_AutoFill) both keep the list current.

import AuthenticationServices
import Foundation

enum CredentialIdentities {
	/// A login or passkey from src/ui/credential-identities.ts.
	private struct Identity: Decodable {
		let kind: String
		let id: String
		let domain: String
		let userName: String
		let credentialId: String?
		let userHandle: String?
	}

	private static func base64URL(_ text: String?) -> Data? {
		guard let text = text else { return nil }
		var base64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
		base64 += String(repeating: "=", count: (4 - base64.count % 4) % 4)
		return Data(base64Encoded: base64)
	}

	/// Replaces the whole list. iOS keeps only the website and the account
	/// name. Nothing changes while Passky is not turned on in AutoFill settings.
	static func replace(json: Data) {
		guard let identities = try? JSONDecoder().decode([Identity].self, from: json) else { return }
		let passwords = identities.filter { $0.kind == "password" }.map {
			ASPasswordCredentialIdentity(
				serviceIdentifier: ASCredentialServiceIdentifier(identifier: $0.domain, type: .domain), user: $0.userName, recordIdentifier: $0.id)
		}
		let store = ASCredentialIdentityStore.shared
		store.getState { state in
			guard state.isEnabled else { return }
			guard #available(iOS 17.0, *) else {
				return store.replaceCredentialIdentities(with: passwords) { _, _ in }
			}
			let passkeys: [any ASCredentialIdentity] = identities.compactMap { identity in
				guard
					identity.kind == "passkey",
					let credentialID = base64URL(identity.credentialId),
					let userHandle = base64URL(identity.userHandle)
				else { return nil }
				return ASPasskeyCredentialIdentity(
					relyingPartyIdentifier: identity.domain, userName: identity.userName, credentialID: credentialID,
					userHandle: userHandle, recordIdentifier: identity.id)
			}
			store.replaceCredentialIdentities(passwords + passkeys) { _, _ in }
		}
	}
}
