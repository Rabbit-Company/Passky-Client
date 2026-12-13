import type { Entry } from "@rabbit-company/passky-api";

import { countryCode } from "./countries.ts";
import { loginData } from "./login-apps.ts";

export const identityFields = [
	"firstName",
	"middleName",
	"lastName",
	"email",
	"phone",
	"company",
	"address1",
	"address2",
	"city",
	"state",
	"postalCode",
	"country",
	"birthdate",
	"taxNumber",
	"nationalId",
	"passport",
	"license",
] as const;

/** How to reach someone, without the birth date and the numbers of documents. */
export const identityContact = ["email", "phone", "company", "address1", "address2", "city", "state", "postalCode", "country"] as const;

export type IdentityField = (typeof identityFields)[number];
export type IdentityData = Record<IdentityField, string>;

/** Most characters of one field. */
export const IDENTITY_FIELD_MAX = 200;

const TYPE = "identity";

export function readIdentity(data: string): IdentityData {
	const value = loginData(data);
	return Object.fromEntries(identityFields.map((field) => [field, typeof value[field] === "string" ? value[field] : ""])) as IdentityData;
}

/** A date as YYYY-MM-DD, or an empty string when it is not a real one. */
export function normalizeDate(date: string): string {
	const [, year, month, day] = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})/.exec(date) ?? [];
	if (!year) return "";
	const text = `${year}-${month!.padStart(2, "0")}-${day!.padStart(2, "0")}`;
	const time = new Date(`${text}T00:00:00Z`);
	return !Number.isNaN(time.getTime()) && time.toISOString().startsWith(text) ? text : "";
}

/** The `data` of an identity. Empty fields are left out, and `type` says what it is, see {@link withIdentityKind}. */
export function identityData(identity: Partial<IdentityData>): string {
	const value: Record<string, string> = { type: TYPE };
	for (const field of identityFields) {
		const text = (identity[field] ?? "").trim().slice(0, IDENTITY_FIELD_MAX);
		const clean = field === "country" ? countryCode(text) : field === "birthdate" ? normalizeDate(text) : text;
		if (clean) value[field] = clean;
	}
	return JSON.stringify(value);
}

/**
 * Passky 10.5 and older read identities as logins, and saved them as logins when the master password or the item
 * changed. Their data still says what they are.
 */
export function withIdentityKind<T extends Entry>(entry: T): T {
	return entry.kind === "login" && entry.data.includes(TYPE) && loginData(entry.data).type === TYPE ? { ...entry, kind: TYPE } : entry;
}

export const identityName = (identity: IdentityData): string => [identity.firstName, identity.middleName, identity.lastName].filter(Boolean).join(" ");

/** Splits a full name from a manager that keeps it in one field. */
export function splitName(name: string): Pick<IdentityData, "firstName" | "middleName" | "lastName"> {
	const words = name.trim().split(/\s+/).filter(Boolean);
	return { firstName: words[0] ?? "", middleName: words.slice(1, -1).join(" "), lastName: words.length > 1 ? words.at(-1)! : "" };
}

/** What tells identities apart in a list, such as "Ana Novak" and "Ljubljana". */
export function identitySummary(identity: IdentityData): string[] {
	const name = identityName(identity) || identity.company;
	const place = [identity.address1, identity.city].filter(Boolean).join(", ");
	return [name, place || identity.email || identity.phone].filter(Boolean);
}
