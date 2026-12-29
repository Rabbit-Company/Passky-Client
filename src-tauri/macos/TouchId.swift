// Touch ID unlock for macOS, and Face ID or Touch ID unlock for iOS. Both
// systems use this file the same way. Where the text below says Touch ID or
// fingerprints, on an iPhone with Face ID it means Face ID and the enrolled
// face.
//
// The vault keys are sealed to a P-256 key that lives in the Secure Enclave
// and can only be used after a Touch ID match by one of the fingerprints that
// were enrolled when the key was made (biometryCurrentSet). Adding or removing
// a fingerprint makes the key unusable for good, like Android's
// setInvalidatedByBiometricEnrollment. The key never leaves the Secure
// Enclave: what Passky stores is its dataRepresentation, a blob only this
// Mac's Secure Enclave can use. Because nothing goes into the keychain, this
// needs no keychain entitlement and works in builds that are not notarized.
//
// Sealing only needs the public key, so Passky can store fresh vault keys
// without asking for Touch ID. Opening needs the Secure Enclave to do the key
// agreement, which it refuses without Touch ID.

import CryptoKit
import Darwin
import Foundation
import LocalAuthentication
import Security

private let sealInfo = Data("passky touch id vault keys".utf8)
private let publicKeyLength = 65
private let pending = NSLock()
private var current: LAContext?

private enum Outcome: Int32 {
	case ok = 0
	case cancelled = 1
	case noMatch = 2
	case noFingerprints = 3
	case unavailable = 4
	case invalidated = 5
	case failed = 6
	case busy = 7
}

private func input(_ pointer: UnsafePointer<UInt8>?, _ length: Int) -> Data {
	guard let pointer = pointer, length > 0 else { return Data() }
	return Data(bytes: pointer, count: length)
}

private func output(_ data: Data, _ pointer: UnsafeMutablePointer<UnsafeMutablePointer<UInt8>?>?, _ length: UnsafeMutablePointer<Int>?) {
	let buffer = UnsafeMutablePointer<UInt8>.allocate(capacity: max(data.count, 1))
	data.copyBytes(to: buffer, count: data.count)
	pointer?.pointee = buffer
	length?.pointee = data.count
}

private func derive(_ shared: SharedSecret, sender: Data, recipient: Data) -> SymmetricKey {
	shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: sender + recipient, sharedInfo: sealInfo, outputByteCount: 32)
}

private func outcome(_ error: Error?) -> Outcome {
	guard let error = error as? LAError else { return .failed }
	switch error.code {
	case .userCancel, .appCancel, .systemCancel, .userFallback:
		return .cancelled
	case .authenticationFailed, .biometryLockout:
		return .noMatch
	case .biometryNotEnrolled:
		return .noFingerprints
	case .biometryNotAvailable, .passcodeNotSet:
		return .unavailable
	default:
		return .failed
	}
}

/// 0: this Mac cannot use Touch ID, 1: it can but no fingerprint is ready
/// (none enrolled, or the Touch ID keyboard is not connected), 2: ready.
@_cdecl("passky_touch_id_status")
public func passkyTouchIdStatus() -> Int32 {
	guard SecureEnclave.isAvailable else { return 0 }
	let context = LAContext()
	defer { context.invalidate() }
	var error: NSError?
	if context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) { return 2 }
	switch error?.code ?? 0 {
	case LAError.Code.biometryLockout.rawValue:
		return 2
	// biometryNotEnrolled, biometryNotPaired and biometryDisconnected (the
	// last two are macOS 11.2 names, so they are matched by number here).
	case LAError.Code.biometryNotEnrolled.rawValue, -12, -13:
		return 1
	default:
		return 0
	}
}

/// 1: this device has Touch ID, 2: it has Face ID, 0: neither or another kind.
@_cdecl("passky_biometry_kind")
public func passkyBiometryKind() -> Int32 {
	let context = LAContext()
	defer { context.invalidate() }
	var error: NSError?
	_ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
	switch context.biometryType {
	case .touchID: return 1
	case .faceID: return 2
	default: return 0
	}
}

/// Makes a new Secure Enclave key. Gives back its blob and its public key in
/// X9.63 form. Making the key does not ask for Touch ID.
@_cdecl("passky_touch_id_create")
public func passkyTouchIdCreate(
	_ key: UnsafeMutablePointer<UnsafeMutablePointer<UInt8>?>?, _ keyLength: UnsafeMutablePointer<Int>?,
	_ publicKey: UnsafeMutablePointer<UnsafeMutablePointer<UInt8>?>?, _ publicKeyLength: UnsafeMutablePointer<Int>?
) -> Int32 {
	guard SecureEnclave.isAvailable else { return Outcome.unavailable.rawValue }
	var error: Unmanaged<CFError>?
	guard
		let access = SecAccessControlCreateWithFlags(
			nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .biometryCurrentSet], &error)
	else {
		error?.release()
		return Outcome.failed.rawValue
	}

	do {
		#if targetEnvironment(simulator)
			// The iOS Simulator can not tie a Secure Enclave key to Face ID
			// ("not supported on iOS Simulator"). Simulator builds make a key
			// without that, so Face ID unlock and AutoFill can be tried there.
			// The Face ID check before every use stays. Builds for a real
			// iPhone, iPad or Mac never contain this.
			_ = access
			let created = try SecureEnclave.P256.KeyAgreement.PrivateKey()
		#else
			let created = try SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl: access)
		#endif
		output(created.dataRepresentation, key, keyLength)
		output(created.publicKey.x963Representation, publicKey, publicKeyLength)
		return Outcome.ok.rawValue
	} catch {
		return Outcome.failed.rawValue
	}
}

