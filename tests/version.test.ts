import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
	appleVersionFiles,
	bumped,
	bumpedApple,
	changelogPath,
	changelogPlaceholder,
	readVersionFiles,
	versionCode,
	versionsIn,
	type VersionFiles,
} from "../scripts/version.ts";

const root = join(import.meta.dir, "..");

describe("the app version", () => {
	test("is the same in every file that states it", () => {
		const versions = versionsIn(readVersionFiles(root));
		expect(versions).toEqual({
			packageJson: versions.packageJson,
			cargoToml: versions.packageJson,
			cargoLock: versions.packageJson,
			metainfo: versions.packageJson,
			tauriConf: versions.packageJson,
		});
	});

	test("has an F-Droid changelog of at most 500 characters", () => {
		const path = join(root, changelogPath(versionsIn(readVersionFiles(root)).packageJson));
		expect(existsSync(path)).toBe(true);
		const changelog = readFileSync(path, "utf8");
		expect(changelog).not.toContain(changelogPlaceholder);
		expect(changelog.length).toBeLessThanOrEqual(500);
	});

	test("has its release notes written", () => {
		expect(readVersionFiles(root).metainfo).not.toContain("Describe what changed");
	});

	test("reaches Tauri from package.json, not a second copy in tauri.conf.json", () => {
		// Without a version in tauri.conf.json, Tauri writes no tauri.properties and Android builds get version 1.0.
		const config = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"));
		expect(config.version).toBe("../package.json");
	});
});

describe("bumping the version", () => {
	test("sets the version of the iOS app and of each of its extensions", () => {
		const root = join(import.meta.dir, "..");
		const current = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version as string;
		for (const path of appleVersionFiles) {
			const text = readFileSync(join(root, path), "utf8");
			expect(text).toContain(current);
			const next = bumpedApple(text, "99.1.2");
			expect(next).not.toContain(current);
			expect(next.match(/99\.1\.2/g)?.length).toBe(path.endsWith(".yml") ? 6 : 2);
		}
		expect(() => bumpedApple("", "10.1")).toThrow();
	});

	const files: VersionFiles = {
		packageJson: '{\n\t"name": "passky-client",\n\t"version": "10.0.0",\n\t"devDependencies": { "x": "1.0.0" }\n}\n',
		cargoToml: '[package]\nname = "passky"\nversion = "10.0.0"\n\n[dependencies]\ntauri = { version = "2.13.0" }\n',
		cargoLock: '[[package]]\nname = "pango"\nversion = "0.18.3"\n\n[[package]]\nname = "passky"\nversion = "10.0.0"\n',
		metainfo: '<component>\n\t<releases>\n\t\t<release version="10.0.0" date="2026-12-01">\n\t\t</release>\n\t</releases>\n</component>\n',
		tauriConf: '{\n\t"bundle": {\n\t\t"android": {\n\t\t\t"versionCode": 10000000\n\t\t}\n\t}\n}\n',
	};

	test("changes every file and only the app's own version", () => {
		const next = bumped(files, "10.1.0", "2026-12-24");

		expect(versionsIn(next)).toEqual({ packageJson: "10.1.0", cargoToml: "10.1.0", cargoLock: "10.1.0", metainfo: "10.1.0", tauriConf: "10.1.0" });
		expect(JSON.parse(next.tauriConf).bundle.android.versionCode).toBe(10001000);
		expect(next.packageJson).toContain('"x": "1.0.0"');
		expect(next.cargoToml).toContain('tauri = { version = "2.13.0" }');
		expect(next.cargoLock).toContain('name = "pango"\nversion = "0.18.3"');
		expect(next.metainfo).toContain('\t\t<release version="10.1.0" date="2026-12-24">\n\t\t\t<description>');
		expect(next.metainfo.indexOf("10.1.0")).toBeLessThan(next.metainfo.indexOf("10.0.0"));
	});

	test("does not add the same release twice", () => {
		const twice = bumped(bumped(files, "10.1.0", "2026-12-24"), "10.1.0", "2026-12-25");
		expect(twice.metainfo.match(/version="10\.1\.0"/g)).toHaveLength(1);
	});

	test("points the screenshots at the new release tag", () => {
		const image = "https://raw.githubusercontent.com/Rabbit-Company/Passky-Client/v10.0.0/docs/images/vault-light.png";
		const next = bumped({ ...files, metainfo: files.metainfo.replace("</component>", `<image>${image}</image>\n</component>`) }, "10.1.0", "2026-12-24");
		expect(next.metainfo).toContain(image.replace("v10.0.0", "v10.1.0"));
	});

	test("gives Android the version code Tauri would compute", () => {
		expect(versionCode("10.0.1")).toBe(10000001);
		expect(versionCode("10.12.345")).toBe(10012345);
		expect(versionsIn(bumped(files, "11.2.3", "2026-12-24")).tauriConf).toBe("11.2.3");
	});

	test("refuses anything but a plain version number", () => {
		for (const wrong of ["", "v10.1.0", "10.1", "10.1.0-beta"]) expect(() => bumped(files, wrong, "2026-12-24")).toThrow();
	});
});
