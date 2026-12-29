import Foundation
import UIKit
import WebKit

/// Serves the Passky app that comes with the extension (the web folder of
/// the bundle) at passky://app/.
final class AppFiles: NSObject, WKURLSchemeHandler {
	static let scheme = "passky"
	static let start = URL(string: "passky://app/index.html")!

	private static let types = [
		"html": "text/html", "js": "text/javascript", "css": "text/css", "wasm": "application/wasm",
		"json": "application/json", "png": "image/png", "svg": "image/svg+xml", "ico": "image/x-icon",
		"woff2": "font/woff2", "txt": "text/plain",
	]

	func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
		guard
			let url = task.request.url, url.host == "app",
			let root = Bundle.main.resourceURL?.appendingPathComponent("web", isDirectory: true)
		else { return task.didFailWithError(URLError(.badURL)) }

		let file = root.appendingPathComponent(String(url.path.dropFirst())).standardizedFileURL
		guard file.path.hasPrefix(root.standardizedFileURL.path + "/"), let data = try? Data(contentsOf: file) else {
			return task.didFailWithError(URLError(.fileDoesNotExist))
		}
		let type = Self.types[file.pathExtension.lowercased()] ?? "application/octet-stream"
		let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
			"Content-Type": type, "Content-Length": String(data.count), "Cache-Control": "no-store",
		])!
		task.didReceive(response)
		task.didReceive(data)
		task.didFinish()
	}

	func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

	/// Whether a URL is part of the Passky app this extension carries.
	static func owns(_ url: URL?) -> Bool {
		url?.scheme == scheme && url?.host == "app"
	}
}

/// The folder and the values the extension shares with the app. The layout
/// matches shared_store in src-tauri/src/ios.rs: one file per key, named after
/// the key in hex.
enum Shared {
	static let group = "group.com.rabbitcompany.passky"

	/// The shared folder holds the session of the app, so it stays out of
	/// device backups, like ios/Passky.swift keeps it for the app.
	static func folder() -> URL? {
		guard var folder = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { return nil }
		var values = URLResourceValues()
		values.isExcludedFromBackup = true
		try? folder.setResourceValues(values)
		return folder
	}

	private static func file(_ key: String) -> URL? {
		let name = key.utf8.map { String(format: "%02x", $0) }.joined()
		return folder()?.appendingPathComponent("store", isDirectory: true).appendingPathComponent(name)
	}

	static func get(_ key: String) -> String? {
		guard let file = file(key) else { return nil }
		return try? String(contentsOf: file, encoding: .utf8)
	}

	static func set(_ key: String, _ value: String) throws {
		guard let file = file(key) else { throw CocoaError(.fileNoSuchFile) }
		try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
		try Data(value.utf8).write(to: file, options: .atomic)
	}

	static func remove(_ key: String) {
		guard let file = file(key) else { return }
		try? FileManager.default.removeItem(at: file)
	}
}

/// What the app saved for Face ID unlock, the files of src-tauri/src/biometrics
/// (store.rs and mac_files.rs). AutoFill saves the vault again after it brought
/// it up to date or added to it. Anything else, like keys that expired, the app
/// does the next time it opens.
struct Vault {
	let locked: String
	let keys: String?
	let expiresAt: Double

	var unlockable: Bool { keys != nil && Date().timeIntervalSince1970 < expiresAt }

	static func read() -> Vault? {
		guard
			let file = Shared.folder()?.appendingPathComponent("touch-id-unlock.json"),
			let data = try? Data(contentsOf: file),
			let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
			let locked = json["locked"] as? String,
			let expiresAt = json["expiresAt"] as? Double
		else { return nil }
		return Vault(locked: locked, keys: json["keys"] as? String, expiresAt: expiresAt)
	}

	/// When a locked vault last matched the server, or 0 when it never said.
	private static func syncedAt(_ locked: String?) -> Double {
		guard
			let locked = locked,
			let json = try? JSONSerialization.jsonObject(with: Data(locked.utf8)) as? [String: Any]
		else { return 0 }
		return json["syncedAt"] as? Double ?? 0
	}

	/// Whether a vault is locked: it holds no vault keys, which only the
	/// Secure Enclave may keep. See lockedSnapshot in src/core/snapshot-lock.ts.
	static func isLocked(_ locked: String) -> Bool {
		guard let json = try? JSONSerialization.jsonObject(with: Data(locked.utf8)) as? [String: Any] else { return false }
		let keys = json["kind"] as? String == "rest" ? (json["session"] as? [String: Any])?["keys"] : json["keys"]
		return keys == nil || keys is NSNull
	}

