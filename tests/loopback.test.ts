import { describe, expect, test } from "bun:test";

import { isLoopback, loopbackOnly } from "../src/platform/loopback.ts";

describe("the test profile network guard", () => {
  test("lets only this computer through", () => {
    for (const allowed of [
      "http://127.0.0.1:19381/api/v1/server",
      "http://localhost:1420/",
      "http://[::1]:8080/",
      "http://ipc.localhost/plugin",
      "ipc://localhost/open_url",
      "tauri://localhost/index.html",
    ]) {
      expect(isLoopback(allowed)).toBe(true);
    }
    for (const blocked of [
      "https://eu.passky.org/api/v1/accounts",
      "https://us.passky.org/",
      "https://passky.org",
      "http://127.0.0.1.evil.example/",
      "http://192.0.2.1/",
      "wss://eu.passky.org/socket",
    ]) {
      expect(isLoopback(blocked)).toBe(false);
    }
  });

  test("refuses other servers before any request is made", async () => {
    const requested: string[] = [];
    const guarded = loopbackOnly(async (input) => {
      requested.push(String(input));
      return new Response("ok");
    });

    await expect(
      guarded("https://eu.passky.org/api/v1/accounts", { method: "POST" }),
    ).rejects.toThrow("Blocked in a test profile: https://eu.passky.org");
    await expect(
      guarded(new Request("https://us.passky.org/")),
    ).rejects.toThrow("Blocked");
    expect(
      await (await guarded("http://127.0.0.1:19381/api/v1/server")).text(),
    ).toBe("ok");
    expect(requested).toEqual(["http://127.0.0.1:19381/api/v1/server"]);
  });
});
