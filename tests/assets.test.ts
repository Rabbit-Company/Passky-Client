import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

function sources(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return sources(path);
		return /\.(ts|html|css)$/.test(name) ? [path] : [];
	});
}

const referenced = [
	...new Set(sources(join(root, "src")).flatMap((file) => [...readFileSync(file, "utf8").matchAll(/["'`](assets\/[^"'`$]+)["'`]/g)].map((match) => match[1]!))),
];

describe("assets", () => {
	test("the source references assets", () => {
		expect(referenced).toContain("assets/managers/protonpass.svg");
	});

	test.each(referenced)("%s exists", (path) => {
		expect(existsSync(join(root, "src", path))).toBe(true);
	});
});
