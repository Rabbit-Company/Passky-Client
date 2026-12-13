import { readIdentity, identitySummary } from "../core/identities.ts";
import { identityFill } from "../core/identity-fill.ts";
import { readPage } from "../core/site-match.ts";
import { fillIdentityFields } from "../platform/fill-identity.ts";
import type { ExtensionApi } from "../platform/extension-api.ts";
import { readBrowserHelp } from "./browser-help.ts";
import { freshVault } from "./fresh-vault.ts";
import { IDENTITY_FILL, IDENTITY_GET, type IdentitySuggestion } from "./login-assistant.ts";

/** Tells a page's Passky button which identities there are, and fills the chosen one. The page itself gets neither. */
export function identityBroker(api: ExtensionApi, currentVault = freshVault(api)): void {
	api.runtime.onMessage.addListener((message, sender, respond) => {
		const request = message as { type?: unknown; id?: unknown } | null;
		if (request?.type !== IDENTITY_GET && request?.type !== IDENTITY_FILL) return;
		const tabId = sender.tab?.id;
		const page = readPage(sender.url ?? sender.tab?.url ?? "");
		if (typeof tabId !== "number" || !page?.secure) return void respond(null);
		void (async () => {
			if (!(await readBrowserHelp(api)).suggestIdentities) return null;
			const identities = (await currentVault())?.entries.filter((entry) => entry.kind === "identity") ?? [];
			if (request.type === IDENTITY_GET)
				return identities.map((entry): IdentitySuggestion => {
					const summary = identitySummary(readIdentity(entry.data)).filter((part) => part !== entry.website);
					return { id: entry.id, title: entry.website, detail: summary.join(", ") };
				});
			const entry = identities.find((item) => item.id === request.id);
			if (!entry) return false;
			const [result] = await api.scripting.executeScript({
				target: { tabId },
				func: fillIdentityFields as never,
				args: [identityFill(entry.data), page.host],
			});
			return result?.result === "filled";
		})().then(respond, () => respond(null));
		return true;
	});
}
