import type { ExtensionApi } from "../platform/extension-api.ts";
import { PASSKEY_ORIGINS, PASSKEY_SCRIPTS } from "./passkey-messages.ts";
import { SSO_SCRIPT } from "./sso-capture.ts";

/**
 * The features that need access to websites. Turning one on asks the browser for that access, and Chrome closes the
 * popup while it asks. The popup notes what it asked for first, so the background finishes turning it on once the
 * access is given, and the person does not have to turn it on a second time.
 */
export type SiteFeature = "passkeys" | "sso";

/** Where the popup notes when it asked for access for a feature. One key each, so noting it needs no read first. */
export function siteAccessKey(feature: SiteFeature): string {
	return `passky-site-access-asked-${feature}`;
}
/** A request older than this was answered long ago, or never, and is not finished on a later grant. */
export const SITE_ACCESS_LIFETIME = 10 * 60_000;

const scripts: Record<SiteFeature, { id: string; js: string[]; world?: "MAIN" | "ISOLATED" }[]> = {
	passkeys: [
		{ id: PASSKEY_SCRIPTS[0], js: ["passkey-page.js"], world: "MAIN" },
		{ id: PASSKEY_SCRIPTS[1], js: ["passkey-bridge.js"], world: "ISOLATED" },
	],
	sso: [{ id: SSO_SCRIPT, js: ["sso-capture.js"] }],
};

export function siteScriptIds(feature: SiteFeature): string[] {
	return scripts[feature].map((script) => script.id);
}

async function registered(api: ExtensionApi, feature: SiteFeature): Promise<boolean> {
	const ids = siteScriptIds(feature);
	return (await api.scripting.getRegisteredContentScripts({ ids })).length === ids.length;
}

/** Puts the feature's scripts on every website. The popup and the background can both do it, so twice is fine. */
export async function registerSiteScripts(api: ExtensionApi, feature: SiteFeature): Promise<void> {
	if (await registered(api, feature)) return;
	await api.scripting.unregisterContentScripts({ ids: siteScriptIds(feature) }).catch(() => undefined);
	try {
		await api.scripting.registerContentScripts(
			scripts[feature].map((script) => ({
				...script,
				matches: PASSKEY_ORIGINS,
				runAt: "document_start" as const,
				allFrames: false,
				persistAcrossSessions: true,
			})),
		);
	} catch (caught) {
		// The other side registered them in the meantime.
		if (!(await registered(api, feature))) throw caught;
	}
}

const features = Object.keys(scripts) as SiteFeature[];

async function forget(api: ExtensionApi, feature: SiteFeature): Promise<void> {
	await api.storage.local.remove(siteAccessKey(feature));
}

/**
 * Asks for access to websites and turns the feature on. Returns false when the person said no. Safari allows the
 * request only while it still belongs to the tap on the switch, so nothing may be awaited before it. The note for the
 * background is sent at the same moment and reaches the browser even when the popup closes during the prompt.
 */
export async function enableSiteFeature(api: ExtensionApi, feature: SiteFeature): Promise<boolean> {
	const noted = api.storage.local.set({ [siteAccessKey(feature)]: Date.now() });
	const request = api.permissions.request({ origins: PASSKEY_ORIGINS });
	await noted;
	const granted = await request;
	if (granted) await registerSiteScripts(api, feature);
	await forget(api, feature);
	return granted;
}

/** In the background: finishes turning on what the popup asked for when the browser gives access to websites. */
export function finishSiteAccess(api: ExtensionApi, now: () => number = Date.now): void {
	api.permissions.onAdded?.addListener(async () => {
		if (!(await api.permissions.contains({ origins: PASSKEY_ORIGINS }))) return;
		const pending = await api.storage.local.get(features.map(siteAccessKey));
		for (const feature of features) {
			const asked = pending[siteAccessKey(feature)];
			if (typeof asked !== "number") continue;
			if (now() - asked <= SITE_ACCESS_LIFETIME) await registerSiteScripts(api, feature);
			await forget(api, feature);
		}
	});
}
