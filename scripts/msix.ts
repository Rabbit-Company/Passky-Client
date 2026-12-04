// Packs the Windows app as MSIX for the Microsoft Store:
//   bun run msix   after building the app without the updater, which the release workflow does:
//                    bun run build
//                    cargo build --release --locked --features tauri/custom-protocol --manifest-path src-tauri/Cargo.toml
//                  writes dist/msix/Passky_<version>_x64.msixbundle. Upload it to the Passky product in Partner Center.
// The Store takes only bundles for Passky, since the first package it published was one. The bundle holds the x64 package.
// The Store signs the package and updates the app, so it is not signed here and has no updater.
// Packing needs makeappx.exe from the Windows SDK. Elsewhere it only writes the folder that would be packed.

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

/** The identity Partner Center gave the Passky product (Product identity page). It must not change. */
export const storeIdentity = {
	name: "57225RabbitCompanyLLC.Passky",
	publisher: "CN=52198C2F-725A-42E5-855A-FB2F0CA67875",
	publisherDisplayName: "Rabbit Company LLC",
} as const;

/** Icons Tauri makes with `tauri icon`, under the names the manifest uses. */
export const assets = ["StoreLogo.png", "Square44x44Logo.png", "Square71x71Logo.png", "Square150x150Logo.png"] as const;

/** The languages Passky speaks. The Store only shows listings in languages the package declares. */
export const languages = ["en-US", "sl-SI", "de-DE", "fr-FR"] as const;

/** MSIX wants four numbers. */
export function msixVersion(version: string): string {
	if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Use a version like 10.1.0, not "${version}"`);
	return `${version}.0`;
}

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function appxManifest(version: string, description: string): string {
	return `<?xml version="1.0" encoding="utf-8"?>
<Package
	xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
	xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
	xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
	IgnorableNamespaces="uap rescap">
	<Identity Name="${storeIdentity.name}" Publisher="${storeIdentity.publisher}" Version="${msixVersion(version)}" ProcessorArchitecture="x64" />
	<Properties>
		<DisplayName>Passky</DisplayName>
		<PublisherDisplayName>${escape(storeIdentity.publisherDisplayName)}</PublisherDisplayName>
		<Logo>Assets\\StoreLogo.png</Logo>
	</Properties>
	<Dependencies>
		<!-- Windows 10 1809, the oldest Windows that WebView2 and Tauri support. -->
		<TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.17763.0" MaxVersionTested="10.0.26100.0" />
	</Dependencies>
	<Resources>
${languages.map((language) => `\t\t<Resource Language="${language}" />`).join("\n")}
	</Resources>
	<Applications>
		<Application Id="Passky" Executable="passky.exe" EntryPoint="Windows.FullTrustApplication">
			<uap:VisualElements
				DisplayName="Passky"
				Description="${escape(description)}"
				BackgroundColor="transparent"
				Square150x150Logo="Assets\\Square150x150Logo.png"
				Square44x44Logo="Assets\\Square44x44Logo.png">
				<!-- A large tile would also need a wide one, which Tauri does not make. -->
				<uap:DefaultTile Square71x71Logo="Assets\\Square71x71Logo.png" />
			</uap:VisualElements>
		</Application>
	</Applications>
	<Capabilities>
		<Capability Name="internetClient" />
		<!-- A desktop app in a package runs with full trust, like any installed Windows app. -->
		<rescap:Capability Name="runFullTrust" />
	</Capabilities>
</Package>
`;
}

/** The newest makeappx.exe of the Windows SDK, or null. */
function makeappx(): string | null {
	const kits = join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Windows Kits", "10", "bin");
	if (!existsSync(kits)) return null;
	const versions = readdirSync(kits)
		.filter((name) => /^10\.\d+\.\d+\.\d+$/.test(name))
		.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
		.reverse();
	for (const version of versions) {
		const tool = join(kits, version, "x64", "makeappx.exe");
		if (existsSync(tool)) return tool;
	}
	return null;
}

if (import.meta.main) {
	const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version as string;
	const description = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8")).bundle.shortDescription as string;
	const executable = join(root, "src-tauri", "target", "release", "passky.exe");
	if (!existsSync(executable)) throw new Error(`Build the app first: ${executable} is missing.`);

	const output = join(root, "dist", "msix");
	const layout = join(output, "layout");
	rmSync(output, { recursive: true, force: true });
	mkdirSync(join(layout, "Assets"), { recursive: true });
	copyFileSync(executable, join(layout, "passky.exe"));
	for (const asset of assets) copyFileSync(join(root, "src-tauri", "icons", asset), join(layout, "Assets", asset));
	writeFileSync(join(layout, "AppxManifest.xml"), appxManifest(version, description));

	const tool = makeappx();
	if (!tool) {
		console.log(`Wrote ${layout}. Packing needs makeappx.exe from the Windows SDK.`);
	} else {
		const run = (...args: string[]) => {
			const result = Bun.spawnSync([tool, ...args], { stdout: "inherit", stderr: "inherit" });
			if (result.exitCode !== 0) throw new Error(`makeappx ${args[0]} failed`);
		};
		// The bundle is made from a folder holding only the packages it should contain.
		const packages = join(output, "packages");
		mkdirSync(packages);
		run("pack", "/d", layout, "/p", join(packages, `Passky_${version}_x64.msix`), "/o");
		const bundle = join(output, `Passky_${version}_x64.msixbundle`);
		run("bundle", "/d", packages, "/p", bundle, "/bv", msixVersion(version), "/o");
		console.log(`Wrote ${bundle}. Upload it to the Passky product in Partner Center.`);
	}
}
