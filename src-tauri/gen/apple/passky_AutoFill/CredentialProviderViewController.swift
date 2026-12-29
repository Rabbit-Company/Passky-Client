import AuthenticationServices
import UIKit
import WebKit

/// Passky AutoFill. iOS opens it when the user picks Passky to fill a login.
///
/// It shows the Passky app in a web view, in the mode that lists the logins
/// for one website, the same screen Android uses. The page is the app build
/// that comes with the extension (the web folder), served by AppFiles. Bridge
/// answers what the page asks of iOS. AutoFill opens the vault that the app
/// saved for Face ID unlock in the folder they share, and brings it up to date
/// with the session the app saved. It never signs in by itself.
class CredentialProviderViewController: ASCredentialProviderViewController {
	private var webView: WKWebView?
	private var bridge: Bridge?
	private var request = AutofillRequest()

	override func viewDidLoad() {
		super.viewDidLoad()
		view.backgroundColor = .systemBackground
	}

	override func prepareCredentialList(for serviceIdentifiers: [ASCredentialServiceIdentifier]) {
		start(AutofillRequest(domain: serviceIdentifiers.lazy.compactMap(AutofillRequest.domain).first))
	}

	/// A website asks for a passkey, and the user picked Passky in the list.
	override func prepareCredentialList(
		for serviceIdentifiers: [ASCredentialServiceIdentifier], requestParameters: ASPasskeyCredentialRequestParameters
	) {
		start(AutofillRequest(
			domain: requestParameters.relyingPartyIdentifier,
			passkey: PasskeyAssertion(
				rpId: requestParameters.relyingPartyIdentifier,
				clientDataHash: requestParameters.clientDataHash,
				allowed: requestParameters.allowedCredentials)))
	}

	/// A website asks for a verification code (iOS 18 and later).
	@available(iOS 18.0, *)
	override func prepareOneTimeCodeCredentialList(for serviceIdentifiers: [ASCredentialServiceIdentifier]) {
		start(AutofillRequest(domain: serviceIdentifiers.lazy.compactMap(AutofillRequest.domain).first, oneTimeCode: true))
	}

	/// The user tapped a Passky login above the keyboard. After Face ID it
	/// fills that login without showing the list.
	override func prepareInterfaceToProvideCredential(for credentialIdentity: ASPasswordCredentialIdentity) {
		start(AutofillRequest(
			domain: AutofillRequest.domain(of: credentialIdentity.serviceIdentifier), recordId: credentialIdentity.recordIdentifier))
	}

	override func prepareInterfaceToProvideCredential(for credentialRequest: ASCredentialRequest) {
		if let passkey = credentialRequest as? ASPasskeyCredentialRequest,
			let identity = passkey.credentialIdentity as? ASPasskeyCredentialIdentity {
			return start(AutofillRequest(
				domain: identity.relyingPartyIdentifier,
				passkey: PasskeyAssertion(
					rpId: identity.relyingPartyIdentifier, clientDataHash: passkey.clientDataHash, allowed: [identity.credentialID])))
		}
		if let identity = credentialRequest.credentialIdentity as? ASPasswordCredentialIdentity {
			return start(AutofillRequest(domain: AutofillRequest.domain(of: identity.serviceIdentifier), recordId: identity.recordIdentifier))
		}
		start(AutofillRequest())
	}

	/// A website wants to create a passkey and the user picked Passky to keep it.
	override func prepareInterface(forPasskeyRegistration registrationRequest: ASCredentialRequest) {
		guard
			let passkey = registrationRequest as? ASPasskeyCredentialRequest,
			let identity = passkey.credentialIdentity as? ASPasskeyCredentialIdentity
		else {
			return extensionContext.cancelRequest(withError: NSError(domain: ASExtensionErrorDomain, code: ASExtensionError.failed.rawValue))
		}
		var excluded: [Data] = []
		if #available(iOS 18.0, *) { excluded = passkey.excludedCredentials?.map(\.credentialID) ?? [] }
		start(AutofillRequest(
			domain: identity.relyingPartyIdentifier,
			passkey: PasskeyAssertion(
				rpId: identity.relyingPartyIdentifier, clientDataHash: passkey.clientDataHash, allowed: [],
				registration: PasskeyRegistration(
					userName: identity.userName, userHandle: identity.userHandle,
					algorithms: passkey.supportedAlgorithms.map(\.rawValue), excluded: excluded))))
	}

