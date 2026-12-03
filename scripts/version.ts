// Sets the app version everywhere it is written down:
//   bun run bump 10.1.0
// Tauri reads it from Cargo.toml, the web app and extensions from package.json,
// Flathub from the metainfo releases and screenshot links, and `cargo build --locked` needs Cargo.lock to match.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const versionFiles = {
	packageJson: "package.json",
	cargoToml: "src-tauri/Cargo.toml",
	cargoLock: "src-tauri/Cargo.lock",
	metainfo: "flatpak/com.rabbit_company.passky.metainfo.xml",
} as const;

export type VersionFiles = Record<keyof typeof versionFiles, string>;

const semver = /^\d+\.\d+\.\d+$/;
const patterns = {
	packageJson: /^(\t"version": ")([^"]+)(")/m,
	cargoToml: /^(\[package\]\n(?:.*\n)*?version = ")([^"]+)(")/m,
	cargoLock: /^(name = "passky"\nversion = ")([^"]+)(")/m,
	metainfo: /<release version="([^"]+)"/,
};

function found(text: string, pattern: RegExp, file: string, group = 2): string {
	const match = text.match(pattern);
	if (!match) throw new Error(`No version found in ${file}`);
	return match[group]!;
}

/** The version each file states, for checking that they agree. */
export function versionsIn(files: VersionFiles): Record<keyof VersionFiles, string> {
	return {
		packageJson: found(files.packageJson, patterns.packageJson, versionFiles.packageJson),
		cargoToml: found(files.cargoToml, patterns.cargoToml, versionFiles.cargoToml),
		cargoLock: found(files.cargoLock, patterns.cargoLock, versionFiles.cargoLock),
		metainfo: found(files.metainfo, patterns.metainfo, versionFiles.metainfo, 1),
	};
}

export function bumped(files: VersionFiles, version: string, date: string): VersionFiles {
	if (!semver.test(version)) throw new Error(`Use a version like 10.1.0, not "${version}"`);
	const set = (text: string, pattern: RegExp, file: string) => {
		found(text, pattern, file);
		return text.replace(pattern, `$1${version}$3`);
	};

	const releases = files.metainfo.match(/^(\t*)<releases>\n/m);
	if (!releases) throw new Error(`No <releases> in ${versionFiles.metainfo}`);
	const indent = `${releases[1]}\t`;
	// Screenshots link to the images of the release tag, so Flathub shows the ones of the version it ships.
	const screenshots = files.metainfo.replace(/(raw\.githubusercontent\.com\/Rabbit-Company\/Passky-Client\/)v[^/]+\//g, `$1v${version}/`);
	const metainfo = screenshots.includes(`<release version="${version}"`)
		? screenshots
		: screenshots.replace(
				releases[0],
				`${releases[0]}${indent}<release version="${version}" date="${date}">\n${indent}\t<description>\n${indent}\t\t<p>Describe what changed in ${version}.</p>\n${indent}\t</description>\n${indent}</release>\n`,
			);

	return {
		packageJson: set(files.packageJson, patterns.packageJson, versionFiles.packageJson),
		cargoToml: set(files.cargoToml, patterns.cargoToml, versionFiles.cargoToml),
		cargoLock: set(files.cargoLock, patterns.cargoLock, versionFiles.cargoLock),
		metainfo,
	};
}

export function readVersionFiles(root: string): VersionFiles {
	return Object.fromEntries(Object.entries(versionFiles).map(([key, path]) => [key, readFileSync(join(root, path), "utf8")])) as VersionFiles;
}

if (import.meta.main) {
	const version = process.argv[2] ?? "";
	const root = join(import.meta.dir, "..");
	const next = bumped(readVersionFiles(root), version, new Date().toISOString().slice(0, 10));
	for (const [key, path] of Object.entries(versionFiles)) writeFileSync(join(root, path), next[key as keyof VersionFiles]);
	console.log(`Passky is now version ${version}. Write the release notes in ${versionFiles.metainfo}.`);
}
