import {
  authenticate,
  isSupported,
  register,
} from "@rabbit-company/webauthn/browser";

import { h } from "../ui/dom.ts";
import type { Platform } from "./platform.ts";
import { localStore } from "./storage.ts";

export function webPlatform(): Platform {
  return {
    name: "web",
    store: localStore(),
    copy: (text) => navigator.clipboard.writeText(text),
    async clearClipboard(expected) {
      try {
        if ((await navigator.clipboard.readText()) !== expected) return;
      } catch {}
      await navigator.clipboard.writeText("").catch(() => undefined);
    },
    async openUrl(url) {
      window.open(url, "_blank", "noopener,noreferrer");
    },
    async saveFile(file) {
      const url = URL.createObjectURL(
        new Blob([file.content], { type: file.type }),
      );
      const link = h("a", { href: url, download: file.name, hidden: true });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
    session: null,
    currentTab: async () => null,
    sshAgent: null,
    biometrics: null,
    compactOnly: false,
    openInTab: null,
    setWindowTheme: null,
    backButton: null,
    autofill: null,
    passkeyRequest: null,
    windowControls: null,
    passkeyProvider: null,
    waitingPasskey: null,
    backgroundClipboard: null,
    securityKeys: isSupported()
      ? {
          register: (options) => register(options),
          authenticate: (options) => authenticate(options),
        }
      : null,
  };
}
