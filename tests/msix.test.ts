import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { appxManifest, assets, languages, msixVersion, storeIdentity } from "../scripts/msix.ts";

const root = join(import.meta.dir, "..");
const manifest = new DOMParser().parseFromString(appxManifest("10.0.2", "Simple & secure"), "application/xml");
const element = (name: string) => manifest.getElementsByTagName(name)[0]!;

describe("the Microsoft Store package", () => {
	test("keeps the identity of the Passky product, so it replaces the published app", () => {
		const identity = element("Identity");
		expect(identity.getAttribute("Name")).toBe(storeIdentity.name);
		expect(identity.getAttribute("Publisher")).toBe(storeIdentity.publisher);
		expect(element("PublisherDisplayName").textContent).toBe(storeIdentity.publisherDisplayName);
	});

	test("has the version in the four numbers MSIX wants", () => {
		expect(element("Identity").getAttribute("Version")).toBe("10.0.2.0");
		for (const wrong of ["10.0", "v10.0.2", "10.0.2-beta"]) expect(() => msixVersion(wrong)).toThrow();
	});

	test("starts passky.exe as a full trust desktop app", () => {
		const application = element("Application");
		expect(application.getAttribute("Executable")).toBe("passky.exe");
		expect(application.getAttribute("EntryPoint")).toBe("Windows.FullTrustApplication");
		expect(element("rescap:Capability").getAttribute("Name")).toBe("runFullTrust");
	});

	test("declares every language Passky speaks", () => {
		expect([...manifest.getElementsByTagName("Resource")].map((resource) => resource.getAttribute("Language"))).toEqual([...languages]);
	});

	test("only asks for a large tile together with a wide one", () => {
		const tile = element("uap:DefaultTile");
		if (tile.hasAttribute("Square310x310Logo")) expect(tile.hasAttribute("Wide310x150Logo")).toBe(true);
	});

	test("escapes the description", () => {
		expect(element("uap:VisualElements").getAttribute("Description")).toBe("Simple & secure");
	});

	test("uses icons that exist", () => {
		for (const asset of assets) expect(existsSync(join(root, "src-tauri", "icons", asset))).toBe(true);
		const text = appxManifest("10.0.2", "x");
		for (const reference of text.match(/Assets\\[A-Za-z0-9]+\.png/g) ?? [])
			expect(assets).toContain(reference.slice("Assets\\".length) as (typeof assets)[number]);
	});

	test("is built in the release from the Cargo package passky", () => {
		expect(readFileSync(join(root, "src-tauri", "Cargo.toml"), "utf8")).toMatch(/^\[package\]\nname = "passky"/m);
	});
});
