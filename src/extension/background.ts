import { lockedSnapshot } from "../core/snapshot-lock.ts";
import type { AccountSnapshot } from "../core/snapshot.ts";
import { CLIPBOARD_ALARM, extensionApi, LOCK_ALARM, SESSION_KEY } from "../platform/extension-api.ts";
import { clearScheduledClipboard } from "./clipboard-clear.ts";
import { passkeyBroker } from "./passkey-broker.ts";
import { ssoSaveBroker } from "./sso-save.ts";
import { clearLoginSecrets, isLoginSecretKey, loginBroker } from "./login-broker.ts";

const api = extensionApi();
passkeyBroker(api);
ssoSaveBroker(api);
loginBroker(api);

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
