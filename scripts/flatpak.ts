// Gets the flatpak folder ready for Flathub, or builds a manifest for this checkout:
//   bun run flatpak           after the GitHub release of the current version is published: pins
//                             flatpak/com.rabbit_company.passky.yml to its tag, commit and frontend,
//                             and writes flatpak/generated-sources.json. Copy both to the Flathub repo.
//   bun run flatpak --local   builds from this checkout and dist/app instead, as the release workflow
//                             does: writes dist/flatpak/com.rabbit_company.passky.json.
// Flathub builds without network, so generated-sources.json lists every crate in Cargo.lock for
// flatpak-builder to download first.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const repository = "Rabbit-Company/Passky-Client";
const manifestName = "com.rabbit_company.passky";
const registry = "registry+https://github.com/rust-lang/crates.io-index";

type Source = Record<string, unknown>;

interface LockedPackage {
	name: string;
	version: string;
	source?: string;
	checksum?: string;
}

/** The flatpak-builder sources that vendor every crates.io package in a Cargo.lock. */
export function cargoSources(cargoLock: string): Source[] {
	const lock = Bun.TOML.parse(cargoLock) as { package?: LockedPackage[] };
	const sources: Source[] = [];
	for (const pkg of lock.package ?? []) {
		if (pkg.source === undefined) continue;
		if (pkg.source !== registry) throw new Error(`${pkg.name} ${pkg.version} comes from ${pkg.source}, which generated-sources.json can not vendor`);
		if (!/^[0-9a-f]{64}$/.test(pkg.checksum ?? "")) throw new Error(`${pkg.name} ${pkg.version} has no checksum in Cargo.lock`);
		const dest = `cargo/vendor/${pkg.name}-${pkg.version}`;
		sources.push(
			{
				type: "archive",
				"archive-type": "tar-gzip",
				url: `https://static.crates.io/crates/${pkg.name}/${pkg.name}-${pkg.version}.crate`,
				sha256: pkg.checksum,
				dest,
			},
			{
				type: "inline",
				contents: JSON.stringify({ package: pkg.checksum, files: {} }),
				dest,
				"dest-filename": ".cargo-checksum.json",
			},
		);
	}
	sources.push({
		type: "inline",
		contents: '[source.vendored-sources]\ndirectory = "cargo/vendor"\n\n[source.crates-io]\nreplace-with = "vendored-sources"\n',
		dest: "cargo",
		"dest-filename": "config.toml",
	});
	return sources;
}

/** The Flathub manifest pinned to one release. */
export function pinnedManifest(manifest: string, version: string, commit: string, frontendSha256: string): string {
	const replace = (text: string, pattern: RegExp, value: string) => {
		if (!pattern.test(text)) throw new Error(`The manifest has no ${pattern}`);
		return text.replace(pattern, value);
	};
	let next = replace(manifest, /^(\s+tag: )v\S+$/m, `$1v${version}`);
	next = replace(next, /^(\s+commit: )"[0-9a-f]{40}"$/m, `$1"${commit}"`);
	next = replace(
		next,
		/^(\s+url: https:\/\/github\.com\/Rabbit-Company\/Passky-Client\/releases\/download\/)v[^/\s]+\/Passky_[^_\s]+_frontend\.tar\.gz\n(\s+sha256: )"[0-9a-f]{64}"$/m,
		`$1v${version}/Passky_${version}_frontend.tar.gz\n$2"${frontendSha256}"`,
	);
	return next;
}

/** The Flathub manifest changed to build this checkout, from a manifest in dist/flatpak. */
export function localManifest(manifest: string): Source {
	const parsed = Bun.YAML.parse(manifest) as { modules: { name: string; sources: (Source | string)[] }[] };
	const passky = parsed.modules.find((module) => module.name === "passky");
	if (!passky) throw new Error("The manifest has no passky module");
	passky.sources = passky.sources.map((source) => {
		if (typeof source === "string") return source;
		if (source.type === "git") {
			return {
				type: "dir",
				path: "../..",
				skip: [".git", ".flatpak-builder", "flatpak_app", "repo", "node_modules", "dist", "src-tauri/target", "src-tauri/gen", "tests"],
			};
		}
		if (source.dest === "dist/app") return { type: "dir", path: "../app", dest: "dist/app" };
		return source;
	});
	return parsed;
}

function sha256(bytes: ArrayBuffer): string {
	return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

async function download(url: string): Promise<Response> {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`${url} answered ${response.status}`);
	return response;
}

/** The commit a tag on GitHub points to. */
function taggedCommit(tag: string): string {
	const result = Bun.spawnSync(["git", "ls-remote", `https://github.com/${repository}.git`, `refs/tags/${tag}`, `refs/tags/${tag}^{}`]);
	if (result.exitCode !== 0) throw new Error(result.stderr.toString());
	const lines = result.stdout.toString().trim().split("\n").filter(Boolean);
	const line = lines.find((entry) => entry.endsWith("^{}")) ?? lines[0];
	if (!line) throw new Error(`There is no tag ${tag} on GitHub. Publish the release first.`);
	return line.split("\t")[0]!;
}

function writeSources(folder: string, sources: Source[]): void {
	writeFileSync(join(folder, "generated-sources.json"), `${JSON.stringify(sources, null, "\t")}\n`);
}

if (import.meta.main) {
	const root = join(import.meta.dir, "..");
	const manifestPath = join(root, "flatpak", `${manifestName}.yml`);
	const manifest = readFileSync(manifestPath, "utf8");

	if (process.argv.includes("--local")) {
		const folder = join(root, "dist", "flatpak");
		mkdirSync(folder, { recursive: true });
		writeFileSync(join(folder, `${manifestName}.json`), `${JSON.stringify(localManifest(manifest), null, "\t")}\n`);
		writeSources(folder, cargoSources(readFileSync(join(root, "src-tauri", "Cargo.lock"), "utf8")));
		console.log(`Wrote dist/flatpak/${manifestName}.json. Build dist/app first with bun run build.`);
	} else {
		const version = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version;
		const tag = `v${version}`;
		const commit = taggedCommit(tag);
		// The crates come from the released Cargo.lock, so local changes made since do not end up on Flathub.
		const cargoLock = await (await download(`https://raw.githubusercontent.com/${repository}/${commit}/src-tauri/Cargo.lock`)).text();
		const frontend = await (await download(`https://github.com/${repository}/releases/download/${tag}/Passky_${version}_frontend.tar.gz`)).arrayBuffer();

		writeFileSync(manifestPath, pinnedManifest(manifest, version, commit, sha256(frontend)));
		writeSources(join(root, "flatpak"), cargoSources(cargoLock));
		console.log(`The flatpak folder is ready for Passky ${version} (${commit.slice(0, 12)}).`);
		console.log(`Copy flatpak/${manifestName}.yml and flatpak/generated-sources.json to the Flathub repository.`);
	}
}
