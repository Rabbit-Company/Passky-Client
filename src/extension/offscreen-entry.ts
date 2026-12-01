import { extensionApi } from "../platform/extension-api.ts";
import { OFFSCREEN_CLEAR, clearCopiedText } from "./clipboard-clear.ts";

extensionApi().runtime.onMessage.addListener((message, sender, respond) => {
  const { type, hash } = (message ?? {}) as { type?: unknown; hash?: unknown };
  if (type !== OFFSCREEN_CLEAR || typeof hash !== "string" || sender.tab)
    return false;

  void clearCopiedText(hash).then(respond, () => respond(false));
  return true;
});
