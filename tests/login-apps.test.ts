import { describe, expect, test } from "bun:test";

import {
  isAppPackage,
  loginApps,
  rememberableApp,
  withLoginApps,
} from "../src/core/login-apps.ts";

describe("apps remembered on a login", () => {
  test("are read only from valid package names", () => {
    expect(loginApps("")).toEqual([]);
    expect(loginApps("not json")).toEqual([]);
    expect(
      loginApps(
        JSON.stringify({
          apps: ["com.github.android", "not a package", 5, "x"],
        }),
      ),
    ).toEqual(["com.github.android"]);
  });

  test("are added and removed without losing other data", () => {
    const data = withLoginApps(JSON.stringify({ other: 1 }), [
      "com.github.android",
      "com.github.android",
      "org.example.app",
    ]);
    expect(JSON.parse(data)).toEqual({
      other: 1,
      apps: ["com.github.android", "org.example.app"],
    });
    expect(withLoginApps(data, [])).toBe(JSON.stringify({ other: 1 }));
    expect(withLoginApps(withLoginApps("", ["com.a.b"]), [])).toBe("");
  });

  test("never include browsers", () => {
    expect(isAppPackage("com.android.chrome")).toBe(true);
    expect(rememberableApp("com.android.chrome")).toBe(false);
    expect(rememberableApp("org.mozilla.firefox")).toBe(false);
    expect(rememberableApp("com.github.android")).toBe(true);
    expect(rememberableApp(null)).toBe(false);
  });
});
