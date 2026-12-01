import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { startApp } from "../../src/ui/app.ts";
import { testPlatform } from "./support.ts";

const warning = (root: HTMLElement) =>
  root.querySelector<HTMLElement>("[role=note]")!;

async function serverField(): Promise<{
  root: HTMLElement;
  type(address: string): void;
}> {
  const root = document.createElement("div");
  document.body.replaceChildren(root);
  await startApp(root, testPlatform(), "10.0.0");
  [...root.querySelectorAll<HTMLButtonElement>("[role=radio]")]
    .find((radio) => radio.textContent?.trim().startsWith("Custom"))!
    .click();
  const input = root.querySelector<HTMLInputElement>("input[name=server]")!;

  return {
    root,
    type(address) {
      input.value = address;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    },
  };
}

describe("plain http servers", () => {
  test("are allowed with a warning about the unencrypted connection", async () => {
    const field = await serverField();

    field.type("http://umbrel.local:8080");
    expect(warning(field.root).hidden).toBe(false);
    expect(warning(field.root).textContent).toContain("Not encrypted (http)");
    expect(warning(field.root).title).toContain(
      "Others on the same network could take over your session.",
    );

    field.type("http://10.1.70.1:19480");
    expect(warning(field.root).hidden).toBe(false);
  });

  test("need no warning over https or on this computer", async () => {
    const field = await serverField();

    for (const address of [
      "https://passky.example.com",
      "http://localhost:8080",
      "http://127.0.0.1:19381",
    ]) {
      field.type(address);
      expect(warning(field.root).hidden).toBe(true);
    }
  });

  test("can be reached by the desktop app and the extension", () => {
    const desktop = JSON.parse(
      readFileSync(
        new URL("../../src-tauri/tauri.conf.json", import.meta.url),
        "utf8",
      ),
    ).app.security.csp as string;
    const build = readFileSync(
      new URL("../../scripts/build.ts", import.meta.url),
      "utf8",
    );
    const connect = /connect-src [^;"]+/.exec(desktop)![0];

    expect(connect.split(" ")).toContain("http:");
    expect(build).toContain(connect);
  });
});
