import PasswordGenerator from "@rabbit-company/password-generator";

export interface GeneratorOptions {
	length: number;
	uppercase: boolean;
	numbers: boolean;
	symbols: boolean;
}

export const generatorLimits = { min: 8, max: 100 } as const;

export const defaultGeneratorOptions: GeneratorOptions = {
	length: 24,
	uppercase: true,
	numbers: true,
	symbols: true,
};

export function generatePassword(options: GeneratorOptions = defaultGeneratorOptions): string {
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
