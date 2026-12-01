import { describe, expect, test } from "bun:test";
import { emptyEntry, type StoredEntry } from "@rabbit-company/passky-api";

import {
  filterEntries,
  olderThan,
  passwordHealth,
} from "../src/core/search.ts";

const entry = (
  id: number,
  password: string,
  extra: Partial<StoredEntry> = {},
): StoredEntry =>
  ({
    ...emptyEntry({ website: `site${id}.example`, username: "user", password }),
    id,
    ...extra,
  }) as StoredEntry;

describe("the password security check", () => {
  const entries = [
    entry(1, "password"),
    entry(2, "Correct-Horse-Battery-Staple-2026!"),
    entry(3, "Correct-Horse-Battery-Staple-2026!"),
    entry(4, "x7#Lq9!vR2@mZ8$wT4^nB6&k"),
    entry(5, "", { kind: "ssh-key" }),
    entry(6, "password", { kind: "pgp-key" }),
  ];

  test("finds weak and reused login passwords only", () => {
    const health = passwordHealth(entries);
    expect([...health.weak]).toEqual([1]);
    expect([...health.reused].sort()).toEqual([2, 3]);
  });

  test("filters the vault by each check", () => {
    expect(
      filterEntries(entries, { kind: "check", check: "weak" }).map(
        (item) => item.id,
      ),
    ).toEqual([1]);
    expect(
      filterEntries(entries, { kind: "check", check: "reused" }).map(
        (item) => item.id,
      ),
    ).toEqual([2, 3]);
  });

  test("is quiet for an empty vault", () => {
    const health = passwordHealth([]);
    expect(health.weak.size + health.reused.size).toBe(0);
  });
});

describe("old passwords", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  const aged = [
    entry(1, "x7#Lq9!vR2@mZ8$wT4^nB6&k", {
      passwordChangedAt: "2025-06-01T00:00:00Z",
    }),
    entry(2, "q8$Lm3!vR7@zZ1#wT9^nB2&p", {
      passwordChangedAt: "2026-10-01T00:00:00Z",
    }),
    entry(3, "k2#Rq5!vR9@mZ4$wT7^nB3&x"),
    entry(4, "", {
      kind: "ssh-key",
      passwordChangedAt: "2020-01-01T00:00:00Z",
    }),
  ];

  test("are logins not changed within the chosen time", () => {
    expect([...passwordHealth(aged, 12, now).old]).toEqual([1]);
    expect([...passwordHealth(aged, 6, now).old]).toEqual([1]);
    expect([...passwordHealth(aged, 24, now).old]).toEqual([]);
    expect([...passwordHealth(aged, 0, now).old]).toEqual([]);
  });

  test("ignore unknown dates and the never setting", () => {
    expect(olderThan(undefined, 12, now)).toBe(false);
    expect(olderThan("2000-01-01T00:00:00Z", 0, now)).toBe(false);
    expect(olderThan("2025-11-28T00:00:00Z", 12, now)).toBe(true);
    expect(olderThan("2025-11-30T00:00:00Z", 12, now)).toBe(false);
  });

  test("can be shown as a filter", () => {
    expect(
      filterEntries(aged, { kind: "check", check: "old", months: 12 }).map(
        (item) => item.id,
      ),
    ).toEqual([1]);
  });
});
