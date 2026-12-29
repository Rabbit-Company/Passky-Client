import Foundation

/// Safari starts this when the extension sends a native message. The Passky
/// extension does all its work in JavaScript and sends none, so every message
/// gets an empty answer.
class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
	func beginRequest(with context: NSExtensionContext) {
		context.completeRequest(returningItems: [NSExtensionItem()], completionHandler: nil)
	}
}