	/// iOS offers to keep a login in Passky (iOS 26.2 and later). Saving needs
	/// the vault open, so Passky asks to be shown, except for a suggested
	/// password in a form that is not sent yet: iOS asks again once it is.
	@available(iOS 26.2, *)
	override func performWithoutUserInteractionIfPossible(savePasswordRequest: ASSavePasswordRequest) {
		if savePasswordRequest.event == .generatedPasswordFilled {
			return extensionContext.completeSavePasswordRequest(completionHandler: nil)
		}
		extensionContext.cancelRequest(withError: NSError(domain: ASExtensionErrorDomain, code: ASExtensionError.userInteractionRequired.rawValue))
	}

	@available(iOS 26.2, *)
	override func prepareInterface(for savePasswordRequest: ASSavePasswordRequest) {
		let credential = savePasswordRequest.credential
		guard savePasswordRequest.event != .generatedPasswordFilled, !credential.password.isEmpty else {
			return extensionContext.completeSavePasswordRequest(completionHandler: nil)
		}
		start(AutofillRequest(
			domain: AutofillRequest.domain(of: savePasswordRequest.serviceIdentifier),
			save: SaveLogin(username: credential.user, password: credential.password)))
	}

	/// Strong passwords for a sign-up form, made without showing Passky.
	@available(iOS 26.2, *)
	override func performWithoutUserInteraction(generatePasswordsRequest: ASGeneratePasswordsRequest) {
		extensionContext.completeGeneratePasswordRequest(results: generated(for: generatePasswordsRequest), completionHandler: nil)
	}

	@available(iOS 26.2, *)
	override func prepareInterface(for generatePasswordsRequest: ASGeneratePasswordsRequest) {
		extensionContext.completeGeneratePasswordRequest(results: generated(for: generatePasswordsRequest), completionHandler: nil)
	}

	@available(iOS 26.2, *)
	private func generated(for request: ASGeneratePasswordsRequest) -> [ASGeneratedPassword] {
		let rules = PasswordRules(request.passwordFieldPasswordRules ?? request.passwordRulesFromQuirks)
		let settings = GeneratorSettings.current()
		return [
			Generator.strong(rules, settings).map { ASGeneratedPassword(kind: .strong, value: $0) },
			Generator.alphanumeric(rules, settings).map { ASGeneratedPassword(kind: .alphanumeric, value: $0) },
		].compactMap { $0 }
	}

	override func provideCredentialWithoutUserInteraction(for credentialRequest: ASCredentialRequest) {
		extensionContext.cancelRequest(withError: NSError(domain: ASExtensionErrorDomain, code: ASExtensionError.userInteractionRequired.rawValue))
	}

	/// Filling without showing anything would need the vault open, and it
	/// never is without Face ID, so iOS shows the Passky screen instead.
	override func provideCredentialWithoutUserInteraction(for credentialIdentity: ASPasswordCredentialIdentity) {
		extensionContext.cancelRequest(withError: NSError(domain: ASExtensionErrorDomain, code: ASExtensionError.userInteractionRequired.rawValue))
	}

	private func start(_ request: AutofillRequest) {
		self.request = request
		guard webView == nil else { return }
		addCancelBar()
		guard Shared.folder() != nil, Vault.read() != nil else { return showMessage(Texts.current.turnOnFaceId) }
		guard request.domain != nil else { return cancel() }
		showPasskyApp()
	}

	@objc private func cancel() {
		bridge?.cancelScan()
		extensionContext.cancelRequest(withError: NSError(domain: ASExtensionErrorDomain, code: ASExtensionError.userCanceled.rawValue))
	}

	private func fill(username: String, password: String) {
		extensionContext.completeRequest(withSelectedCredential: ASPasswordCredential(user: username, password: password), completionHandler: nil)
	}

