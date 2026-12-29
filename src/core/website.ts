import { isKnownTld } from "./public-suffix.ts";

export function normalizeWebsite(value: string): string {
	let website = value
		.trim()
		.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
		.replace(/^www\./i, "");

	while (website.endsWith("/")) website = website.slice(0, -1);

	return website.replace(/\s+/g, "-");
}

/**
 * The host name of a saved website, or null when it is not one. Besides names with a top-level domain and IP addresses,
 * this is localhost, so logins for a site running on this computer are filled too.
 */
export function hostname(website: string): string | null {
	const candidate = normalizeWebsite(website).split(/[/?#]/, 1)[0]!.toLowerCase();
	const host = candidate.replace(/:\d+$/, "");

	return host === "localhost" || /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)
		? host
		: null;
}

export function websiteUrl(website: string): string | null {
	const host = hostname(website);
	if (!host) return null;

	const rest = normalizeWebsite(website).slice(host.length);

	// Sites on this computer rarely have a certificate.
	const scheme = host === "localhost" ? "http" : "https";
	return `${scheme}://${host}${rest.startsWith(":") || rest.startsWith("/") ? rest : ""}`;
}

export function initials(website: string): string {
	const host = hostname(website) ?? normalizeWebsite(website);
	const name = host.split(".").find((part) => part.length > 0 && !["www", "app", "login", "accounts"].includes(part)) ?? host;

	return (name[0] ?? "?").toUpperCase();
}

/**
 * Top-level domains that are reserved for private networks, tests or Tor, so a name under them never belongs to a
 * public website. Some of them, such as arpa (home.arpa) and onion, are on the Public Suffix List anyway.
 */
const privateTlds = new Set(["alt", "arpa", "example", "internal", "invalid", "local", "localhost", "onion", "test"]);

/**
 * The host to ask an icon service about, or null when it must not leave this device: an IP address, a name under a
 * top-level domain that does not exist on the internet (nas.lan, printer.router), or one reserved for private use
 * (router.home.arpa, nas.local, a .onion address).
 */
export function iconHost(website: string): string | null {
	const host = hostname(website);
	if (!host || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return null;
	const tld = host.slice(host.lastIndexOf(".") + 1);
	return isKnownTld(tld) && !privateTlds.has(tld) ? host : null;
}
