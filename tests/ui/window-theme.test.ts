import { describe, expect, test } from "bun:test";

import { startApp } from "../../src/ui/app.ts";
import { testPlatform } from "./support.ts";

describe("the desktop title bar", () => {
  test("follows the theme chosen in Passky", async () => {
    const themes: ("light" | "dark" | null)[] = [];
    const root = document.createElement("div");
    document.body.replaceChildren(root);
    const context = await startApp(
      root,
      testPlatform({
        name: "app",
        setWindowTheme: async (theme) => void themes.push(theme),
      }),
      "10.0.0",
    );

    expect(themes.at(-1)).toBeNull();
    await context.updateSettings({ theme: "dark" });
    expect(themes.at(-1)).toBe("dark");
    await context.updateSettings({ theme: "light" });
    expect(themes.at(-1)).toBe("light");
    await context.updateSettings({ theme: "system" });
    expect(themes.at(-1)).toBeNull();
  });
});
