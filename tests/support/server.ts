import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Subprocess } from "bun";
import { ErrorCode, PasskyServer } from "@rabbit-company/passky-api";

export const serverDirectory = resolve(
  Bun.env.PASSKY_SERVER_DIR ??
    join(import.meta.dir, "..", "..", "..", "Passky-Server"),
);
export const serverMissing = !existsSync(
  join(serverDirectory, "src", "index.ts"),
);

export function freePort(): number {
  const probe = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response(),
  });
  const port = probe.port ?? 0;
  probe.stop(true);

  return port;
}

export async function startServer(
  extra: Record<string, string> = {},
): Promise<{ api: PasskyServer; url: string; stop: () => Promise<void> }> {
  if (!existsSync(join(serverDirectory, "src", "index.ts")))
    throw new Error(
      `Passky Server not found in ${serverDirectory}. Clone Passky-Server next to this repository or set PASSKY_SERVER_DIR.`,
    );

  const port = freePort();
  const url = `http://127.0.0.1:${port}`;
  const api = new PasskyServer(url);
  const server: Subprocess<"ignore", "ignore", "pipe"> = Bun.spawn({
    cmd: [process.execPath, join(serverDirectory, "src", "index.ts")],
    cwd: serverDirectory,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
    env: {
      PATH: Bun.env.PATH ?? "",
      SERVER_HOST: "127.0.0.1",
      SERVER_PORT: String(port),
      DATABASE_URL: "sqlite://:memory:",
      LIMITER_ENABLED: "false",
      ACCOUNT_MAX: "1000",
      LOG_PRESET: "minimal",
      ADMIN_PASSWORD: "",
      YUBI_CLOUD: "http://127.0.0.1:9/verify",
      ...extra,
    },
  });

  for (let attempt = 0; attempt < 100; attempt += 1) {
    if ((await api.getInfo()).error === ErrorCode.SUCCESS) {
      return {
        api,
        url,
        stop: async () => {
          server.kill("SIGTERM");
          await server.exited;
        },
      };
    }
    await Bun.sleep(50);
  }

  server.kill();
  throw new Error(
    `Passky Server did not start: ${await new Response(server.stderr).text()}`,
  );
}
