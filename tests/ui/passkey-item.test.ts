import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { register } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { createPasskey } from "../../src/core/passkey.ts";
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

const metaParts = (scope: ParentNode) =>
  [...scope.querySelectorAll("p")]
    .filter((line) => line.querySelector("[aria-hidden=true].w-px"))
    .map((line) =>
      [...line.children]
        .filter((part) => !part.hasAttribute("aria-hidden"))
        .map((part) => part.textContent),
    );

async function until(check: () => boolean, timeout = 10_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeout) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

describe.skipIf(serverMissing)("passkey items", () => {
  test("are listed, filtered and shown without their private key", async () => {
    const account = await register(
      server.url,
      "passkeyitems",
      "passkeyitems@example.com",
      "correct horse battery staple",
      { pins: new KdfPins(memoryStore()), securityKeys: null },
      { memory: 19_456, iterations: 2, parallelism: 1 },
    );
    const { passkey } = await createPasskey(
      {
        rp: { id: "github.com" },
        user: { id: "dXNlcg", name: "octocat" },
        challenge: "Y2hhbGxlbmdlLWNoYWxsZW5nZQ",
      },
      "https://github.com",
    );
    await account.add(
      emptyEntry({
        website: "github.com",
        username: "octocat",
        kind: "passkey",
        data: JSON.stringify(passkey),
      }),
    );
    await account.add(
      emptyEntry({
        website: "example.com",
        username: "alice",
        password: "Secret-Password-1!",
      }),
    );

    const root = document.createElement("div");
    document.body.replaceChildren(root);
    const context = await startApp(root, testPlatform(), "10.0.0");
    context.setAccount(account);
    context.show({ name: "main", section: "vault" });

    await until(() =>
      metaParts(root).some((parts) => parts.join("|") === "Passkey|octocat"),
    );
    const chip = [
      ...root.querySelectorAll<HTMLButtonElement>("[role=tab]"),
    ].find((tab) => tab.textContent?.startsWith("Passkeys"))!;
    expect(chip.textContent).toContain("1");
    chip.click();
    await until(() => root.querySelectorAll("ul[role=list] > li").length === 1);

    [...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")]
      .find((button) => button.textContent?.includes("github.com"))!
      .click();
    await until(
      () =>
        root.textContent?.includes(
          "The private key stays encrypted in your vault",
        ) === true,
    );
    const article = root.querySelector("article")!;
    expect(article.textContent).toContain("octocat");
    expect(article.textContent).toContain("Created");
    expect(article.querySelector("button[aria-label='Edit item']")).toBeNull();
    expect(root.innerHTML).not.toContain(passkey.privateKey);
  });
});
