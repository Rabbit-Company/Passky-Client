import { afterAll, expect, test } from "bun:test";

import { startApp } from "../../src/ui/app.ts";
import { testPlatform } from "./support.ts";

const legacyInfo = {
  error: 0,
  info: "Successful",
  version: "9.0.0",
  location: "US",
  users: 1,
  maxUsers: 100,
  passwords: 0,
  maxPasswords: 1000,
};
const fake = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (request) => {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/"))
      return Response.json({ error: 404, info: "Not found" }, { status: 404 });
    return Response.json(
      url.searchParams.get("action") === "getInfo"
        ? legacyInfo
        : { error: 0, info: "Successful", kdf: null },
    );
  },
});
const url = `http://127.0.0.1:${fake.port}`;

afterAll(() => fake.stop(true));

function set(root: HTMLElement, selector: string, value: string) {
  const input = root.querySelector<HTMLInputElement>(selector)!;
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function until(check: () => boolean, timeout = 5000) {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeout) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

test("refuses a server that offers weaker security than the pinned parameters", async () => {
  const platform = testPlatform();
  await platform.store.set(
    `kdf:${url}:e2etauri`,
    "$argon2id$v=19$m=19456,t=2,p=1$c29tZXJhbmRvbXNhbHQxMg",
  );
  const root = document.createElement("div");
  document.body.append(root);
  await startApp(root, platform, "10.0.0");

  [...root.querySelectorAll("button")]
    .find((button) => button.textContent === "Custom server")!
    .click();
  set(root, "input[name=server]", url);
  set(root, "input[name=username]", "e2etauri");
  set(root, "input[name=password]", "Correct-Horse-Battery-Staple-2026!");
  root.querySelector("form")!.requestSubmit();

  await until(
    () => !root.querySelector("[role=alert]")!.hasAttribute("hidden"),
  );
  expect(root.querySelector("[role=alert]")!.textContent).toContain(
    "weaker security",
  );
});

test("signs in to the official servers without a custom address", async () => {
  const original = globalThis.fetch;
  const requested: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    requested.push(String(input));
    return Response.json({ error: 1, info: "Username is invalid!" });
  }) as typeof fetch;

  try {
    const root = document.createElement("div");
    document.body.append(root);
    await startApp(root, testPlatform(), "10.0.0");

    set(root, "input[name=username]", "someuser1");
    set(root, "input[name=password]", "Correct-Horse-Battery-Staple-2026!");
    root.querySelector("form")!.requestSubmit();

    await until(() => requested.length > 0);
    expect(requested[0]).toBe("https://eu.passky.org/api/v1/server");
  } finally {
    globalThis.fetch = original;
  }
});

test.each(["sign-in", "register"] as const)(
  "the %s form has no hidden required fields",
  async (screen) => {
    const root = document.createElement("div");
    document.body.append(root);
    const context = await startApp(root, testPlatform(), "10.0.0");
    context.show({ name: screen });

    const hiddenRequired = [
      ...root.querySelectorAll<HTMLInputElement>(
        "input[required], textarea[required]",
      ),
    ].filter((input) => input.closest("[hidden]") !== null || input.hidden);

    expect(hiddenRequired.map((input) => input.name)).toEqual([]);
  },
);
