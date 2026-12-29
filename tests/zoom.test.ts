import { describe, expect, test } from "bun:test";

import { pageHtml } from "../scripts/build.ts";

const template = await Bun.file("src/index.html").text();
const viewportOf = (html: string) => html.match(/<meta name="viewport" content="([^"]+)"/)?.[1] ?? "";

describe("pinch zoom", () => {
	test("is off in the app on iOS and Android", () => {
		const viewport = viewportOf(pageHtml("app", template));
		expect(viewport).toContain("maximum-scale=1");
		expect(viewport).toContain("user-scalable=no");
		expect(viewport).toContain("viewport-fit=cover");
	});

	test("stays on in the web vault and the browser extensions", () => {
		for (const target of ["web", "chromium", "firefox"] as const) {
			const viewport = viewportOf(pageHtml(target, template));
			expect(viewport).not.toContain("user-scalable");
			expect(viewport).not.toContain("maximum-scale");
		}
	});
});
