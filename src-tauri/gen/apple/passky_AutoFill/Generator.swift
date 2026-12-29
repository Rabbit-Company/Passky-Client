import Foundation

/// Strong passwords for sign-up forms, which iOS asks AutoFill for without
/// showing it. They follow the rules the website gives in Apple's password
/// rules format (https://developer.apple.com/password-rules/), and the Passky
/// generator settings where the website sets no rules.
struct PasswordRules {
	static let upper = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZ")
	static let lower = Set("abcdefghijklmnopqrstuvwxyz")
	static let digit = Set("0123456789")
	/// The special characters of the format, without the space.
	static let special = Set("-~!@#$%^&*_+=`|(){}[:;\"'<>,.?]/\\")

	var required: [Set<Character>] = []
	var allowed: Set<Character> = []
	var minLength: Int?
	var maxLength: Int?
	var maxConsecutive: Int?

	init(_ text: String?) {
		for rule in Self.split(text ?? "") {
			guard let colon = rule.firstIndex(of: ":") else { continue }
			let name = rule[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
			let value = String(rule[rule.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
			switch name {
			case "required":
				let set = Self.characters(value)
				if !set.isEmpty { required.append(set) }
			case "allowed":
				allowed.formUnion(Self.characters(value))
			case "minlength":
				minLength = Int(value)
			case "maxlength":
				maxLength = Int(value)
			case "max-consecutive":
				maxConsecutive = Int(value)
			default:
				continue
			}
		}
	}

	var isEmpty: Bool { required.isEmpty && allowed.isEmpty }

	/// Rules end at a semicolon, except inside a [custom set].
	private static func split(_ text: String) -> [String] {
		var rules: [String] = []
		var current = ""
		var inSet = false
		for character in text {
			if character == "[" { inSet = true }
			if character == "]" { inSet = false }
			if character == ";" && !inSet {
				rules.append(current)
				current = ""
			} else {
				current.append(character)
			}
		}
		rules.append(current)
		return rules
	}

	/// The characters of a list like `upper, digit, [-_]`.
	private static func characters(_ value: String) -> Set<Character> {
		var result = Set<Character>()
		var rest = Substring(value)
		while let start = rest.firstIndex(where: { !$0.isWhitespace && $0 != "," }) {
			rest = rest[start...]
			if rest.first == "[" {
				// A ] right after the [ belongs to the set, so the set ends at the next one.
				let body = rest.dropFirst()
				guard let close = body.dropFirst().firstIndex(of: "]") ?? body.firstIndex(of: "]") else { break }
				result.formUnion(body[..<close].filter { $0.isASCII && !$0.isWhitespace })
				rest = rest[rest.index(after: close)...]
				continue
			}
			let word = rest.prefix { !$0.isWhitespace && $0 != "," }
			switch word.lowercased() {
			case "upper": result.formUnion(upper)
			case "lower": result.formUnion(lower)
			case "digit": result.formUnion(digit)
			case "special": result.formUnion(special)
			case "ascii-printable", "unicode": result.formUnion(upper.union(lower).union(digit).union(special))
			default: break
			}
			rest = rest[word.endIndex...]
		}
		return result
	}
}

/// The Passky generator settings, which the app keeps in the shared folder.
struct GeneratorSettings {
	var length = 24
	var uppercase = true
	var numbers = true
	var symbols = true

	static func current() -> GeneratorSettings {
		var settings = GeneratorSettings()
		guard
			let text = Shared.get("settings"),
			let json = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
			let generator = json["generator"] as? [String: Any]
		else { return settings }
		if let length = generator["length"] as? Int, (8...100).contains(length) { settings.length = length }
		if let uppercase = generator["uppercase"] as? Bool { settings.uppercase = uppercase }
		if let numbers = generator["numbers"] as? Bool { settings.numbers = numbers }
		if let symbols = generator["symbols"] as? Bool { settings.symbols = symbols }
		return settings
	}
}

enum Generator {
	/// A password with every kind of character the rules allow, or nil when
	/// the rules leave nothing to choose from.
	static func strong(_ rules: PasswordRules, _ settings: GeneratorSettings) -> String? {
		if rules.isEmpty {
			var required = [PasswordRules.lower]
			if settings.uppercase { required.append(PasswordRules.upper) }
			if settings.numbers { required.append(PasswordRules.digit) }
			if settings.symbols { required.append(PasswordRules.special) }
			return generate(required: required, pool: required.reduce(into: Set()) { $0.formUnion($1) }, rules, settings)
		}
		return generate(required: rules.required, pool: rules.allowed.union(rules.required.reduce(into: Set()) { $0.formUnion($1) }), rules, settings)
	}

	/// The same without special characters, for websites that take only
	/// letters and digits well. Nil when the website requires a special one.
	static func alphanumeric(_ rules: PasswordRules, _ settings: GeneratorSettings) -> String? {
		let plain = PasswordRules.upper.union(PasswordRules.lower).union(PasswordRules.digit)
		if rules.required.contains(where: { $0.isDisjoint(with: plain) }) { return nil }
		let required = rules.isEmpty ? [PasswordRules.lower, PasswordRules.upper, PasswordRules.digit] : rules.required.map { $0.intersection(plain) }
		let pool = rules.isEmpty ? plain : rules.allowed.union(rules.required.reduce(into: Set()) { $0.formUnion($1) }).intersection(plain)
		return generate(required: required, pool: pool, rules, settings)
	}

	private static func generate(required: [Set<Character>], pool: Set<Character>, _ rules: PasswordRules, _ settings: GeneratorSettings) -> String? {
		let characters = Array(pool)
		guard !characters.isEmpty else { return nil }
		let shortest = max(rules.minLength ?? 8, required.count, 1)
		let longest = max(rules.maxLength ?? 100, shortest)
		let length = min(max(settings.length, shortest), longest)
		let sets = required.map(Array.init)

		for _ in 0..<200 {
			var password = (0..<length).map { _ in characters.randomElement()! }
			// Every required kind gets a place of its own, so none overwrites another.
			var places = Array(0..<length).shuffled()
			for set in sets where !set.isEmpty && !password.contains(where: { Set(set).contains($0) }) {
				guard let place = places.popLast() else { break }
				password[place] = set.randomElement()!
			}
			if let limit = rules.maxConsecutive, limit > 0, hasRun(password, longerThan: limit) { continue }
			if sets.allSatisfy({ set in set.isEmpty || password.contains(where: { Set(set).contains($0) }) }) {
				return String(password)
			}
		}
		return nil
	}

	private static func hasRun(_ password: [Character], longerThan limit: Int) -> Bool {
		var run = 1
		for index in password.indices.dropFirst() {
			run = password[index] == password[index - 1] ? run + 1 : 1
			if run > limit { return true }
		}
		return false
	}
}
