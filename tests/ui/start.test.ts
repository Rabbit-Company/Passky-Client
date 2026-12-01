import { expect, test } from "bun:test";

import { startApp } from "../../src/ui/app.ts";
import { testPlatform } from "./support.ts";

test("starts on the sign in screen", async () => {
  const root = document.createElement("div");
  document.body.append(root);

  await startApp(root, testPlatform(), "10.0.0");

  expect(root.querySelector("h1")?.textContent).toBe("Sign in to Passky");
  expect(root.querySelector("input[name=username]")).not.toBeNull();
}, 5000);
