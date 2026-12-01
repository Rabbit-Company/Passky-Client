import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";

import { register } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

setDefaultTimeout(30_000);
let server: Awaited<ReturnType<typeof startServer>>;
let counter = 0;

beforeAll(async () => {
  if (serverMissing) return;
  server = await startServer();
});

afterAll(async () => {
  if (serverMissing) return;
  await server.stop();
});

async function settings(overrides: Parameters<typeof testPlatform>[0]) {
  counter += 1;
  const username = `clipboardrow${counter}`;
  const account = await register(
    server.url,
    username,
    `${username}@example.com`,
    "4d7f2a9c1e8b",
    { pins: new KdfPins(memoryStore()), securityKeys: null },
    { memory: 19_456, iterations: 2, parallelism: 1 },
  );
  const root = document.createElement("div");
  document.body.replaceChildren(root);
  const context = await startApp(root, testPlatform(overrides), "10.0.0");
  context.setAccount(account);
  context.show({ name: "main", section: "settings" });
  return root;
}

const toggleIn = (root: HTMLElement) =>
  root.querySelector<HTMLButtonElement>(
    "button[aria-label='Clear after the popup closes']",
  );

async function until(check: () => boolean): Promise<void> {
  for (let wait = 0; wait < 200 && !check(); wait += 1) await Bun.sleep(10);
  expect(check()).toBe(true);
}

test.skipIf(serverMissing)(
  "the extension can turn clearing after the popup closes on and off",
  async () => {
    let granted = false;
    const calls: string[] = [];
    const root = await settings({
      name: "extension",
      backgroundClipboard: {
        enabled: async () => granted,
        enable: async () => {
          calls.push("enable");
          granted = true;
          return true;
        },
        disable: async () => {
          calls.push("disable");
          granted = false;
        },
        schedule: async () => undefined,
      },
    });

    await until(() => toggleIn(root) !== null);
    expect(toggleIn(root)!.getAttribute("aria-checked")).toBe("false");

    toggleIn(root)!.click();
    await until(() => toggleIn(root)?.getAttribute("aria-checked") === "true");
    toggleIn(root)!.click();
    await until(() => toggleIn(root)?.getAttribute("aria-checked") === "false");
    expect(calls).toEqual(["enable", "disable"]);
  },
);

test.skipIf(serverMissing)(
  "a refused permission leaves it off and explains why",
  async () => {
    const root = await settings({
      name: "extension",
      backgroundClipboard: {
        enabled: async () => false,
        enable: async () => false,
        disable: async () => undefined,
        schedule: async () => undefined,
      },
    });

    await until(() => toggleIn(root) !== null);
    toggleIn(root)!.click();
    await until(() =>
      document.body.textContent!.includes(
        "Passky needs to read copied data to clear it safely.",
      ),
    );
    expect(toggleIn(root)!.getAttribute("aria-checked")).toBe("false");
  },
);

test.skipIf(serverMissing)(
  "the row is not shown outside the extension",
  async () => {
    const root = await settings({});
    await Bun.sleep(50);
    expect(toggleIn(root)).toBeNull();
    expect(root.textContent).toContain("Clear copied passwords after");
  },
);
