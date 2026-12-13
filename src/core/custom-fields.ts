import type { Entry } from "@rabbit-company/passky-api";

import { normalizeDate } from "./identities.ts";
import { loginData } from "./login-apps.ts";

/** A field people add to an item themselves. It is kept in the `fields` of the item's `data`, next to whatever else that holds. */
export interface CustomField {
	name: string;
	value: string;
	/** Shown as dots until asked for, and left out of the search. */
	hidden: boolean;
	/** What the value is entered as. A single line of text when it is left out, and YYYY-MM-DD for a date. */
	type?: "multiline" | "date";
}

export const FIELD_NAME_MAX = 100;
export const FIELD_VALUE_MAX = 5000;

export const isDate = (value: string): boolean => value !== "" && normalizeDate(value) === value;

function typeOf(type: unknown, value: string): Pick<CustomField, "type"> {
	if (type === "date" && (value === "" || isDate(value))) return { type };
	// A single line would lose the others.
	return type === "multiline" || /[\r\n]/.test(value) ? { type: "multiline" } : {};
}

export function customFields(data: string): CustomField[] {
	const { fields } = loginData(data);
	return (Array.isArray(fields) ? (fields as unknown[]) : []).flatMap((item) => {
		const field = item as Partial<Record<keyof CustomField, unknown>> | null;
		if (typeof field?.name !== "string" || typeof field.value !== "string") return [];
		return [{ name: field.name, value: field.value, hidden: field.hidden === true, ...typeOf(field.type, field.value) }];
	});
}

/** The `data` with these fields instead of the ones it had. Everything else in it is kept. */
export function withCustomFields(data: string, fields: readonly CustomField[]): string {
	const { fields: old, ...rest } = loginData(data);
	if (fields.length === 0 && old === undefined) return data;
	const saved = fields.map(({ name, value, hidden, type }) => ({ name, value, ...(hidden ? { hidden } : {}), ...(type ? { type } : {}) }));
	const next = saved.length > 0 ? { ...rest, fields: saved } : rest;
	return Object.keys(next).length > 0 ? JSON.stringify(next) : "";
}

/** Moves the fields of an item into its note, for files and servers that have no place for them. */
export function fieldsInNote<T extends Pick<Entry, "message" | "data">>(entry: T): T {
	const fields = customFields(entry.data);
	if (fields.length === 0) return entry;
	const lines = fields.filter(({ value }) => value).map(({ name, value }) => `${name}: ${value}`);
	return { ...entry, message: [entry.message, ...lines].filter((part) => part.trim()).join("\n"), data: withCustomFields(entry.data, []) };
}

/** Whether a name from another manager sounds like a secret, for files that do not say which fields to hide. */
export const soundsSecret = (name: string): boolean =>
	/pass(word|phrase|code|wd)|passwor[dt]|\bpin\b|pin ?code|secret|\bcvv\b|\bcvc\b|private ?key|api ?key|\btoken\b|security (code|answer)|(?:recovery|backup|one[ -]?time|2fa) codes?|geheim|geslo|mot de passe/i.test(
		name,
	);
