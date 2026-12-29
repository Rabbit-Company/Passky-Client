import type { ExtensionApi } from "../platform/extension-api.ts";
import { LOGIN_SHORTCUT } from "./login-assistant.ts";

/** The name of the keyboard shortcut in the manifest. */
export const FILL_COMMAND = "fill-login";

/**
 * Passes the keyboard shortcut to the Passky script in the page of the active tab. Only the page itself, and not the
 * frames in it, is asked, since Passky fills logins only there. Pages can not send this message themselves. Where
 * Passky has no script, because help on websites is off, `fallback` fills the only login for the site instead. The
 * browser lets the extension into the tab for a shortcut that the person pressed.
 */
export function fillShortcut(api: ExtensionApi, fallback: (tabId: number, url: string) => Promise<unknown>): void {
	api.commands?.onCommand.addListener((command, tab) => {
		if (command !== FILL_COMMAND) return;
		void (async () => {
			const active = tab?.id === undefined ? (await api.tabs.query({ active: true, currentWindow: true }))[0] : tab;
			if (typeof active?.id !== "number") return;
			const handled = await api.tabs.sendMessage?.(active.id, { type: LOGIN_SHORTCUT }, { frameId: 0 }).catch(() => false);
			if (handled !== true && active.url) await fallback(active.id, active.url);
		})().catch(() => undefined);
	});
}
