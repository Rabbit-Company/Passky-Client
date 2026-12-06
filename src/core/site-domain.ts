import { isPublicSuffix } from "./public-suffix.ts";

export function siteDomain(host: string): string {
	const parts = host.toLowerCase().split(".");
	for (let index = parts.length - 2; index >= 0; index--) {
		const candidate = parts.slice(index).join(".");
		if (!isPublicSuffix(candidate)) return candidate;
	}
	return host.toLowerCase();
}
