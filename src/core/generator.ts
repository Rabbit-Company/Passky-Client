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

export function generatePassword(
  options: GeneratorOptions = defaultGeneratorOptions,
): string {
  const length = Math.min(
    generatorLimits.max,
    Math.max(generatorLimits.min, Math.round(options.length)),
  );

  return PasswordGenerator.generate(
    length,
    options.uppercase,
    options.numbers,
    options.symbols,
  );
}
