import { fillCardFields } from "./fill-card.ts";
import { fillCredentials, type FillOutcome } from "./fill.ts";
import {
  extensionApi,
  LOCK_ALARM,
  SESSION_KEY,
  type ExtensionApi,
} from "./extension-api.ts";
import { backgroundClipboard } from "../extension/clipboard-clear.ts";
import {
  PASSKEY_ORIGINS,
  PASSKEY_SCRIPTS,
  PASSKEY_SITES_KEY,
  POPUP_PORT,
  type PasskeyRequest,
} from "../extension/passkey-messages.ts";
import type { PasskeyProvider, Platform, WaitingPasskey } from "./platform.ts";
import { localStore } from "./storage.ts";
import { webPlatform } from "./web.ts";

export type ExtensionView = "popup" | "tab" | "passkey";

async function waitingPasskey(
  api: ExtensionApi,
): Promise<WaitingPasskey | null> {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) return null;

  const port = api.runtime.connect({ name: POPUP_PORT });
  const found = await new Promise<{
    id: string;
    request: PasskeyRequest;
    origin: string;
  } | null>((resolve) => {
    port.onMessage.addListener((message) => {
      const { type, waiting } = (message ?? {}) as {
        type?: string;
        waiting?: {
          id: string;
          request: PasskeyRequest;
          origin: string;
        } | null;
      };
      if (type === "waiting") resolve(waiting ?? null);
    });
    port.onDisconnect.addListener(() => resolve(null));
    setTimeout(() => resolve(null), 2_000);
    port.postMessage({ type: "waiting", tabId: tab.id });
  });

  if (!found || found.request.kind !== "get") {
    port.disconnect();
    return null;
  }
  const request = found.request;
  return {
    origin: found.origin,
    request,
    answer(answer) {
      port.postMessage({ type: "answer", id: found.id, answer });
      setTimeout(() => window.close(), 50);
    },
  };
}

function passkeyProvider(api: ExtensionApi): PasskeyProvider {
  const scripts = [
    { id: PASSKEY_SCRIPTS[0], js: ["passkey-page.js"], world: "MAIN" as const },
    {
      id: PASSKEY_SCRIPTS[1],
      js: ["passkey-bridge.js"],
      world: "ISOLATED" as const,
    },
  ];
  const registered = async () =>
    (
      await api.scripting.getRegisteredContentScripts({
        ids: [...PASSKEY_SCRIPTS],
      })
    ).length === PASSKEY_SCRIPTS.length;

  return {
    enabled: async () =>
      (await api.permissions.contains({ origins: PASSKEY_ORIGINS })) &&
      (await registered()),
    async enable() {
      if (!(await api.permissions.request({ origins: PASSKEY_ORIGINS })))
        return false;
      await api.scripting
        .unregisterContentScripts({ ids: [...PASSKEY_SCRIPTS] })
        .catch(() => undefined);
      await api.scripting.registerContentScripts(
        scripts.map((script) => ({
          ...script,
          matches: PASSKEY_ORIGINS,
          runAt: "document_start" as const,
          allFrames: false,
          persistAcrossSessions: true,
        })),
      );
      return true;
    },
    async disable() {
      await api.scripting
        .unregisterContentScripts({ ids: [...PASSKEY_SCRIPTS] })
        .catch(() => undefined);
      await api.permissions.remove({ origins: PASSKEY_ORIGINS });
    },
    remember: (sites) =>
      api.storage.session.set({ [PASSKEY_SITES_KEY]: sites }),
  };
}

export function extensionPlatform(
  api: ExtensionApi = extensionApi(),
  view: ExtensionView = "popup",
): Platform {
  const web = webPlatform();

  return {
    name: "extension",
    store: localStore(),
    copy: web.copy,
    clearClipboard: web.clearClipboard,
    backgroundClipboard: backgroundClipboard(api),
    openUrl: async (url) => void (await api.tabs.create({ url })),
    saveFile: web.saveFile,
    securityKeys: null,
    sshAgent: null,
    biometrics: null,
    compactOnly: view !== "tab",
    passkeyProvider: passkeyProvider(api),
    waitingPasskey: view === "popup" ? () => waitingPasskey(api) : null,
    setWindowTheme: null,
    backButton: null,
    autofill: null,
    passkeyRequest: null,
    windowControls: null,
    openInTab:
      view === "popup"
        ? async () => {
            await api.tabs.create({
              url: api.runtime.getURL("index.html?view=tab"),
            });
            window.close();
          }
        : null,
    session: {
      async load() {
        const stored = (await api.storage.session.get(SESSION_KEY))[
          SESSION_KEY
        ] as { snapshot?: unknown; lockAt?: unknown } | undefined;
        if (!stored || typeof stored.lockAt !== "number" || !stored.snapshot)
          return null;
        return { snapshot: stored.snapshot, lockAt: stored.lockAt };
      },
      async save(snapshot, lockAt) {
        await api.storage.session.set({ [SESSION_KEY]: { snapshot, lockAt } });
        await api.alarms.create(LOCK_ALARM, { when: lockAt });
      },
      async clear() {
        await api.storage.session.remove(SESSION_KEY);
        await api.alarms.clear(LOCK_ALARM);
      },
    },
    async currentTab() {
      if (view !== "popup") return null;
      const [tab] = await api.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !tab.url) return null;
      const tabId = tab.id;

      return {
        url: tab.url,
        async hasCardFields() {
          const [result] = await api.scripting.executeScript({
            target: { tabId },
            func: fillCardFields as never,
            args: [null, ""],
          });
          return result?.result === "has-fields";
        },
        async fillCard(card, expectedHost) {
          const [result] = await api.scripting.executeScript({
            target: { tabId },
            func: fillCardFields as never,
            args: [card, expectedHost],
          });
          const outcome = result?.result;
          return outcome === "filled" || outcome === "wrong-page"
            ? outcome
            : "no-fields";
        },
        async fill(username, password, expectedHost, code = "") {
          const [result] = await api.scripting.executeScript({
            target: { tabId },
            func: fillCredentials as never,
            args: [username, password, expectedHost, code],
          });
          return (result?.result as FillOutcome | undefined) ?? "no-fields";
        },
      };
    },
  };
}
