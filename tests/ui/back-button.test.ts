import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import type { Account } from "../../src/core/account.ts";
import { register } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

const fast = { memory: 19_456, iterations: 2, parallelism: 1 };
setDefaultTimeout(30_000);

let server: Awaited<ReturnType<typeof startServer>>;
let account: Account;
let context: Context;
let root: HTMLElement;
let pressBack: () => boolean;
let counter = 0;
const narrowWidth = window.innerWidth;

const label = (element: Element) =>
  (element.getAttribute("aria-label") ?? element.textContent ?? "").trim();
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) =>
      label(candidate) === name || candidate.textContent?.trim() === name,
  );
const state = () => ({
  dialog: document.querySelector("dialog[open]") !== null,
  menu: document.querySelector("[data-menu]") !== null,
  item: root.querySelector("article h2")?.textContent ?? null,
});

async function settle(): Promise<void> {
  for (let round = 0; round < 5; round += 1) await Bun.sleep(5);
}

beforeAll(async () => {
  if (serverMissing) return;
  server = await startServer();
  (window as unknown as { innerWidth: number }).innerWidth = 400;
});

afterAll(async () => {
  if (serverMissing) return;
  (window as unknown as { innerWidth: number }).innerWidth = narrowWidth;
  await server.stop();
});

beforeEach(async () => {
  for (const dialog of document.querySelectorAll("dialog")) dialog.remove();
  counter += 1;
  account = await register(
    server.url,
    `backbutton${counter}`,
    `backbutton${counter}@example.com`,
    "correct horse battery staple",
    { pins: new KdfPins(memoryStore()), securityKeys: null },
    fast,
  );
  await account.add(
    emptyEntry({
      website: "github.com",
      username: "ana",
      password: "Secret-1",
    }),
  );

  root = document.createElement("div");
  document.body.replaceChildren(root);
  context = await startApp(
    root,
    testPlatform({ backButton: (handler) => void (pressBack = handler) }),
    "10.0.0",
  );
  context.setAccount(account);
  context.show({ name: "main", section: "vault" });
  await settle();
});

describe.skipIf(serverMissing)("the Android back button", () => {
  test("closes the top dialog first, then the open item, then leaves the app", async () => {
    [...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")]
      .find((row) => row.textContent?.includes("github.com"))!
      .click();
    await settle();
    button("Delete")!.click();
    await settle();
    expect(state()).toEqual({ dialog: true, menu: false, item: "github.com" });

    expect(pressBack()).toBe(true);
    await settle();
    expect(state().dialog).toBe(false);
    expect(account.entries).toHaveLength(1);

    expect(pressBack()).toBe(true);
    await settle();
    expect(state()).toEqual({ dialog: false, menu: false, item: null });

    expect(pressBack()).toBe(false);
  });

  test("closes a menu before anything else", async () => {
    button("Add password")!.click();
    await settle();
    expect(state().menu).toBe(true);

    expect(pressBack()).toBe(true);
    expect(state().menu).toBe(false);
    expect(pressBack()).toBe(false);
  });

  test("goes from another page back to the vault", async () => {
    context.show({ name: "main", section: "settings" });
    await settle();
    expect(pressBack()).toBe(true);
    await settle();
    expect(root.querySelector("input[type=search]")).not.toBeNull();
    expect(pressBack()).toBe(false);
  });

  test("forgets layers of a page that was left and does not repeat a closed dialog", async () => {
    button("Add password")!.click();
    await settle();
    [...document.querySelectorAll<HTMLElement>("[role=menuitem]")]
      .find((item) => label(item) === "Secure note")!
      .click();
    await settle();
    [...document.querySelectorAll<HTMLButtonElement>("dialog[open] button")]
      .find((candidate) => label(candidate) === "Cancel")!
      .click();
    await settle();
    expect(state().dialog).toBe(false);

    context.show({ name: "main", section: "generator" });
    await settle();
    expect(pressBack()).toBe(true);
    await settle();
    expect(pressBack()).toBe(false);
  });

  test("returns from creating an account to signing in", async () => {
    context.setAccount(null);
    context.show({ name: "register" });
    await settle();
    expect(pressBack()).toBe(true);
    await settle();
    expect(root.querySelector("input[name=email]")).toBeNull();
    expect(pressBack()).toBe(false);
  });
});
