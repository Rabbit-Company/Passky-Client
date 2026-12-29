// Sets the app version everywhere it is written down:
//   bun run bump 10.1.0
// Tauri reads it from Cargo.toml, the web app and extensions from package.json,
// Flathub from the metainfo releases and screenshot links, and `cargo build --locked` needs Cargo.lock to match.
// F-Droid finds new releases by the Android version code in tauri.conf.json, and shows the changelog of that code
// from the fastlane folder. The bump adds one for you to write.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const versionFiles = {
	packageJson: "package.json",
	cargoToml: "src-tauri/Cargo.toml",
	cargoLock: "src-tauri/Cargo.lock",
	metainfo: "flatpak/com.rabbit_company.passky.metainfo.xml",
	tauriConf: "src-tauri/tauri.conf.json",
} as const;

export const changelogPlaceholder = "Describe what changed in";

export type VersionFiles = Record<keyof typeof versionFiles, string>;

const semver = /^\d+\.\d+\.\d+$/;
const patterns = {
	packageJson: /^(\t"version": ")([^"]+)(")/m,
	cargoToml: /^(\[package\]\n(?:.*\n)*?version = ")([^"]+)(")/m,
	cargoLock: /^(name = "passky"\nversion = ")([^"]+)(")/m,
	metainfo: /<release version="([^"]+)"/,
	tauriConf: /("android":\s*\{\s*"versionCode":\s*)(\d+)/,
};

/** The Android version code Tauri would compute itself: 10.1.2 is 10001002. */
export function versionCode(version: string): number {
	const [major, minor, patch] = version.split(".").map(Number) as [number, number, number];
	return major * 1_000_000 + minor * 1_000 + patch;
}

function versionOfCode(code: number): string {
	return `${Math.floor(code / 1_000_000)}.${Math.floor(code / 1_000) % 1_000}.${code % 1_000}`;
}

/** The F-Droid changelog of a version, at most 500 characters. */
export function changelogPath(version: string): string {
	return `fastlane/metadata/android/en-US/changelogs/${versionCode(version)}.txt`;
}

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
		tauriConf: versionOfCode(Number(found(files.tauriConf, patterns.tauriConf, versionFiles.tauriConf))),
	};
}

export function bumped(files: VersionFiles, version: string, date: string): VersionFiles {
	if (!semver.test(version)) throw new Error(`Use a version like 10.1.0, not "${version}"`);
	const set = (text: string, pattern: RegExp, file: string) => {
		found(text, pattern, file);
		return text.replace(pattern, `$1${version}$3`);
	};
	const setCode = (text: string) => {
		found(text, patterns.tauriConf, versionFiles.tauriConf);
		return text.replace(patterns.tauriConf, `$1${versionCode(version)}`);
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
		tauriConf: setCode(files.tauriConf),
	};
}

/**
 * The iOS app and its extensions state the version themselves, and the App Store wants all of them to match. Xcodegen
 * makes the Info.plist files from project.yml, so both get the new version.
 */
export const appleVersionFiles = [
	"src-tauri/gen/apple/project.yml",
	"src-tauri/gen/apple/passky_iOS/Info.plist",
	"src-tauri/gen/apple/passky_AutoFill/Info.plist",
	"src-tauri/gen/apple/passky_Safari/Info.plist",
] as const;

export function bumpedApple(text: string, version: string): string {
	if (!semver.test(version)) throw new Error(`Use a version like 10.1.0, not "${version}"`);
	return text
		.replace(/(CFBundleShortVersionString: )\d+\.\d+\.\d+/g, `$1${version}`)
		.replace(/(CFBundleVersion: ")\d+\.\d+\.\d+(")/g, `$1${version}$2`)
		.replace(/(<key>CFBundle(?:ShortVersionString|Version)<\/key>\s*<string>)\d+\.\d+\.\d+(<\/string>)/g, `$1${version}$2`);
}

export function readVersionFiles(root: string): VersionFiles {
	return Object.fromEntries(Object.entries(versionFiles).map(([key, path]) => [key, readFileSync(join(root, path), "utf8")])) as VersionFiles;
}

if (import.meta.main) {
	const version = process.argv[2] ?? "";
	const root = join(import.meta.dir, "..");
	const next = bumped(readVersionFiles(root), version, new Date().toISOString().slice(0, 10));
	for (const [key, path] of Object.entries(versionFiles)) writeFileSync(join(root, path), next[key as keyof VersionFiles]);
	for (const path of appleVersionFiles) {
		const file = join(root, path);
		if (existsSync(file)) writeFileSync(file, bumpedApple(readFileSync(file, "utf8"), version));
	}
	const changelog = join(root, changelogPath(version));
	if (!existsSync(changelog)) writeFileSync(changelog, `${changelogPlaceholder} ${version}.\n`);
	console.log(`Passky is now version ${version}. Write the release notes in ${versionFiles.metainfo} and ${changelogPath(version)}.`);
}
