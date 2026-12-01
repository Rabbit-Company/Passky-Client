import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "node:fs";

const root = `${import.meta.dir}/../src`;
const files = [...new Glob("**/*.ts").scanSync({ cwd: root })].map((path) => ({
  path,
  source: readFileSync(`${root}/${path}`, "utf8"),
}));

const forbidden: [string, RegExp][] = [
  ["innerHTML", /\.innerHTML\b/],
  ["outerHTML", /\.outerHTML\b/],
  ["insertAdjacentHTML", /insertAdjacentHTML\s*\(/],
  ["document.write", /document\.write(?:ln)?\s*\(/],
  ["DOMParser", /\bDOMParser\b/],
  ["createContextualFragment", /createContextualFragment\s*\(/],
  ["eval", /(?<![\w.])eval\s*\(/],
  ["new Function", /\bnew\s+Function\s*\(/],
  ["string timers", /\bset(?:Timeout|Interval)\s*\(\s*["'`]/],
  ["javascript urls", /["'`]\s*javascript:/i],
  ["event attributes", /setAttribute\s*\(\s*["'`]on/i],
  ["inline styles from data", /\.style\.cssText\s*=/],
];

describe("client source", () => {
  test("exists", () => {
    expect(files.length).toBeGreaterThan(5);
  });

  test("contains hidden labels inside every scrolling area", () => {
    const scrolling = files.flatMap((file) =>
      [...file.source.matchAll(/"([^"]*\boverflow(?:-y)?-auto\b[^"]*)"/g)].map(
        (match) => ({ path: file.path, classes: match[1]!.split(" ") }),
      ),
    );

    expect(scrolling.length).toBeGreaterThan(3);
    expect(
      scrolling.filter((area) => !area.classes.includes("relative")),
    ).toEqual([]);
  });

  test.each(forbidden)("never uses %s", (_name, pattern) => {
    const offenders = files
      .filter((file) => file.path !== "ui/dom.ts" && pattern.test(file.source))
      .map((file) => file.path);

    expect(offenders).toEqual([]);
  });
});
