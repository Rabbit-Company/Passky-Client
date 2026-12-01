import { describe, expect, test } from "bun:test";

import type { WindowControls } from "../../src/platform/platform.ts";
import { startApp } from "../../src/ui/app.ts";
import { titleBar } from "../../src/ui/components/title-bar.ts";
import { testPlatform } from "./support.ts";

function fakeControls() {
  let maximized = false;
  const calls: string[] = [];
  const controls: WindowControls = {
    minimize: async () => void calls.push("minimize"),
    async toggleMaximize() {
      calls.push("toggle");
      maximized = !maximized;
      window.dispatchEvent(new Event("resize"));
    },
    close: async () => void calls.push("close"),
    isMaximized: async () => maximized,
  };
  return { controls, calls };
}

const button = (scope: ParentNode, label: string) =>
  scope.querySelector<HTMLButtonElement>(`button[aria-label='${label}']`);

describe("the custom title bar", () => {
  test("moves the window from its empty area and offers the window buttons", async () => {
    const { controls, calls } = fakeControls();
    const bar = titleBar(controls);

    expect(bar.querySelector("[data-tauri-drag-region]")).not.toBeNull();
    expect(bar.textContent).toBe("");
    button(bar, "Minimize")!.click();
    button(bar, "Close")!.click();
    expect(calls).toEqual(["minimize", "close"]);
  });

  test("turns maximize into restore while maximized", async () => {
    const { controls } = fakeControls();
    const bar = titleBar(controls);

    button(bar, "Maximize")!.click();
    await Bun.sleep(10);
    expect(button(bar, "Restore")).not.toBeNull();

    button(bar, "Restore")!.click();
    await Bun.sleep(10);
    expect(button(bar, "Maximize")).not.toBeNull();
  });

  test("is added only when the window has no native frame", async () => {
    document.documentElement.classList.remove("has-title-bar");
    const root = document.createElement("div");
    document.body.replaceChildren(root);
    await startApp(root, testPlatform({ name: "app" }), "10.0.0");
    expect(document.querySelector("[data-title-bar]")).toBeNull();

    await startApp(
      root,
      testPlatform({ name: "app", windowControls: fakeControls().controls }),
      "10.0.0",
    );
    expect(document.querySelectorAll("[data-title-bar]")).toHaveLength(1);
    expect(document.documentElement.classList.contains("has-title-bar")).toBe(
      true,
    );
    document.querySelector("[data-title-bar]")!.remove();
    document.documentElement.classList.remove("has-title-bar");
  });
});
