import type { Entry } from "@rabbit-company/passky-api";

import { loginData } from "./login-apps.ts";

export const LOGIN_EMAIL_MAX = 100;

export interface LoginAccount {
	username: string;
	email: string;
}

export const looksLikeEmail = (value: string): boolean => /^[^\s@]+@[^\s@]+$/.test(value.trim());

/** The email a login keeps next to its username, or an empty string. A login that only has one of the two keeps it in `username`. */
export function loginEmail(entry: Pick<Entry, "kind" | "data">): string {
	if (entry.kind !== "login") return "";
	const email = loginData(entry.data).email;
	return typeof email === "string" ? email.trim().slice(0, LOGIN_EMAIL_MAX) : "";
}

/** A lone value under the name that fits it, so logins saved before there was an email field need no change. */
export function accountOf(username: string, email = ""): LoginAccount {
	if (email || !looksLikeEmail(username)) return { username, email };
	return { username: "", email: username };
}

export const loginAccount = (entry: Pick<Entry, "kind" | "data" | "username">): LoginAccount => accountOf(entry.username, loginEmail(entry));

/** Everything a website can call this login. */
export const accountNamesOf = (entry: Pick<Entry, "kind" | "data" | "username">): string[] => [entry.username, loginEmail(entry)].filter(Boolean);

/**
 * How a username and an email are stored. One of them alone goes into `username`, where every version of Passky and
 * every export finds it. Only a login with both keeps its email in `data`, next to whatever else that holds.
 */
export function withLoginAccount(data: string, { username, email }: LoginAccount): Pick<Entry, "username" | "data"> {
	const { email: _old, ...rest } = loginData(data);
	const address = email.trim();
	const both = username.trim() !== "" && address !== "" && username.trim() !== address;
	const next = both ? { ...rest, email: address } : rest;
	return { username: username.trim() ? username : address, data: Object.keys(next).length > 0 ? JSON.stringify(next) : "" };
}
