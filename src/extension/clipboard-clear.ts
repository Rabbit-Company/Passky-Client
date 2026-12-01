import {
  CLIPBOARD_ALARM,
  CLIPBOARD_KEY,
  CLIPBOARD_PERMISSION,
  type ExtensionApi,
} from "../platform/extension-api.ts";
import type { BackgroundClipboard } from "../platform/platform.ts";

export const OFFSCREEN_CLEAR = "passky-clear-clipboard";

export async function clipboardHash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function backgroundClipboard(api: ExtensionApi): BackgroundClipboard {
  const enabled = () => api.permissions.contains(CLIPBOARD_PERMISSION);

  return {
    enabled,
    enable: () => api.permissions.request(CLIPBOARD_PERMISSION),
    async disable() {
      await api.storage.session.remove(CLIPBOARD_KEY);
      await api.alarms.clear(CLIPBOARD_ALARM);
      await api.permissions.remove(CLIPBOARD_PERMISSION);
    },
    async schedule(text, seconds) {
      if (!(await enabled())) return;
      const clearAt = Date.now() + seconds * 1000;
      await api.storage.session.set({
        [CLIPBOARD_KEY]: { hash: await clipboardHash(text), clearAt },
      });
      await api.alarms.create(CLIPBOARD_ALARM, { when: clearAt });
    },
  };
}

async function readClipboard(doc: Document): Promise<string> {
  try {
    return await navigator.clipboard.readText();
  } catch {
    const area = doc.createElement("textarea");
    doc.body.append(area);
    area.focus();
    doc.execCommand("paste");
    const text = area.value;
    area.remove();
    return text;
  }
}

async function emptyClipboard(doc: Document): Promise<void> {
  try {
    await navigator.clipboard.writeText("");
  } catch {
    const blank = (event: ClipboardEvent) => {
      event.clipboardData?.setData("text/plain", "");
      event.preventDefault();
    };
    doc.addEventListener("copy", blank);
    doc.execCommand("copy");
    doc.removeEventListener("copy", blank);
  }
}

export async function clearCopiedText(
  expectedHash: string,
  doc: Document = document,
): Promise<boolean> {
  const current = await readClipboard(doc);
  if (!current || (await clipboardHash(current)) !== expectedHash) return false;
  await emptyClipboard(doc);
  return true;
}

export async function clearScheduledClipboard(
  api: ExtensionApi,
  hasDocument = typeof document !== "undefined",
): Promise<void> {
  const stored = (await api.storage.session.get(CLIPBOARD_KEY))[
    CLIPBOARD_KEY
  ] as { hash?: unknown; clearAt?: unknown } | undefined;
  if (typeof stored?.hash !== "string") return;
  if (typeof stored.clearAt === "number" && stored.clearAt > Date.now())
    return void (await api.alarms.create(CLIPBOARD_ALARM, {
      when: stored.clearAt,
    }));

  await api.storage.session.remove(CLIPBOARD_KEY);
  if (!(await api.permissions.contains(CLIPBOARD_PERMISSION))) return;
  if (hasDocument)
    return void (await clearCopiedText(stored.hash).catch(() => false));
  if (!api.offscreen) return;

  await api.offscreen
    .createDocument({
      url: "offscreen.html",
      reasons: ["CLIPBOARD"],
      justification: "Clear a copied password from the clipboard.",
    })
    .catch(() => undefined);
  try {
    await api.runtime.sendMessage({ type: OFFSCREEN_CLEAR, hash: stored.hash });
  } finally {
    await api.offscreen.closeDocument().catch(() => undefined);
  }
}