/// Seals text to a public key: an ephemeral P-256 key agreement, HKDF-SHA256
/// and ChaCha20-Poly1305. The result is the ephemeral public key followed by
/// the nonce, ciphertext and tag.
@_cdecl("passky_touch_id_seal")
public func passkyTouchIdSeal(
	_ publicKey: UnsafePointer<UInt8>?, _ publicKeyLength: Int,
	_ text: UnsafePointer<UInt8>?, _ textLength: Int,
	_ sealed: UnsafeMutablePointer<UnsafeMutablePointer<UInt8>?>?, _ sealedLength: UnsafeMutablePointer<Int>?
) -> Int32 {
	do {
		let recipient = input(publicKey, publicKeyLength)
		let ephemeral = P256.KeyAgreement.PrivateKey()
		let sender = ephemeral.publicKey.x963Representation
		let shared = try ephemeral.sharedSecretFromKeyAgreement(with: P256.KeyAgreement.PublicKey(x963Representation: recipient))
		let box = try ChaChaPoly.seal(input(text, textLength), using: derive(shared, sender: sender, recipient: recipient), authenticating: sender)
		output(sender + box.combined, sealed, sealedLength)
		return Outcome.ok.rawValue
	} catch {
		return Outcome.failed.rawValue
	}
}

/// Asks for Touch ID and opens what passky_touch_id_seal sealed. Blocks until
/// the user answers, so call it off the main thread.
@_cdecl("passky_touch_id_open")
public func passkyTouchIdOpen(
	_ key: UnsafePointer<UInt8>?, _ keyLength: Int,
	_ sealed: UnsafePointer<UInt8>?, _ sealedLength: Int,
	_ reason: UnsafePointer<UInt8>?, _ reasonLength: Int,
	_ text: UnsafeMutablePointer<UnsafeMutablePointer<UInt8>?>?, _ textLength: UnsafeMutablePointer<Int>?
) -> Int32 {
	let sealed = input(sealed, sealedLength)
	guard sealed.count > publicKeyLength else { return Outcome.failed.rawValue }
	let sender = Data(sealed.prefix(publicKeyLength))
	guard
		let senderKey = try? P256.KeyAgreement.PublicKey(x963Representation: sender),
		let box = try? ChaChaPoly.SealedBox(combined: Data(sealed.dropFirst(publicKeyLength)))
	else { return Outcome.failed.rawValue }

	let context = LAContext()
	context.localizedFallbackTitle = ""
	pending.lock()
	if current != nil {
		pending.unlock()
		return Outcome.busy.rawValue
	}
	current = context
	pending.unlock()
	defer {
		pending.lock()
		current = nil
		pending.unlock()
		context.invalidate()
	}

	var reasonText = String(decoding: input(reason, reasonLength), as: UTF8.self)
	if reasonText.isEmpty { reasonText = "unlock Passky" }
	let answered = DispatchSemaphore(value: 0)
	var matched = false
	var failure: Error?
	context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reasonText) { success, error in
		matched = success
		failure = error
		answered.signal()
	}
	answered.wait()
	guard matched else { return outcome(failure).rawValue }

	// Touch ID matched, so a refusal from here on means the key no longer
	// accepts these fingerprints: one was added or removed since it was made.
	let shared: SharedSecret
	let recipient: Data
	do {
		let privateKey = try SecureEnclave.P256.KeyAgreement.PrivateKey(
			dataRepresentation: input(key, keyLength), authenticationContext: context)
		recipient = privateKey.publicKey.x963Representation
		shared = try privateKey.sharedSecretFromKeyAgreement(with: senderKey)
	} catch {
		return Outcome.invalidated.rawValue
	}

	guard let opened = try? ChaChaPoly.open(box, using: derive(shared, sender: sender, recipient: recipient), authenticating: sender) else {
		return Outcome.failed.rawValue
	}
	output(opened, text, textLength)
	return Outcome.ok.rawValue
}

/// Closes the Touch ID prompt that passky_touch_id_open is waiting on, if any.
@_cdecl("passky_touch_id_cancel")
public func passkyTouchIdCancel() {
	pending.lock()
	let context = current
	pending.unlock()
	context?.invalidate()
}

/// Wipes and frees a buffer this file gave out.
@_cdecl("passky_touch_id_free")
public func passkyTouchIdFree(_ pointer: UnsafeMutablePointer<UInt8>?, _ length: Int) {
	guard let pointer = pointer else { return }
	let size = rsize_t(max(length, 1))
	_ = memset_s(pointer, size, 0, size)
	pointer.deallocate()
}