	/// Saves a new locked vault and keeps the keys and when they expire. A
	/// vault the app loaded from the server later than this one stays.
	static func save(locked: String) -> Bool {
		guard
			isLocked(locked),
			let file = Shared.folder()?.appendingPathComponent("touch-id-unlock.json"),
			let data = try? Data(contentsOf: file),
			var json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
		else { return false }
		if syncedAt(json["locked"] as? String) > syncedAt(locked) { return true }
		json["locked"] = locked
		guard let updated = try? JSONSerialization.data(withJSONObject: json) else { return false }
		return (try? updated.write(to: file, options: .atomic)) != nil
	}

	/// The Secure Enclave key blob the vault keys are sealed to.
	static func lockKey() -> Data? {
		guard
			let file = Shared.folder()?.appendingPathComponent("touch-id.json"),
			let data = try? Data(contentsOf: file),
			let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
			let key = json["key"] as? String
		else { return nil }
		return Data(base64Encoded: key)
	}
}

/// Answers the messages of src/platform/ios-autofill.ts.
final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
	private let request: () -> AutofillRequest
	private let fill: (String, String) -> Void
	private let fillCode: (String) -> Void
	private let finishPasskey: (String) -> Void
	private let finishSave: () -> Void
	private let cancel: () -> Void

	init(
		request: @escaping () -> AutofillRequest, fill: @escaping (String, String) -> Void,
		fillCode: @escaping (String) -> Void, finishPasskey: @escaping (String) -> Void, finishSave: @escaping () -> Void,
		cancel: @escaping () -> Void
	) {
		self.request = request
		self.fill = fill
		self.fillCode = fillCode
		self.finishPasskey = finishPasskey
		self.finishSave = finishSave
		self.cancel = cancel
	}

	func cancelScan() {
		passkyTouchIdCancel()
	}

	func userContentController(
		_ controller: WKUserContentController, didReceive message: WKScriptMessage,
		replyHandler: @escaping (Any?, String?) -> Void
	) {
		// Only the Passky page itself may ask, never a frame or a page from elsewhere.
		guard message.frameInfo.isMainFrame, AppFiles.owns(message.frameInfo.request.url) else {
			return replyHandler(nil, "invalid")
		}
		guard let body = message.body as? [String: Any], let command = body["command"] as? String else {
			return replyHandler(nil, "invalid")
		}
		let text = { (name: String) in body[name] as? String ?? "" }

		switch command {
		case "storeGet":
			replyHandler(Shared.get(text("key")), nil)
		case "storeSet":
			do {
				try Shared.set(text("key"), text("value"))
				replyHandler(nil, nil)
			} catch {
				replyHandler(nil, "failed")
			}
		case "storeRemove":
			Shared.remove(text("key"))
			replyHandler(nil, nil)
		case "request":
			let asked = request()
			replyHandler(
				asked.passkey == nil && asked.save == nil
					? ["domain": asked.domain as Any, "label": NSNull(), "oneTimeCode": asked.oneTimeCode, "recordId": asked.recordId as Any]
					: nil, nil)
		case "fill":
			fill(text("username"), text("password"))
			replyHandler(nil, nil)
		case "fillCode":
			fillCode(text("code"))
			replyHandler(nil, nil)
		case "passkeyRequest":
			guard let passkey = request().passkey else { return replyHandler(nil, nil) }
			if let registration = passkey.registration {
				return replyHandler([
					"kind": "create", "rpId": passkey.rpId, "clientDataHash": Base64URL.encode(passkey.clientDataHash),
					"userName": registration.userName, "userHandle": Base64URL.encode(registration.userHandle),
					"algorithms": registration.algorithms, "excludeCredentials": registration.excluded.map(Base64URL.encode),
				], nil)
			}
			replyHandler([
				"kind": "get", "rpId": passkey.rpId, "clientDataHash": Base64URL.encode(passkey.clientDataHash),
				"allowCredentials": passkey.allowed.map(Base64URL.encode),
			], nil)
		case "passkeyFinish":
			finishPasskey(text("json"))
			replyHandler(nil, nil)
		case "passkeyCancel", "cancel":
			cancel()
			replyHandler(nil, nil)
		case "saveRequest":
			let asked = request()
			guard let save = asked.save, let domain = asked.domain else { return replyHandler(nil, nil) }
			replyHandler(["domain": domain, "username": save.username, "password": save.password], nil)
		case "saveDone":
			finishSave()
			replyHandler(nil, nil)
		case "copy":
			UIPasteboard.general.setItems([["public.utf8-plain-text": text("text")]], options: [
				.localOnly: true, .expirationDate: Date().addingTimeInterval(60),
			])
			replyHandler(nil, nil)
		case "clearClipboard":
			if UIPasteboard.general.string == text("expected") { UIPasteboard.general.items = [] }
			replyHandler(nil, nil)
		case "biometricStatus":
			replyHandler(status(), nil)
		case "biometricLoad":
			replyHandler(Vault.read()?.locked, nil)
		case "credentialIdentities":
			CredentialIdentities.replace(json: Data(text("json").utf8))
			replyHandler(nil, nil)
		case "biometricSave":
			replyHandler(nil, Vault.save(locked: text("locked")) ? nil : "failed")
		case "biometricUnlock":
			unlock(reason: text("reason"), replyHandler)
		case "biometricCancel":
			passkyTouchIdCancel()
			replyHandler(nil, nil)
		default:
			replyHandler(nil, "unknown command")
		}
	}

	private func status() -> [String: Any] {
		let device = passkyTouchIdStatus()
		let vault = Vault.read()
		return [
			"available": device != 0 || vault != nil,
			"enrolled": device == 2,
			"method": passkyBiometryKind() == 1 ? "ios-touch-id" : "face-id",
			"enabled": vault != nil,
			"unlockable": vault?.unlockable ?? false,
			"expiresAt": vault.map { $0.expiresAt as Any } ?? NSNull(),
		]
	}

	/// Asks for Face ID and opens the vault keys, like biometric_unlock in
	/// src-tauri/src/biometrics/macos.rs. The error names are the same.
	private func unlock(reason: String, _ reply: @escaping (Any?, String?) -> Void) {
		guard let vault = Vault.read() else { return reply(nil, "not-enabled") }
		guard vault.unlockable, let keys = vault.keys, let sealed = Data(base64Encoded: keys) else { return reply(nil, "expired") }
		guard let key = Vault.lockKey() else { return reply(nil, "invalidated") }

		DispatchQueue.global(qos: .userInitiated).async {
			var pointer: UnsafeMutablePointer<UInt8>?
			var length = 0
			let reasonBytes = Array(reason.utf8)
			let code = key.withUnsafeBytes { keyBytes in
				sealed.withUnsafeBytes { sealedBytes in
					reasonBytes.withUnsafeBufferPointer { reasonBuffer in
						passkyTouchIdOpen(
							keyBytes.bindMemory(to: UInt8.self).baseAddress, key.count,
							sealedBytes.bindMemory(to: UInt8.self).baseAddress, sealed.count,
							reasonBuffer.baseAddress, reasonBytes.count,
							&pointer, &length)
					}
				}
			}
			let opened = code == 0 && pointer != nil ? String(decoding: UnsafeBufferPointer(start: pointer, count: length), as: UTF8.self) : nil
			passkyTouchIdFree(pointer, length)
			let names: [Int32: String] = [1: "cancelled", 2: "no-match", 3: "no-fingerprints", 4: "unavailable", 5: "invalidated", 7: "busy"]
			DispatchQueue.main.async {
				if let opened = opened { reply(opened, nil) } else { reply(nil, names[code] ?? "failed") }
			}
		}
	}
}

