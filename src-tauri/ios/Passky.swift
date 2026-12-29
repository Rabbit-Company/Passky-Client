// What Passky needs from iOS around its web view: a page that behaves like an
// app, text that follows the system text size, a theme for the system parts
// (status bar, Face ID, file picker), saving exports to Files and the list of
// logins and passkeys iOS suggests for Passky.
//
// Rust calls these functions on the main thread, inside with_webview.

import Foundation
import UIKit
import WebKit

/// The body text size iOS uses at the default text size setting.
private let defaultBodySize: CGFloat = 17
private var textSizeObserver: NSObjectProtocol?
private var exporter: Exporter?

private func webView(_ pointer: UnsafeMutableRawPointer?) -> WKWebView? {
	guard let pointer = pointer else { return nil }
	return Unmanaged<WKWebView>.fromOpaque(pointer).takeUnretainedValue()
}

/// The text size the user picked in Settings, as a percentage of the default.
private func textSizePercent() -> Int {
	let body = UIFont.preferredFont(forTextStyle: .body).pointSize
	let percent = Int((body / defaultBodySize * 100).rounded())
	return min(max(percent, 80), 200)
}

private func applyTextSize(_ view: WKWebView) {
	let script = "document.documentElement.style.setProperty('-webkit-text-size-adjust', '\(textSizePercent())%')"
	view.evaluateJavaScript(script, completionHandler: nil)
}

/// Turns off the browser habits that do not belong in an app: the whole page
/// bouncing past its edges and the link previews on a long press. Then
/// follows the system text size, now and whenever it changes.
@_cdecl("passky_ios_setup")
public func passkyIosSetup(_ pointer: UnsafeMutableRawPointer?) {
	guard let view = webView(pointer) else { return }
	view.scrollView.bounces = false
	view.scrollView.alwaysBounceVertical = false
	view.allowsLinkPreview = false
	applyTextSize(view)

	if let observer = textSizeObserver { NotificationCenter.default.removeObserver(observer) }
	textSizeObserver = NotificationCenter.default.addObserver(
		forName: UIContentSizeCategory.didChangeNotification, object: nil, queue: .main
	) { [weak view] _ in
		if let view = view { applyTextSize(view) }
	}
}

/// 0 follows the system, 1 is light and 2 is dark. The status bar text, the
/// Face ID prompt and the file picker follow the theme of the window.
@_cdecl("passky_ios_theme")
public func passkyIosTheme(_ pointer: UnsafeMutableRawPointer?, _ theme: Int32) {
	guard let window = webView(pointer)?.window else { return }
	switch theme {
	case 1: window.overrideUserInterfaceStyle = .light
	case 2: window.overrideUserInterfaceStyle = .dark
	default: window.overrideUserInterfaceStyle = .unspecified
	}
}

private final class Exporter: NSObject, UIDocumentPickerDelegate {
	private let file: URL
	private let done: (Int32) -> Void

	init(file: URL, done: @escaping (Int32) -> Void) {
		self.file = file
		self.done = done
	}

	private func finish(_ outcome: Int32) {
		try? FileManager.default.removeItem(at: file)
		exporter = nil
		done(outcome)
	}

	func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
		finish(urls.isEmpty ? 0 : 1)
	}

	func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
		finish(0)
	}
}

/// Lets the user save the file at `path` with the Files picker. The picker
/// saves a copy and the file at `path` is removed afterwards. Calls `done`
/// once with 1 when it was saved, 0 when the user cancelled and -1 when the
/// picker could not be shown.
@_cdecl("passky_ios_save_file")
public func passkyIosSaveFile(
	_ controllerPointer: UnsafeMutableRawPointer?,
	_ path: UnsafePointer<UInt8>?, _ pathLength: Int,
	_ context: UnsafeMutableRawPointer?,
	_ done: @escaping @convention(c) (UnsafeMutableRawPointer?, Int32) -> Void
) {
	guard
		let controllerPointer = controllerPointer, let path = path, exporter == nil
	else { return done(context, -1) }
	let file = URL(fileURLWithPath: String(decoding: UnsafeBufferPointer(start: path, count: pathLength), as: UTF8.self))
	var top = Unmanaged<UIViewController>.fromOpaque(controllerPointer).takeUnretainedValue()
	while let presented = top.presentedViewController { top = presented }

	let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
	let delegate = Exporter(file: file) { outcome in done(context, outcome) }
	exporter = delegate
	picker.delegate = delegate
	top.present(picker, animated: true)
}

/// The App Group that the app and its AutoFill extension share.
private let appGroup = "group.com.rabbitcompany.passky"

/// Writes the path of the folder the app shares with its AutoFill extension
/// into `buffer` and gives back its length, or 0 when there is no such folder
/// or the path does not fit.
@_cdecl("passky_ios_group_folder")
public func passkyIosGroupFolder(_ buffer: UnsafeMutablePointer<UInt8>?, _ capacity: Int) -> Int {
	guard
		let buffer = buffer,
		var folder = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)
	else { return 0 }
	// The folder holds the session and the locked vault, so it stays out of
	// device backups. Without the Secure Enclave of this phone the vault keys
	// would not open anyway, but the session would.
	var values = URLResourceValues()
	values.isExcludedFromBackup = true
	try? folder.setResourceValues(values)
	let path = Array(folder.path.utf8)
	guard path.count <= capacity else { return 0 }
	path.withUnsafeBufferPointer { buffer.update(from: $0.baseAddress!, count: path.count) }
	return path.count
}

/// Copies a secret. It is not sent to the person's other devices, and iOS takes it off the clipboard by itself after
/// `seconds`, also while Passky is suspended and its own timer does not run. Without a time it stays until replaced.
@_cdecl("passky_ios_copy_secret")
public func passkyIosCopySecret(_ text: UnsafePointer<UInt8>?, _ length: Int, _ seconds: Double) {
	guard let text = text else { return }
	let secret = String(decoding: UnsafeBufferPointer(start: text, count: length), as: UTF8.self)
	var options: [UIPasteboard.OptionsKey: Any] = [.localOnly: true]
	if seconds > 0 { options[.expirationDate] = Date().addingTimeInterval(seconds) }
	UIPasteboard.general.setItems([["public.utf8-plain-text": secret]], options: options)
}

/// Replaces the logins and passkeys iOS suggests for Passky, see
/// CredentialIdentities.swift.
@_cdecl("passky_ios_credential_identities")
public func passkyIosCredentialIdentities(_ json: UnsafePointer<UInt8>?, _ length: Int) {
	guard let json = json else { return }
	CredentialIdentities.replace(json: Data(bytes: json, count: length))
}
