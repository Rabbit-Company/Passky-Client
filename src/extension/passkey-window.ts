import type { ExtensionApi } from "../platform/extension-api.ts";
import type { PasskeyChannel } from "../ui/views/passkey-approval.ts";
import { WINDOW_PORT, type PasskeyRequest } from "./passkey-messages.ts";

export function passkeyWindowChannel(
  api: ExtensionApi,
  id: string,
  close: () => void = () => window.close(),
): PasskeyChannel {
  const port = api.runtime.connect({ name: WINDOW_PORT });
  const keepAlive = setInterval(
    () => port.postMessage({ type: "ping", id }),
    20_000,
  );

  const loaded = new Promise<{
    request: PasskeyRequest;
    origin: string;
  } | null>((resolve) => {
    port.onMessage.addListener((message) => {
      const { type, request, origin } = (message ?? {}) as {
        type?: string;
        request?: PasskeyRequest;
        origin?: string;
      };
      if (type === "request" && request && origin) resolve({ request, origin });
      else if (type === "gone") resolve(null);
    });
    port.onDisconnect.addListener(() => resolve(null));
  });
  port.postMessage({ type: "hello", id });

  return {
    load: () => loaded,
    answer(answer) {
      clearInterval(keepAlive);
      port.postMessage({ type: "answer", id, answer });
      setTimeout(close, 50);
    },
  };
}
