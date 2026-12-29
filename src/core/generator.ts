import PasswordGenerator from "@rabbit-company/password-generator";
import { generatePassphrase, passphraseEntropy } from "@rabbit-company/passphrase-generator";

/** The characters of a random password. */
export interface PasswordOptions {
	length: number;
	uppercase: boolean;
	numbers: boolean;
	symbols: boolean;
}

export type GeneratorKind = "password" | "passphrase";

export const passphraseSeparators = ["-", ".", "_", " ", ""] as const;
export type PassphraseSeparator = (typeof passphraseSeparators)[number];

/** The generator settings. Both kinds keep their own choices, so switching between them loses nothing. */
export interface GeneratorOptions extends PasswordOptions {
	kind: GeneratorKind;
	words: number;
	separator: PassphraseSeparator;
	capitalize: boolean;
	wordNumber: boolean;
}

export const generatorLimits = { min: 8, max: 100 } as const;

/**
 * Password fields take 100 characters. The longest EFF word has 9 letters, so 10 words with separators and the digit
 * always fit, and give 129 bits, far more than any account needs.
 */
export const passphraseLimits = { min: 3, max: 10 } as const;

export const defaultGeneratorOptions: GeneratorOptions = {
	kind: "password",
	length: 24,
	uppercase: true,
	numbers: true,
	symbols: true,
	words: 6,
	separator: "-",
	capitalize: true,
	wordNumber: true,
};

export function generatePassword(options: PasswordOptions = defaultGeneratorOptions): string {
	const length = Math.min(generatorLimits.max, Math.max(generatorLimits.min, Math.round(options.length)));

	// The generator replaces characters at random, so one kind can overwrite the last one of another. Websites often ask for every kind.
	const complete = (password: string) =>
		/[a-z]/.test(password) &&
		(!options.uppercase || /[A-Z]/.test(password)) &&
		(!options.numbers || /\d/.test(password)) &&
		(!options.symbols || /[^a-z\d]/i.test(password));
	let password: string;
	do password = PasswordGenerator.generate(length, options.uppercase, options.numbers, options.symbols);
	while (!complete(password));
	return password;
}

function passphraseOptions(options: GeneratorOptions) {
	return {
		words: Math.min(passphraseLimits.max, Math.max(passphraseLimits.min, Math.round(options.words))),
		separator: options.separator,
		capitalize: options.capitalize,
		number: options.wordNumber,
	};
}

/** A password or a passphrase, whichever the settings ask for. */
export function generateSecret(options: GeneratorOptions = defaultGeneratorOptions): string {
	return options.kind === "passphrase" ? generatePassphrase(passphraseOptions(options)) : generatePassword(options);
}

/**
 * The exact strength in bits of a passphrase from these settings. Estimates from the characters alone see a long
 * passphrase as far stronger than it is, because they do not know it is made of words. Random passwords have no such
 * gap, so they get `null` and the usual estimate.
 */
export function generatedStrength(options: GeneratorOptions): number | null {
	return options.kind === "passphrase" ? passphraseEntropy(passphraseOptions(options)) : null;
}

/**
 * A password or passphrase for a website that accepts at most `maxLength` characters. A passphrase that is too long is
 * replaced by a password. Drawing passphrases again until a short one comes up would favour short words, which makes
 * them weaker than their strength says.
 */
export function generateForLimit(options: GeneratorOptions, maxLength: number): { value: string; strength: number | null; passwordInstead: boolean } {
	if (options.kind === "passphrase") {
		const value = generateSecret(options);
		if (value.length <= maxLength) return { value, strength: generatedStrength(options), passwordInstead: false };
		return { value: generatePassword({ ...options, length: Math.min(options.length, maxLength) }).slice(0, maxLength), strength: null, passwordInstead: true };
	}
	return { value: generatePassword(options).slice(0, maxLength), strength: null, passwordInstead: false };
}
