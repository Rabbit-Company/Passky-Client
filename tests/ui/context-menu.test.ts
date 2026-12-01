import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { startApp } from "../../src/ui/app.ts";
import { testPlatform } from "./support.ts";

let root: HTMLElement;

function rightClick(target: Element): boolean {
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

beforeEach(async () => {
  root = document.createElement("div");
  document.body.replaceChildren(root);
  await startApp(root, testPlatform(), "10.0.0");
});

describe("the right-click menu", () => {
  test("is hidden on the interface", () => {
    expect(rightClick(root.querySelector("button[type=submit]")!)).toBe(true);
    expect(rightClick(root.querySelector("h1")!)).toBe(true);
  });

  test("stays in fields and on selectable text", () => {
    expect(rightClick(root.querySelector("input[name=username]")!)).toBe(false);

    const note = document.createElement("p");
    note.className = "select-text";
    note.append(document.createElement("span"));
    root.append(note);
    expect(rightClick(note.firstElementChild!)).toBe(false);
  });
});

describe("text selection", () => {
  const css = readFileSync(
    new URL("../../src/styles/app.css", import.meta.url),
    "utf8",
  );
  const source = (path: string) =>
    readFileSync(new URL(`../../src/ui/${path}`, import.meta.url), "utf8");

  test("is off for the interface and on for fields", () => {
    expect(css).toMatch(/body \{\s*@apply [^;]*\bselect-none\b/);
    expect(css).toMatch(
      /input,\s*textarea,\s*\[contenteditable="true"\] \{\s*@apply select-text;/,
    );
  });

  test("stays on for notes and key text", () => {
    expect(source("views/vault.ts")).toContain(
      '"whitespace-pre-wrap break-words select-text"',
    );
    expect(source("views/key-item.ts")).toMatch(
      /h\("pre", \{ class: "[^"]*\bselect-text\b/,
    );
  });
});
