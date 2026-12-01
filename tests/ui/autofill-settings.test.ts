import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";

import { register } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

setDefaultTimeout(30_000);
let server: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
  if (serverMissing) return;
  server = await startServer();
});

afterAll(async () => {
  if (serverMissing) return;
  await server.stop();
});

test.skipIf(serverMissing)(
  "the autofill row offers to turn Passky on and follows the system setting",
  async () => {
    const account = await register(
      server.url,
      "autofillrow1",
      "autofillrow1@example.com",
      "correct horse battery staple",
      { pins: new KdfPins(memoryStore()), securityKeys: null },
      { memory: 19_456, iterations: 2, parallelism: 1 },
    );
    let enabled = false;
    const opened: string[] = [];
    const root = document.createElement("div");
    document.body.replaceChildren(root);
    const context = await startApp(
      root,
      testPlatform({
        autofill: {
          request: async () => null,
          fill: async () => undefined,
          enabled: async () => enabled,
          setup: async () => void opened.push("setup"),
        },
      }),
      "10.0.0",
    );
    context.setAccount(account);
    context.show({ name: "main", section: "settings" });

    const rowButton = () =>
      root.querySelector<HTMLButtonElement>(
        "button[aria-label='Autofill and passkeys']",
      );
    for (let wait = 0; wait < 100 && !rowButton(); wait += 1)
      await Bun.sleep(10);
    expect(rowButton()?.textContent?.trim()).toBe("Turn on");
    expect(root.textContent).toContain(
      "Let Passky fill logins and passkeys in other apps and browsers.",
    );

    rowButton()!.click();
    expect(opened).toEqual(["setup"]);

    enabled = true;
    document.dispatchEvent(new Event("visibilitychange"));
    for (
      let wait = 0;
      wait < 100 && rowButton()?.textContent?.trim() !== "Change";
      wait += 1
    )
      await Bun.sleep(10);
    expect(rowButton()?.textContent?.trim()).toBe("Change");
    expect(root.textContent).toContain(
      "Passky fills logins and passkeys in other apps and browsers.",
    );
  },
);

test.skipIf(serverMissing)(
  "the autofill row is not shown where autofill does not exist",
  async () => {
    const account = await register(
      server.url,
      "autofillrow2",
      "autofillrow2@example.com",
      "correct horse battery staple",
      { pins: new KdfPins(memoryStore()), securityKeys: null },
      { memory: 19_456, iterations: 2, parallelism: 1 },
    );
    const root = document.createElement("div");
    document.body.replaceChildren(root);
    const context = await startApp(root, testPlatform(), "10.0.0");
    context.setAccount(account);
    context.show({ name: "main", section: "settings" });
    await Bun.sleep(50);
    expect(root.textContent).not.toContain("Autofill and passkeys");
  },
);