	private func fill(code: String) {
		if #available(iOS 18.0, *) {
			extensionContext.completeOneTimeCodeRequest(using: ASOneTimeCodeCredential(code: code), completionHandler: nil)
		}
	}

	/// The login is in Passky now, so iOS lists it for the website right away.
	private func finishSave() {
		guard let save = request.save, let domain = request.domain else { return cancel() }
		ASCredentialIdentityStore.shared.saveCredentialIdentities([
			ASPasswordCredentialIdentity(
				serviceIdentifier: ASCredentialServiceIdentifier(identifier: domain, type: .domain), user: save.username, recordIdentifier: nil),
		]) { _, _ in }
		if #available(iOS 26.2, *) {
			extensionContext.completeSavePasswordRequest(completionHandler: nil)
		}
	}

	/// Hands iOS the passkey that src/core/passkey.ts created or signed with.
	private func finishPasskey(json: String) {
		guard
			let passkey = request.passkey,
			let data = json.data(using: .utf8),
			let answer = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
			let response = answer["response"] as? [String: Any],
			let credentialID = Base64URL.decode(answer["rawId"] as? String)
		else { return cancel() }

		if let registration = passkey.registration {
			guard let attestation = Base64URL.decode(response["attestationObject"] as? String) else { return cancel() }
			// iOS lists the new passkey for this website right away. The app
			// replaces the whole list with the vault the next time it opens.
			ASCredentialIdentityStore.shared.saveCredentialIdentities([
				ASPasskeyCredentialIdentity(
					relyingPartyIdentifier: passkey.rpId, userName: registration.userName, credentialID: credentialID,
					userHandle: registration.userHandle, recordIdentifier: nil),
			]) { _, _ in }
			return extensionContext.completeRegistrationRequest(
				using: ASPasskeyRegistrationCredential(
					relyingParty: passkey.rpId, clientDataHash: passkey.clientDataHash, credentialID: credentialID,
					attestationObject: attestation),
				completionHandler: nil)
		}

		guard
			let authenticatorData = Base64URL.decode(response["authenticatorData"] as? String),
			let signature = Base64URL.decode(response["signature"] as? String),
			let userHandle = Base64URL.decode(response["userHandle"] as? String)
		else { return cancel() }

		extensionContext.completeAssertionRequest(
			using: ASPasskeyAssertionCredential(
				userHandle: userHandle, relyingParty: passkey.rpId, signature: signature,
				clientDataHash: passkey.clientDataHash, authenticatorData: authenticatorData, credentialID: credentialID),
			completionHandler: nil)
	}

	private func addCancelBar() {
		let bar = UINavigationBar()
		let item = UINavigationItem(title: request.domain ?? "Passky")
		item.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .cancel, target: self, action: #selector(cancel))
		bar.setItems([item], animated: false)
		bar.translatesAutoresizingMaskIntoConstraints = false
		view.addSubview(bar)
		NSLayoutConstraint.activate([
			bar.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
			bar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
			bar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
		])
	}

	private func below(_ content: UIView) {
		content.translatesAutoresizingMaskIntoConstraints = false
		view.addSubview(content)
		let bar = view.subviews.first { $0 is UINavigationBar }
		NSLayoutConstraint.activate([
			content.topAnchor.constraint(equalTo: bar?.bottomAnchor ?? view.safeAreaLayoutGuide.topAnchor),
			content.leadingAnchor.constraint(equalTo: view.leadingAnchor),
			content.trailingAnchor.constraint(equalTo: view.trailingAnchor),
			content.bottomAnchor.constraint(equalTo: view.bottomAnchor),
		])
	}

	private func showMessage(_ text: String) {
		let label = UILabel()
		label.text = text
		label.numberOfLines = 0
		label.textAlignment = .center
		label.font = .preferredFont(forTextStyle: .body)
		label.adjustsFontForContentSizeCategory = true
		label.textColor = .secondaryLabel
		let holder = UIView()
		holder.addSubview(label)
		label.translatesAutoresizingMaskIntoConstraints = false
		NSLayoutConstraint.activate([
			label.centerYAnchor.constraint(equalTo: holder.centerYAnchor),
			label.leadingAnchor.constraint(equalTo: holder.layoutMarginsGuide.leadingAnchor, constant: 16),
			label.trailingAnchor.constraint(equalTo: holder.layoutMarginsGuide.trailingAnchor, constant: -16),
		])
		below(holder)
	}

	private func showPasskyApp() {
		let bridge = Bridge(
			request: { [weak self] in self?.request ?? AutofillRequest() },
			fill: { [weak self] username, password in self?.fill(username: username, password: password) },
			fillCode: { [weak self] code in self?.fill(code: code) },
			finishPasskey: { [weak self] json in self?.finishPasskey(json: json) },
			finishSave: { [weak self] in self?.finishSave() },
			cancel: { [weak self] in self?.cancel() }
		)
		self.bridge = bridge

		let configuration = WKWebViewConfiguration()
		configuration.setURLSchemeHandler(AppFiles(), forURLScheme: AppFiles.scheme)
		configuration.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "passkyAutofill")
		configuration.websiteDataStore = .nonPersistent()

		let webView = WKWebView(frame: .zero, configuration: configuration)
		webView.isOpaque = false
		webView.backgroundColor = .systemBackground
		webView.scrollView.bounces = false
		webView.allowsLinkPreview = false
		#if DEBUG
			if #available(iOS 16.4, *) { webView.isInspectable = true }
		#endif
		webView.navigationDelegate = self
		self.webView = webView
		below(webView)

		// The page brings the vault up to date with the session the app saved,
		// and src/platform/ios-autofill.ts refuses to start a new one.
		webView.load(URLRequest(url: AppFiles.start))
	}
}

