import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cargoSources, localManifest, pinnedManifest } from "../scripts/flatpak.ts";

const root = join(import.meta.dir, "..");
const manifest = readFileSync(join(root, "flatpak", "com.rabbit_company.passky.yml"), "utf8");
const checksum = "a".repeat(64);
const lock = `version = 4

[[package]]
name = "passky"
version = "10.0.0"

[[package]]
name = "zeroize"
version = "1.8.1"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "${checksum}"
`;

describe("the Flathub sources", () => {
	test("vendor every crate from crates.io with its Cargo.lock checksum", () => {
		const sources = cargoSources(lock);
		expect(sources).toHaveLength(3);
		expect(sources[0]).toEqual({
			type: "archive",
			"archive-type": "tar-gzip",
			url: "https://static.crates.io/crates/zeroize/zeroize-1.8.1.crate",
			sha256: checksum,
			dest: "cargo/vendor/zeroize-1.8.1",
		});
		expect(JSON.parse(sources[1]!.contents as string)).toEqual({ package: checksum, files: {} });
		expect(sources[2]!.contents).toContain('replace-with = "vendored-sources"');
	});

	test("cover every crate the app uses", () => {
		const cargoLock = readFileSync(join(root, "src-tauri", "Cargo.lock"), "utf8");
		const crates = cargoLock.match(/^source = "registry\+/gm)!.length;
		expect(cargoSources(cargoLock).filter((source) => source.type === "archive")).toHaveLength(crates);
	});

	test("refuse a crate they can not vendor", () => {
		expect(() => cargoSources(lock.replace(/source = .*/, 'source = "git+https://example.com/zeroize"'))).toThrow("can not vendor");
	});
});

describe("the Flathub manifest", () => {
	test("is pinned to the release tag, its commit and its frontend", () => {
		const pinned = pinnedManifest(manifest, "10.1.0", "b".repeat(40), "c".repeat(64));
		expect(pinned).toContain("tag: v10.1.0\n");
		expect(pinned).toContain(`commit: "${"b".repeat(40)}"\n`);
		expect(pinned).toContain(`/releases/download/v10.1.0/Passky_10.1.0_frontend.tar.gz\n        sha256: "${"c".repeat(64)}"\n`);
		expect(pinnedManifest(pinned, "10.1.0", "b".repeat(40), "c".repeat(64))).toBe(pinned);
	});

	test("builds offline and installs the files Flathub checks", () => {
		expect(manifest).not.toContain("build-args");
		expect(manifest).toContain("cargo build --offline");
		for (const file of ["desktop", "metainfo.xml", "svg"]) expect(manifest).toContain(`flatpak/com.rabbit_company.passky.${file} `);
	});

	test("builds this checkout for the release workflow", () => {
		const local = localManifest(manifest) as { modules: { sources: unknown[] }[] };
		expect(local.modules[0]!.sources).toEqual([
			expect.objectContaining({ type: "dir", path: "../.." }),
			{ type: "dir", path: "../app", dest: "dist/app" },
			"generated-sources.json",
		]);
	});
});
