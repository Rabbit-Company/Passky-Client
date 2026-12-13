import type { ExtensionApi } from "../platform/extension-api.ts";

export const BROWSER_HELP_KEY = "passky-browser-help";

export const browserHelpActions = [
	"suggestLogins",
	"suggestIdentities",
	"suggestSshKeys",
	"openMenu",
	"fillCodes",
	"copyCodes",
	"suggestPasswords",
	"saveLogins",
	"saveSignups",
	"saveProviders",
	"saveCards",
] as const;

export type BrowserHelpAction = (typeof browserHelpActions)[number];
export type BrowserHelp = Record<BrowserHelpAction, boolean>;

const actionKey = (action: BrowserHelpAction) => `${BROWSER_HELP_KEY}-${action}`;

/** What Passky may do on websites while website help is on. Everything but the menu that opens by itself is on until someone turns it off. */
export async function readBrowserHelp(api: ExtensionApi): Promise<BrowserHelp> {
	const values = await api.storage.local.get([BROWSER_HELP_KEY, ...browserHelpActions.map(actionKey)]);
	const stored = values[BROWSER_HELP_KEY] as Partial<Record<BrowserHelpAction, unknown>> | null | undefined;
	return Object.fromEntries(
		browserHelpActions.map((action) => {
			const key = actionKey(action);
			const value = key in values ? values[key] : stored?.[action];
			return [action, action === "openMenu" ? value === true : value !== false];
		}),
	) as BrowserHelp;
}

export async function setBrowserHelp(api: ExtensionApi, action: BrowserHelpAction, on: boolean): Promise<void> {
	await api.storage.local.set({ [actionKey(action)]: on });
}

/** A page can read these settings before listening for submissions, then follow changes made in the popup. */
export function browserHelpState(api: ExtensionApi): () => BrowserHelp | null {
	let current: BrowserHelp | null = null;
	let revision = 0;
	const refresh = () => {
		current = null;
		const requested = ++revision;
		void readBrowserHelp(api).then(
			(value) => {
				if (requested === revision) current = value;
			},
			() => undefined,
		);
	};
	api.storage.onChanged.addListener((changes, area) => {
		if (area === "local" && Object.keys(changes).some((key) => key === BROWSER_HELP_KEY || key.startsWith(`${BROWSER_HELP_KEY}-`))) refresh();
	});
	refresh();
	return () => current;
}
