import { lockedSnapshot } from "../core/snapshot-lock.ts";
import type { AccountSnapshot } from "../core/snapshot.ts";
import { CLIPBOARD_ALARM, extensionApi, LOCK_ALARM, SESSION_KEY } from "../platform/extension-api.ts";
import { clearScheduledClipboard } from "./clipboard-clear.ts";
import { cardBroker } from "./card-broker.ts";
import { freshVault } from "./fresh-vault.ts";
import { identityBroker } from "./identity-broker.ts";
import { sshBroker } from "./ssh-broker.ts";
import { passkeyBroker } from "./passkey-broker.ts";
import { passkeyUpgrade } from "./passkey-upgrade.ts";
import { passkeySignals } from "./passkey-signals.ts";
import { ssoSaveBroker } from "./sso-save.ts";
import { clearLoginSecrets, isLoginSecretKey, loginBroker } from "./login-broker.ts";
import { finishSiteAccess } from "./site-access.ts";
import { fillShortcut } from "./fill-shortcut.ts";

const api = extensionApi();
// One copy of the vault for all of them, so that only one asks the server.
const currentVault = freshVault(api);
passkeyBroker(api, passkeyUpgrade(api, currentVault), passkeySignals(api, currentVault));
ssoSaveBroker(api);
cardBroker(api);
identityBroker(api, currentVault);
sshBroker(api, currentVault);
const logins = loginBroker(api, currentVault);
// Chrome closes the popup while it asks for access to websites, so the background finishes what the popup started.
finishSiteAccess(api);
fillShortcut(api, (tabId, url) => logins.fillOnlyLogin(tabId, url));

api.alarms.onAlarm.addListener(async (alarm) => {
	if (alarm.name === CLIPBOARD_ALARM) return clearScheduledClipboard(api);
	if (isLoginSecretKey(alarm.name)) return api.storage.session.remove(alarm.name);
	if (alarm.name !== LOCK_ALARM) return;

	const stored = (await api.storage.session.get(SESSION_KEY))[SESSION_KEY] as { snapshot?: AccountSnapshot; lockAt?: number } | undefined;
	if (!stored?.snapshot) return clearLoginSecrets(api);

	if (typeof stored.lockAt === "number" && stored.lockAt > Date.now()) {
		await api.alarms.create(LOCK_ALARM, { when: stored.lockAt });
		return;
	}

	await api.storage.session.set({
		[SESSION_KEY]: {
			snapshot: lockedSnapshot(stored.snapshot),
			lockAt: stored.lockAt ?? 0,
		},
	});
	await clearLoginSecrets(api);
});
