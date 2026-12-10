import { PUBLIC_SUFFIXES } from "./public-suffixes.generated.ts";

let rules: Set<string> | null = null;

/** Whether a top-level domain, such as "com" or "ck", is on the Public Suffix List, so it exists on the internet. */
export function isKnownTld(label: string): boolean {
	rules ??= new Set(PUBLIC_SUFFIXES.split("\n"));
	const name = label.toLowerCase();
	return !name.includes(".") && (rules.has(name) || rules.has(`*.${name}`));
}

export function isPublicSuffix(host: string): boolean {
	rules ??= new Set(PUBLIC_SUFFIXES.split("\n"));
	const name = host.toLowerCase().replace(/\.$/, "");
	if (!name.includes(".")) return true;
	if (rules.has(`!${name}`)) return false;
	if (rules.has(name)) return true;

	return rules.has(`*.${name.slice(name.indexOf(".") + 1)}`);
}
