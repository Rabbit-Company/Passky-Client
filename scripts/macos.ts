// Builds Passky for the Mac with the Safari extension inside, in the App Store sandbox:
//   bun run macos            a sandboxed Passky.app for this Mac, signed only for this Mac (ad hoc). It needs no Apple
//                            account. Safari runs its extension once Develop > Developer Settings allows unsigned
//                            extensions.
//   bun run macos app-store  a signed, universal Passky.pkg to upload with Transporter. It needs, from the Apple
//                            developer account:
//                              APPLE_TEAM_ID             the team identifier, ten characters
//                              APPLE_APP_IDENTITY        "Apple Distribution: <name> (<team>)"
//                              APPLE_INSTALLER_IDENTITY  "3rd Party Mac Developer Installer: <name> (<team>)"
//                              APPLE_APP_PROFILE         the Mac App Store profile of com.rabbitcompany.passky
//                              APPLE_SAFARI_PROFILE      the Mac App Store profile of com.rabbitcompany.passky.safari
//                            and optionally APPLE_BUILD_NUMBER, when the same version is uploaded again.
//   bun run macos developer-id
//                            the Safari extension for the download from passky.org and GitHub, signed with
//                            APPLE_SIGNING_IDENTITY ("Developer ID Application: <name> (<team>)"). It writes
//                            src-tauri/target/macos-developer-id.conf.json for `tauri build --config`, which puts the
//                            extension in Passky.app, signs the app with the same identity and notarizes it when
//                            APPLE_API_ISSUER, APPLE_API_KEY and APPLE_API_KEY_PATH are set. The release workflow
//                            does all of this when the Apple secrets are set.
// All of them write into src-tauri/target. The App Store updates the app, so it is built without the updater.

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const target = join(root, "src-tauri", "target");
const extension = join(target, "macos-safari", "release", "PasskySafari.appex");
const appId = "com.rabbitcompany.passky";
const safariId = `${appId}.safari`;

export interface StoreSigning {
	team: string;
	appIdentity: string;
	installerIdentity: string;
	appProfile: string;
	safariProfile: string;
	build: string;
}

/** The plist of the entitlements in a file, as JSON, through plutil. */
async function entitlementsOf(file: string): Promise<Record<string, unknown>> {
	return JSON.parse(await Bun.$`plutil -convert json -o - ${file}`.text());
}

/** Entitlements that name the team and the app, which the App Store needs and the profile allows. */
export function withTeam(entitlements: Record<string, unknown>, team: string, id: string): Record<string, unknown> {
	if (!/^[A-Z0-9]{10}$/.test(team)) throw new Error(`APPLE_TEAM_ID must be ten letters or digits, not "${team}"`);
	return { ...entitlements, "com.apple.application-identifier": `${team}.${id}`, "com.apple.developer.team-identifier": team };
}

async function writeEntitlements(entitlements: Record<string, unknown>, file: string): Promise<string> {
	writeFileSync(file, JSON.stringify(entitlements));
	await Bun.$`plutil -convert xml1 ${file}`.quiet();
	return file;
}

function version(): string {
	return JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
}

/** Builds the Safari extension without a signature, for both Mac processors. */
async function buildExtension(build: string): Promise<void> {
	rmSync(join(target, "macos-safari"), { recursive: true, force: true });
	await Bun.$`xcodebuild -project ${join(root, "src-tauri/macos/safari/PasskySafari.xcodeproj")} -target PasskySafari -configuration release SYMROOT=${join(target, "macos-safari")} ARCHS=${"arm64 x86_64"} ONLY_ACTIVE_ARCH=NO MARKETING_VERSION=${version()} CURRENT_PROJECT_VERSION=${build} CODE_SIGNING_ALLOWED=NO build`.quiet();
	if (!existsSync(extension)) throw new Error("The Safari extension was not built");
}

async function signExtension(identity: string, entitlements: string, profile: string | null, timestamp = false): Promise<void> {
	if (profile) copyFileSync(profile, join(extension, "Contents", "embedded.provisionprofile"));
	// Notarization takes only signatures with a secure timestamp from Apple.
	const flags = timestamp ? ["--timestamp"] : [];
	await Bun.$`codesign --force --options runtime ${flags} --sign ${identity} --entitlements ${entitlements} ${extension}`.quiet();
}

/** The Tauri settings of this build on top of tauri.appstore.conf.json. */
export function storeConfig(options: { identity: string; entitlements: string; build: string; profile: string | null }): Record<string, unknown> {
	return {
		bundle: {
			macOS: {
				signingIdentity: options.identity,
				entitlements: options.entitlements,
				bundleVersion: options.build,
				...(options.profile ? { files: { "embedded.provisionprofile": options.profile } } : {}),
			},
		},
	};
}

async function buildApp(config: Record<string, unknown>, universal: boolean): Promise<string> {
	const generated = join(target, "macos-build.conf.json");
	writeFileSync(generated, JSON.stringify(config));
	const args = ["--bundles", "app", "--config", join(root, "src-tauri/tauri.appstore.conf.json"), "--config", generated];
	if (universal) args.push("--target", "universal-apple-darwin");
	await Bun.$`bun tauri build ${args}`.cwd(root);
	return join(target, universal ? "universal-apple-darwin" : "", "release", "bundle", "macos", "Passky.app");
}

