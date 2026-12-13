import type { IdentityFill } from "../platform/fill-identity.ts";
import { countryAliases, countryThreeLetters } from "./countries.ts";
import { identityContact, readIdentity } from "./identities.ts";

/** Everything a website may get from an identity. A field that is not listed here, such as a tax or passport number, never leaves Passky this way. */
const fillable = ["firstName", "middleName", "lastName", "birthdate", ...identityContact] as const;

export function identityFill(data: string): IdentityFill {
	const identity = readIdentity(data);
	const shown = Object.fromEntries(fillable.map((field) => [field, identity[field]])) as Record<(typeof fillable)[number], string>;
	return { ...shown, countryNames: [countryThreeLetters(shown.country), ...countryAliases(shown.country)].filter(Boolean) };
}
