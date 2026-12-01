import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { emptyEntry } from "@rabbit-company/passky-api";

import { register, signIn } from "../../src/core/connect.ts";
import { KdfPins } from "../../src/core/kdf-pins.ts";
import { memoryStore } from "../../src/platform/storage.ts";
import { startApp } from "../../src/ui/app.ts";
import { serverMissing, startServer } from "../support/server.ts";
import { testPlatform } from "./support.ts";

const fast = { memory: 19_456, iterations: 2, parallelism: 1 };
const password = "correct horse battery staple";
const options = () => ({
  pins: new KdfPins(memoryStore()),
  securityKeys: null,
});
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

async function until(check: () => boolean): Promise<void> {
  for (let wait = 0; wait < 500 && !check(); wait += 1) await Bun.sleep(20);
  if (!check()) throw new Error("timed out");
}

test.skipIf(serverMissing)(
  "remembered Android apps are listed on the login and can be forgotten",
  async () => {
    const account = await register(
      server.url,
      "loginapps1",
      "loginapps1@example.com",
      password,
      options(),
      fast,
    );
    await account.add(
      emptyEntry({
        website: "github.com",
        username: "ana",
        password: "Secret-1",
        data: JSON.stringify({
          apps: ["com.github.android", "org.example.app"],
        }),
      }),
    );

    const root = document.createElement("div");
    document.body.replaceChildren(root);
    const context = await startApp(root, testPlatform(), "10.0.0");
    context.setAccount(account);
    context.show({ name: "main", section: "vault" });
    await until(() =>
      [...root.querySelectorAll("ul[role=list] li button")].some((row) =>
        row.textContent?.includes("github.com"),
      ),
    );
    [...root.querySelectorAll<HTMLButtonElement>("ul[role=list] li button")]
      .find((row) => row.textContent?.includes("github.com"))!
      .click();

    await until(() => root.textContent?.includes("Android apps") === true);
    expect(root.textContent).toContain("com.github.android");
    root
      .querySelector<HTMLButtonElement>(
        "button[aria-label='Forget com.github.android']",
      )!
      .click();

    await until(() => JSON.parse(account.entries[0]!.data).apps.length === 1);
    const fresh = (await signIn(server.url, "loginapps1", password, options()))
      .account!;
    expect(JSON.parse(fresh.entries[0]!.data)).toEqual({
      apps: ["org.example.app"],
    });
    await until(() => !root.textContent?.includes("com.github.android"));
  },
);
