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
let counter = 0;
let root: HTMLElement;
let context: Context;
let account: Account;
let platform: ReturnType<typeof testPlatform>;

async function until(check: () => boolean, timeout = 10_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeout) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

const buttonNamed = (scope: ParentNode, name: string) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) =>
      candidate.textContent?.trim() === name ||
      candidate.getAttribute("aria-label") === name,
  );
const overview = () =>
  root.querySelector<HTMLElement>("section[aria-label='Security check']");
const rows = () =>
  [...root.querySelectorAll<HTMLElement>("ul[role=list] > li")].map(
    (row) => row.textContent ?? "",
  );

beforeAll(async () => {
  if (serverMissing) return;
  server = await startServer();
});

afterAll(async () => {
  if (serverMissing) return;
  await server.stop();
});

beforeEach(async () => {
  for (const dialog of document.querySelectorAll("dialog")) dialog.remove();
  root = document.createElement("div");
  document.body.replaceChildren(root);
  platform = testPlatform();
  context = await startApp(root, platform, "10.0.0");
  counter += 1;
  account = await register(
    server.url,
    `overviewuser${counter}`,
    `overview${counter}@example.com`,
    "correct horse battery staple",
    { pins: new KdfPins(memoryStore()), securityKeys: null },
    fast,
  );
  await account.import([
    emptyEntry({
      website: "weak.example",
      username: "alice",
      password: "password",
    }),
    emptyEntry({
      website: "first.example",
      username: "bob",
      password: "Correct-Horse-Battery-Staple-2026!",
    }),
    emptyEntry({
      website: "second.example",
      username: "carol",
      password: "Correct-Horse-Battery-Staple-2026!",
    }),
  ]);
  context.setAccount(account);
  context.show({ name: "main", section: "vault" });
});

describe.skipIf(serverMissing)("the security check", () => {
  test("counts weak and reused passwords and opens them as a filter", async () => {
    await until(() => overview() !== null);
    expect(overview()!.textContent).toContain("Weak passwords1");
    expect(overview()!.textContent).toContain("Reused passwords2");

    buttonNamed(overview()!, "Reused passwords2")!.click();
    await until(() => rows().length === 2);
    expect(rows().join(" ")).toContain("first.example");
    expect(rows().join(" ")).toContain("second.example");
    expect(
      root.querySelector("[role=tab][aria-selected=true]")!.textContent,
    ).toContain("Reused passwords");
  });

  test("reports a healthy vault", async () => {
    const healthy = await register(
      server.url,
      `overviewhealthy${counter}`,
      `healthy${counter}@example.com`,
      "correct horse battery staple",
      { pins: new KdfPins(memoryStore()), securityKeys: null },
      fast,
    );
    await healthy.add(
      emptyEntry({
        website: "strong.example",
        username: "dave",
        password: "x7#Lq9!vR2@mZ8$wT4^nB6&k",
      }),
    );
    context.setAccount(healthy);
    context.show({ name: "main", section: "vault" });

    await until(
      () =>
        overview()?.textContent?.includes(
          "Your passwords look strong and unique.",
        ) === true,
    );
    expect(buttonNamed(overview()!, "Weak passwords0")!.disabled).toBe(true);
  });
});

describe.skipIf(serverMissing)("old passwords", () => {
  test("are counted, filtered and explained on the item", async () => {
    const aged = await register(
      server.url,
      `overviewaged${counter}`,
      `aged${counter}@example.com`,
      "correct horse battery staple",
      { pins: new KdfPins(memoryStore()), securityKeys: null },
      fast,
    );
    await aged.import([
      {
        ...emptyEntry({
          website: "ancient.example",
          username: "erin",
          password: "x7#Lq9!vR2@mZ8$wT4^nB6&k",
        }),
        createdAt: "2020-02-03T00:00:00.000Z",
      } as Parameters<Account["import"]>[0][number],
    ]);
    await aged.add(
      emptyEntry({
        website: "recent.example",
        username: "fred",
        password: "q8$Lm3!vR7@zZ1#wT9^nB2&p",
      }),
    );
    context.setAccount(aged);
    context.show({ name: "main", section: "vault" });

    await until(
      () => overview()?.textContent?.includes("Old passwords1") === true,
    );
    buttonNamed(overview()!, "Old passwords1")!.click();
    await until(() => rows().length === 1);
    expect(rows()[0]).toContain("ancient.example");

    [...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")]
      .find((button) => button.textContent?.includes("ancient.example"))!
      .click();
    await until(
      () => root.textContent?.includes("Consider changing it.") === true,
    );
    expect(root.querySelector("article")!.textContent).toContain("Created ");

    await context.updateSettings({ passwordAgeMonths: 0 });
    context.show({ name: "main", section: "vault" });
    await until(() => overview() !== null);
    expect(overview()!.textContent).not.toContain("Old passwords");
  });
});

describe.skipIf(serverMissing)("empty results", () => {
  test("offer to clear a search that finds nothing", async () => {
    const search = root.querySelector<HTMLInputElement>("input[type=search]")!;
    search.value = "nothing like this";
    search.dispatchEvent(new Event("input", { bubbles: true }));

    await until(
      () =>
        root.textContent?.includes("Nothing matches “nothing like this”") ===
        true,
    );
    buttonNamed(root, "Clear search")!.click();
    await until(() => rows().length === 3);
    expect(search.value).toBe("");
  });
});

describe.skipIf(serverMissing)("copy buttons", () => {
  test("turn into a checkmark for a moment after copying", async () => {
    [...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")]
      .find((button) => button.textContent?.includes("weak.example"))!
      .click();
    const copy = await (async () => {
      await until(() => buttonNamed(root, "Copy Username") !== undefined);
      return buttonNamed(root, "Copy Username")!;
    })();
    const before = copy.innerHTML;

    copy.click();
    await until(() => platform.copied.includes("alice"));
    await until(() => copy.innerHTML !== before);
    await until(() => copy.innerHTML === before, 3_000);
  });
});
