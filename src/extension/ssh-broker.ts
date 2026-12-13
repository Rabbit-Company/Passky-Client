import { readKeyData } from "../core/items.ts";
import { readPage } from "../core/site-match.ts";
import { SESSION_KEY, type ExtensionApi } from "../platform/extension-api.ts";
import { fillSshPublicKey } from "../platform/fill-ssh.ts";
import { freshVault } from "./fresh-vault.ts";
import { readBrowserHelp } from "./browser-help.ts";
import { SSH_CREATE, SSH_FILL, SSH_GET, type SshSuggestion } from "./login-assistant.ts";

export function sshBroker(api: ExtensionApi, currentVault = freshVault(api)): void {
	api.runtime.onMessage.addListener((message, sender, respond) => {
		const request = message as { type?: unknown; id?: unknown; target?: unknown } | null;
		if (request?.type !== SSH_GET && request?.type !== SSH_FILL && request?.type !== SSH_CREATE) return;
		const tabId = sender.tab?.id;
		const page = readPage(sender.url ?? sender.tab?.url ?? "");
		if (typeof tabId !== "number" || !page?.secure) return void respond(null);
		void (async () => {
			if (!(await readBrowserHelp(api)).suggestSshKeys) return request.type === SSH_GET ? { keys: [], canCreate: false } : false;
			const account = await currentVault();
			const stored = (await api.storage.session.get(SESSION_KEY))[SESSION_KEY] as { snapshot?: unknown } | undefined;
			if (request.type === SSH_GET) {
				const keys =
					account?.entries
						.filter((entry) => entry.kind === "ssh-key" && readKeyData(entry.data).publicKey.trim())
						.map((entry): SshSuggestion => ({ id: entry.id, title: entry.website })) ?? [];
				return { keys, canCreate: account?.capabilities.itemTypes ?? !!stored?.snapshot };
			}
			if (request.type === SSH_CREATE) {
				if (!(account?.capabilities.itemTypes ?? !!stored?.snapshot)) return false;
				await api.tabs.create({ url: api.runtime.getURL("index.html?view=tab&new=ssh-key") });
				return true;
			}
			if (!Number.isSafeInteger(request.id) || typeof request.target !== "string" || !/^[\da-f-]{36}$/i.test(request.target)) return false;
			const entry = account?.entries.find((item) => item.kind === "ssh-key" && item.id === request.id);
			const publicKey = entry ? readKeyData(entry.data).publicKey.trim() : "";
			if (!publicKey) return false;
			const [result] = await api.scripting.executeScript({
				target: { tabId },
				func: fillSshPublicKey as never,
				args: [publicKey, page.host, request.target],
			});
			return result?.result === "filled";
		})().then(respond, () => respond(null));
		return true;
	});
}