/// The web view stays on the Passky page, so no other page ever reaches the
/// bridge and the vault behind it.
extension CredentialProviderViewController: WKNavigationDelegate {
	func webView(
		_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
		decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
	) {
		decisionHandler(AppFiles.owns(navigationAction.request.url) ? .allow : .cancel)
	}
}

/// A passkey sign-in or a new passkey iOS asked for.
struct PasskeyAssertion {
	let rpId: String
	let clientDataHash: Data
	let allowed: [Data]
	var registration: PasskeyRegistration? = nil
}

/// A login iOS offers to keep in Passky.
struct SaveLogin {
	let username: String
	let password: String
}

/// The account a website wants a new passkey for.
struct PasskeyRegistration {
	let userName: String
	let userHandle: Data
	let algorithms: [Int]
	let excluded: [Data]
}

/// What iOS asked for: a login, a verification code or a passkey, and the
/// website that wants it.
struct AutofillRequest {
	var domain: String? = nil
	/// The login tapped among the suggestions, as Passky saved it in the list of logins iOS knows.
	var recordId: String? = nil
	var oneTimeCode = false
	var passkey: PasskeyAssertion? = nil
	var save: SaveLogin? = nil

	static func domain(of identifier: ASCredentialServiceIdentifier) -> String? {
		switch identifier.type {
		case .domain:
			return identifier.identifier.isEmpty ? nil : identifier.identifier.lowercased()
		case .URL:
			return URL(string: identifier.identifier)?.host?.lowercased()
		default:
			// An app (iOS 26.2 and later) names no website.
			return nil
		}
	}
}

/// Website updates about passkeys (the WebAuthn signal methods). iOS sends them
/// in the background, where the vault is closed, because it never opens without
/// Face ID. So they are only noted in the shared folder, and the app applies them
/// the next time the vault opens (src/core/passkey-signals.ts). iOS checked that
/// the website or app may speak for the relying party. The notes hold no secret.
extension CredentialProviderViewController {
	override func reportPublicKeyCredentialUpdate(forRelyingParty relyingParty: String, userHandle: Data, newName: String) {
		SignalNotes.add("user", ["rpId": relyingParty, "userId": Base64URL.encode(userHandle), "name": newName])
	}

	override func reportUnknownPublicKeyCredential(forRelyingParty relyingParty: String, credentialID: Data) {
		SignalNotes.add("unknown", ["rpId": relyingParty, "credentialId": Base64URL.encode(credentialID)])
	}

	override func reportAllAcceptedPublicKeyCredentials(
		forRelyingParty relyingParty: String, userHandle: Data, acceptedCredentialIDs: [Data]
	) {
		SignalNotes.add("accepted", [
			"rpId": relyingParty, "userId": Base64URL.encode(userHandle),
			"allAcceptedCredentialIds": acceptedCredentialIDs.map(Base64URL.encode),
		])
	}
}

enum SignalNotes {
	static let key = "passkey-signals"
	/// Matches SIGNAL_QUEUE_MAX in src/core/passkey-signals.ts. The oldest go first.
	static let max = 200
	private static let lock = NSLock()

	static func add(_ type: String, _ options: [String: Any]) {
		lock.lock()
		defer { lock.unlock() }
		var notes = (Shared.get(key).flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) } as? [Any]) ?? []
		notes.append(["type": type, "options": options, "at": (Date().timeIntervalSince1970 * 1000).rounded()])
		guard let data = try? JSONSerialization.data(withJSONObject: Array(notes.suffix(max))),
			let text = String(data: data, encoding: .utf8)
		else { return }
		try? Shared.set(key, text)
	}
}

enum Base64URL {
	static func encode(_ data: Data) -> String {
		data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
			.replacingOccurrences(of: "=", with: "")
	}

	static func decode(_ text: String?) -> Data? {
		guard let text = text else { return nil }
		var base64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
		base64 += String(repeating: "=", count: (4 - base64.count % 4) % 4)
		return Data(base64Encoded: base64)
	}
}
