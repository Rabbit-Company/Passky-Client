import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { createKdf, deriveKeys } from "@rabbit-company/passky-api";

import { startApp } from "../../src/ui/app.ts";
import type { Context } from "../../src/ui/context.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

const password = "4d7f2a9c1e8b";
const fast = { memory: 19_456, iterations: 2, parallelism: 1 };

setDefaultTimeout(120_000);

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

async function until(check: () => boolean, timeout = 15_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeout) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

const openDialog = () =>
  document.querySelector<HTMLDialogElement>("dialog[open]");
const buttonNamed = (scope: ParentNode, name: string) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === name,
  );

function type(scope: ParentNode, selector: string, value: string): void {
  const input = scope.querySelector<HTMLInputElement>(selector)!;
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function account(kdf: string | null): Promise<string> {
  counter += 1;
  const username = `upgradeuser${counter}`;
  const keys = await deriveKeys(username, password, kdf);
  await server.api.createAccount(
    username,
    keys.authenticationHash,
    `${username}@example.com`,
    kdf,
  );
  return username;
}

async function signedIn(
  username: string,
): Promise<{ root: HTMLElement; context: Context }> {
  const root = document.createElement("div");
  document.body.append(root);
  const context = await startApp(root, testPlatform(), "10.0.0");

  buttonNamed(root, "Custom server")!.click();
  type(root, "input[name=server]", server.url);
  type(root, "input[name=username]", username);
  type(root, "input[name=password]", password);
  root.querySelector("form")!.requestSubmit();

  await until(() => context.account !== null && !context.account.locked);
  return { root, context };
}

test.skipIf(serverMissing)(
  "offers legacy accounts an upgrade once after signing in",
  async () => {
    const { context } = await signedIn(await account(null));

    await until(
      () =>
        openDialog()?.textContent?.includes("Upgrade your account security") ??
        false,
    );
    const dialog = openDialog()!;
    expect(dialog.textContent).toContain("Passky apps older than version 10");

    buttonNamed(dialog, "Later")!.click();
    await until(() => openDialog() === null);

    context.unlocked("password");
    await Bun.sleep(200);
    expect(openDialog()).toBeNull();
    expect(context.account!.canUpgradeSecurity).toBe(true);
  },
);

test.skipIf(serverMissing)("upgrades from the offer", async () => {
  const username = await account(null);
  await signedIn(username);

  await until(() => openDialog() !== null);
  const dialog = openDialog()!;
  type(dialog, "input[name=password]", password);
  dialog.querySelector("form")!.requestSubmit();
  await until(() => openDialog() === null);

  const { kdf } = await server.api
    .getKdf(username)
    .then((result) => ({ kdf: "kdf" in result ? result.kdf : null }));
  expect(kdf).toStartWith("$argon2id$");
});

test.skipIf(serverMissing)(
  "does not offer anything to upgraded accounts",
  async () => {
    const { context } = await signedIn(await account(createKdf(fast)));

    await Bun.sleep(300);
    expect(openDialog()).toBeNull();
    expect(context.account!.canUpgradeSecurity).toBe(false);
  },
);
