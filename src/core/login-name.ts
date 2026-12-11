import type { Entry } from "@rabbit-company/passky-api";

import { loginData } from "./login-apps.ts";
import { hostname, normalizeWebsite } from "./website.ts";

export const LOGIN_NAME_MAX = 100;

/**
 * A name on one line, with runs of spaces collapsed and cut to the longest name a login keeps. Invisible marks
 * that turn text around or hide in it are taken out, so a name from a file or a shared folder reads as what it is.
 */
export function cleanLoginName(value: string): string {
	return value
		.replace(/[\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
		.replace(/[\u0000-\u001f\u007f\s]+/g, " ")
		.trim()
		.slice(0, LOGIN_NAME_MAX)
		.trim();
}

/** The name the user gave a login, or an empty string. Only logins have one: other items keep their title in `website`. */
export function loginName(entry: Pick<Entry, "kind" | "data">): string {
	if (entry.kind !== "login") return "";
	const name = loginData(entry.data).name;
	return typeof name === "string" ? cleanLoginName(name) : "";
}

/** The login's `data` with its name set, or taken away when the name is empty. Other keys are kept. */
export function withLoginName(data: string, name: string): string {
	const { name: _old, ...rest } = loginData(data);
	const clean = cleanLoginName(name);
	const next = clean ? { ...rest, name: clean } : rest;
	return Object.keys(next).length > 0 ? JSON.stringify(next) : "";
}

/** What an item is called in lists and headings: a login's name when it has one, otherwise its website or title. */
export function entryTitle(entry: Pick<Entry, "kind" | "data" | "website">): string {
	return loginName(entry) || entry.website;
}

const asAddress = (value: string) => normalizeWebsite(value).toLowerCase();

/**
 * Whether a name is only the website written again, such as "passky.org" or "https://www.passky.org/" for
 * passky.org, as some exports fill in when a login has no title. Importers leave such names out. A name that
 * merely shares a word with the address, such as "Nextcloud" for nextcloud.example.com, is a real name and kept.
 */
export function nameRepeatsWebsite(name: string, website: string): boolean {
	const address = asAddress(name);
	if (!address) return true;

	const host = hostname(website);
	return address === asAddress(website) || (host !== null && address === host);
}