/// The few words AutoFill shows by itself, before the Passky app is loaded.
struct Texts {
	let turnOnFaceId: String

	static var current: Texts {
		let texts = inLanguage
		// Phones with Touch ID get the same words with Touch ID in them.
		guard passkyBiometryKind() == 1 else { return texts }
		return Texts(turnOnFaceId: texts.turnOnFaceId.replacingOccurrences(of: "Face ID", with: "Touch ID"))
	}

	private static var inLanguage: Texts {
		switch Locale.preferredLanguages.first?.prefix(2) {
		case "de": return Texts(turnOnFaceId: "Öffnen Sie Passky, melden Sie sich an und aktivieren Sie in den Einstellungen das Entsperren mit Face ID, um AutoFill zu verwenden.")
		case "fr": return Texts(turnOnFaceId: "Ouvrez Passky, connectez-vous et activez le déverrouillage avec Face ID dans les réglages pour utiliser le remplissage automatique.")
		case "sl": return Texts(turnOnFaceId: "Odprite Passky, se prijavite in v nastavitvah vklopite odklepanje s Face ID, da boste lahko uporabljali samodejno izpolnjevanje.")
		default: return Texts(turnOnFaceId: "Open Passky, sign in and turn on Face ID unlock in Settings to use AutoFill.")
		}
	}
}