/** Checks that the extension kept its own signature and sandbox inside the app. */
async function verify(app: string): Promise<void> {
	await Bun.$`codesign --verify --deep --strict ${app}`.quiet();
	const inside = join(app, "Contents", "PlugIns", "PasskySafari.appex");
	const sandboxed = async (path: string) => (await Bun.$`codesign -d --entitlements - --xml ${path}`.quiet().text()).includes("com.apple.security.app-sandbox");
	if (!(await sandboxed(app)) || !(await sandboxed(inside))) throw new Error("Passky or its Safari extension is not sandboxed");
}

async function local(): Promise<void> {
	const build = version();
	await buildExtension(build);
	const entitlements = join(target, "macos-safari", "PasskySafari.entitlements");
	await writeEntitlements(await entitlementsOf(join(root, "src-tauri/macos/safari/PasskySafari.entitlements")), entitlements);
	await signExtension("-", entitlements, null);
	const app = await buildApp(storeConfig({ identity: "-", entitlements: join(root, "src-tauri/macos/AppStore.entitlements"), build, profile: null }), false);
	await verify(app);
	console.log(`\nBuilt ${app}\nCopy it to Applications and open it once. Safari then lists the Passky extension.`);
}

/** The Tauri settings that put the signed Safari extension in the downloadable app and sign the app with the same identity. */
export function developerIdConfig(identity: string, appex: string): Record<string, unknown> {
	if (!identity.startsWith("Developer ID Application: "))
		throw new Error(`APPLE_SIGNING_IDENTITY must be a "Developer ID Application: <name> (<team>)" identity, not "${identity}"`);
	return { bundle: { macOS: { signingIdentity: identity, files: { "PlugIns/PasskySafari.appex": appex } } } };
}

async function developerId(): Promise<void> {
	const identity = Bun.env.APPLE_SIGNING_IDENTITY ?? "";
	const config = developerIdConfig(identity, extension);
	await buildExtension(version());
	const entitlements = join(target, "macos-safari", "PasskySafari.entitlements");
	await writeEntitlements(await entitlementsOf(join(root, "src-tauri/macos/safari/PasskySafari.entitlements")), entitlements);
	await signExtension(identity, entitlements, null, true);
	if (!(await Bun.$`codesign -d --entitlements - --xml ${extension}`.quiet().text()).includes("com.apple.security.app-sandbox"))
		throw new Error("The Safari extension is not sandboxed");
	const file = join(target, "macos-developer-id.conf.json");
	writeFileSync(file, JSON.stringify(config));
	console.log(`\nSigned ${extension}\nBuild the app with: bun tauri build --target universal-apple-darwin --config ${file}`);
}

export function storeSigning(env: Record<string, string | undefined>): StoreSigning {
	const needed = ["APPLE_TEAM_ID", "APPLE_APP_IDENTITY", "APPLE_INSTALLER_IDENTITY", "APPLE_APP_PROFILE", "APPLE_SAFARI_PROFILE"] as const;
	const missing = needed.filter((name) => !env[name]);
	if (missing.length > 0) throw new Error(`Set ${missing.join(", ")} first, see the top of scripts/macos.ts`);
	for (const name of ["APPLE_APP_PROFILE", "APPLE_SAFARI_PROFILE"] as const)
		if (!existsSync(env[name]!)) throw new Error(`${name} points to ${env[name]}, which does not exist`);
	return {
		team: env.APPLE_TEAM_ID!,
		appIdentity: env.APPLE_APP_IDENTITY!,
		installerIdentity: env.APPLE_INSTALLER_IDENTITY!,
		appProfile: env.APPLE_APP_PROFILE!,
		safariProfile: env.APPLE_SAFARI_PROFILE!,
		build: env.APPLE_BUILD_NUMBER || version(),
	};
}

async function appStore(): Promise<void> {
	const signing = storeSigning(Bun.env);
	const folder = join(target, "app-store");
	rmSync(folder, { recursive: true, force: true });
	mkdirSync(folder, { recursive: true });

	await buildExtension(signing.build);
	const safari = withTeam(await entitlementsOf(join(root, "src-tauri/macos/safari/PasskySafari.entitlements")), signing.team, safariId);
	await signExtension(signing.appIdentity, await writeEntitlements(safari, join(folder, "PasskySafari.entitlements")), signing.safariProfile);

	const passky = withTeam(await entitlementsOf(join(root, "src-tauri/macos/AppStore.entitlements")), signing.team, appId);
	const entitlements = await writeEntitlements(passky, join(folder, "Passky.entitlements"));
	const app = await buildApp(storeConfig({ identity: signing.appIdentity, entitlements, build: signing.build, profile: signing.appProfile }), true);
	await verify(app);

	const pkg = join(folder, `Passky_${version()}_${signing.build}.pkg`);
	await Bun.$`productbuild --component ${app} /Applications --sign ${signing.installerIdentity} ${pkg}`;
	console.log(`\nBuilt ${pkg}\nUpload it to App Store Connect with Transporter.`);
}

if (import.meta.main) {
	const mode = Bun.argv[2] ?? "local";
	if (mode === "local") await local();
	else if (mode === "app-store") await appStore();
	else if (mode === "developer-id") await developerId();
	else throw new Error(`Unknown mode "${mode}". Use "local", "app-store" or "developer-id".`);
}
