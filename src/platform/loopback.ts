const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
const networkProtocols = new Set(["http:", "https:", "ws:", "wss:"]);

export function isLoopback(
  url: string,
  base = globalThis.location?.href,
): boolean {
  const parsed = new URL(url, base);
  if (!networkProtocols.has(parsed.protocol)) return true;
  return (
    loopbackHosts.has(parsed.hostname) || parsed.hostname.endsWith(".localhost")
  );
}

export function loopbackOnly(
  original: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
): typeof fetch {
  const guarded = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!isLoopback(url))
      return Promise.reject(
        new TypeError(
          `Blocked in a test profile: ${new URL(url, globalThis.location?.href).origin}`,
        ),
      );
    return original(input, init);
  };
  return Object.assign(guarded, {
    preconnect: () => undefined,
  }) as typeof fetch;
}
