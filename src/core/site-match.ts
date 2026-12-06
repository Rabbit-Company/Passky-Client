import { isPublicSuffix } from "./public-suffix.ts";
import { hostname } from "./website.ts";

export interface Page {
	url: string;
	host: string;
	secure: boolean;
}

const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function readPage(url: string): Page | null {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}

	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;

	const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
	return {
		url: parsed.href,
		host,
		secure: parsed.protocol === "https:" || localHosts.has(parsed.hostname),
	};
}

export function matchesPage(website: string, page: Page): boolean {
	const saved = hostname(website);
	if (!saved) return false;

	if (saved === page.host) return true;

	const ip = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(saved);
	return !ip && !isPublicSuffix(saved) && page.host.endsWith(`.${saved}`);
}
