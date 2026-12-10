import type { Entry } from "@rabbit-company/passky-api";

import { loginData } from "./login-apps.ts";
import { siteDomain } from "./site-domain.ts";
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

const comparable = (value: string) =>
	value
		.normalize("NFD")
		.replace(/\p{Mn}/gu, "")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]/gu, "");

/**
 * Whether a name only repeats the website, such as "Passky" for vault.passky.org or "passky.org" for
 * https://passky.org. Importers leave such names out so the list does not show the same thing twice.
 */
export function nameRepeatsWebsite(name: string, website: string): boolean {
	const keys = [comparable(name), comparable(normalizeWebsite(name))];
	if (!keys[0]) return true;

	const candidates = [normalizeWebsite(website)];
	const host = hostname(website);
	if (host && !/^[\d.]+$/.test(host)) {
		const domain = siteDomain(host);
		candidates.push(host, domain, domain.split(".")[0]!, host.split(".")[0]!);
	}

	return candidates.some((candidate) => keys.includes(comparable(candidate)));
}
