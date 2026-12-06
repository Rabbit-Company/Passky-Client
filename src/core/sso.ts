import type { Entry } from "@rabbit-company/passky-api";

export const knownSsoProviders = ["Google", "Apple", "Microsoft", "GitHub", "Facebook", "LinkedIn", "Amazon", "Discord", "Slack", "Okta", "X", "SSO"] as const;

export function ssoProvider(data: string): string {
	try {
		const value: unknown = JSON.parse(data);
		if (value && typeof value === "object" && !Array.isArray(value)) {
			const record = value as Record<string, unknown>;
			if (record.ssoOnly === true && typeof record.sso === "string" && record.sso.length > 0 && record.sso.length <= 60) return record.sso;
		}
	} catch {}
	return "";
}

export function isSsoEntry(entry: Pick<Entry, "kind" | "data">): boolean {
	return entry.kind === "note" && ssoProvider(entry.data) !== "";
}

export function ssoData(provider: string): string {
	return JSON.stringify({ text: "", ssoOnly: true, sso: provider.trim() });
}
