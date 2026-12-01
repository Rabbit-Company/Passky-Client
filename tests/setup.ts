import { GlobalRegistrator } from "@happy-dom/global-registrator";

const native = {
  fetch,
  Request,
  Response,
  Headers,
  FormData,
  URL,
  URLSearchParams,
  AbortController,
  AbortSignal,
  Blob,
  TextEncoder,
  TextDecoder,
  crypto,
  WebSocket,
};

GlobalRegistrator.register({ url: "https://app.passky.test/" });

Object.assign(globalThis, native);
