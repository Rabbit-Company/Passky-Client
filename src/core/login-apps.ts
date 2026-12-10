const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

export const browserPackages = new Set([
	"com.android.chrome",
	"com.chrome.beta",
	"com.chrome.dev",
	"com.chrome.canary",
	"org.chromium.chrome",
	"org.mozilla.firefox",
	"org.mozilla.firefox_beta",
	"org.mozilla.fenix",
	"org.mozilla.focus",
	"com.brave.browser",
	"com.microsoft.emmx",
	"com.opera.browser",
	"com.opera.mini.native",
	"com.sec.android.app.sbrowser",
	"com.duckduckgo.mobile.android",
	"com.vivaldi.browser",
	"com.kiwibrowser.browser",
	"app.vanadium.browser",
	"org.bromite.bromite",
	"com.google.android.webview",
]);

export function isAppPackage(value: string): boolean {
	return value.length <= 255 && PACKAGE.test(value);
}

export function rememberableApp(value: string | null): value is string {
	return value !== null && isAppPackage(value) && !browserPackages.has(value);
}

/** The JSON object a login keeps in its `data` field, or an empty object when there is none. */
export function loginData(data: string): Record<string, unknown> {
	try {
		const value = JSON.parse(data) as unknown;
		return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

export function loginApps(data: string): string[] {
	const apps = loginData(data).apps;
	return Array.isArray(apps) ? apps.filter((app): app is string => typeof app === "string" && isAppPackage(app)) : [];
}

export function withLoginApps(data: string, apps: string[]): string {
	const { apps: _old, ...rest } = loginData(data);
	const unique = [...new Set(apps.filter(isAppPackage))];
	const next = unique.length > 0 ? { ...rest, apps: unique } : rest;
	return Object.keys(next).length > 0 ? JSON.stringify(next) : "";
}
